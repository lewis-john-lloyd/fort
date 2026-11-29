#include "fort/plan.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <optional>

namespace fort {

namespace {

std::size_t idx(int i) { return static_cast<std::size_t>(i); }

constexpr int kHomographyParams = 8;

// H = H0 * P(delta), with P scaled by the plan's extent so every delta is of order one.
struct Projection {
  std::array<double, 9> h0{};
  double extent = 1.0;

  [[nodiscard]] Vec2 apply(Vec2 X, const double* d) const {
    const double L = extent;
    const double qx = (1.0 + d[0]) * X.x + d[1] * X.y + d[2] * L;
    const double qy = d[3] * X.x + (1.0 + d[4]) * X.y + d[5] * L;
    const double qw = d[6] / L * X.x + d[7] / L * X.y + 1.0;
    const double x = h0[0] * qx + h0[1] * qy + h0[2] * qw;
    const double y = h0[3] * qx + h0[4] * qy + h0[5] * qw;
    const double w = h0[6] * qx + h0[7] * qy + h0[8] * qw;
    return {x / w, y / w};
  }

  [[nodiscard]] std::array<double, 9> matrix(const double* d) const {
    const double L = extent;
    const double p[9] = {1.0 + d[0], d[1], d[2] * L, d[3], 1.0 + d[4], d[5] * L, d[6] / L, d[7] / L, 1.0};
    std::array<double, 9> m{};
    for (std::size_t r = 0; r < 3; ++r) {
      for (std::size_t c = 0; c < 3; ++c) {
        for (std::size_t k = 0; k < 3; ++k) m[r * 3 + c] += h0[r * 3 + k] * p[k * 3 + c];
      }
    }
    return m;
  }
};

double snap45(double angle) {
  const double step = kPi / 4.0;
  return std::round(angle / step) * step;
}

std::array<double, 9> invert3(const std::array<double, 9>& m) {
  const double a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5], g = m[6], h = m[7], i = m[8];
  const double A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const double det = a * A + b * B + c * C;
  return {A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det,
          -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det};
}

Vec2 apply3(const std::array<double, 9>& m, Vec2 p) {
  const double w = m[6] * p.x + m[7] * p.y + m[8];
  return {(m[0] * p.x + m[1] * p.y + m[2]) / w, (m[3] * p.x + m[4] * p.y + m[5]) / w};
}

struct Feature {
  int node = -1;     // a node, or
  int opening = -1;  // an opening (its center, on its wall)
  int face = 0;      // -1, 0, +1: a face of the feature's wall along the dimension, or its center
  double half_t_in = 0.0;
};

bool found(const Feature& f) { return f.node >= 0 || f.opening >= 0; }

// First pass, in the photo: the node face or opening center that the extension line through p
// (perpendicular to the dimension direction d) points at, nearest along the extension line.
Feature associate_photo(const WallGraph& g, Vec2 p, Vec2 d, double s0, double max_along) {
  const Vec2 e = perp(d);
  Feature best;
  double best_along = max_along;
  for (std::size_t k = 0; k < g.nodes.size(); ++k) {
    double t = 0.0;
    double across = -1.0;
    for (const auto& w : g.walls) {
      if (idx(w.a) != k && idx(w.b) != k) continue;
      const double c = std::fabs(cross(normalized(g.nodes[idx(w.b)] - g.nodes[idx(w.a)]), d));
      if (c > across) {
        across = c;
        t = w.thickness;
      }
    }
    if (across < 0.5) continue;
    for (int face : {-1, 0, 1}) {
      const Vec2 f = g.nodes[k] + d * (face * 0.5 * t);
      const double off = std::fabs(dot(f - p, d));
      const double along = std::fabs(dot(f - p, e));
      if (off <= std::max(3.5, 0.3 * t) && along < best_along) {
        best_along = along;
        best = {static_cast<int>(k), -1, face, 0.5 * t / s0};
      }
    }
  }
  for (std::size_t k = 0; k < g.openings.size(); ++k) {
    const auto& o = g.openings[k];
    if (o.wall < 0) continue;
    const double off = std::fabs(dot(o.center - p, d));
    const double along = std::fabs(dot(o.center - p, e));
    if (off <= 3.5 && along < best_along) {
      best_along = along;
      best = {-1, static_cast<int>(k), 0, 0.0};
    }
  }
  return best;
}

// Second pass, in the solved plan, where extension lines really are perpendicular to the dimension.
Feature associate_plan(const WallGraph& g, const std::vector<Vec2>& X, const std::vector<Vec2>& opening_at,
                       const std::array<double, 9>& H, Vec2 P, Vec2 u, double max_along_in) {
  const Vec2 e = perp(u);
  Feature best;
  double best_along = max_along_in;
  for (std::size_t k = 0; k < X.size(); ++k) {
    double t_in = 0.0;
    double across = -1.0;
    for (const auto& w : g.walls) {
      if (idx(w.a) != k && idx(w.b) != k) continue;
      const Vec2 d = X[idx(w.b)] - X[idx(w.a)];
      if (norm(d) < 1e-9) continue;
      const double c = std::fabs(cross(normalized(d), u));
      if (c > across) {
        across = c;
        // thickness in inches at the photo's local scale here, across the wall (along the dimension)
        const double local = dist(apply3(H, X[k] + u * 0.5), apply3(H, X[k] - u * 0.5));
        t_in = w.thickness / local;
      }
    }
    if (across < 0.5) continue;
    for (int face : {-1, 0, 1}) {
      const Vec2 f = X[k] + u * (face * 0.5 * t_in);
      const double off = std::fabs(dot(f - P, u));
      const double along = std::fabs(dot(f - P, e));
      if (off <= std::max(1.25, 0.3 * t_in) && along < best_along) {
        best_along = along;
        best = {static_cast<int>(k), -1, face, 0.5 * t_in};
      }
    }
  }
  for (std::size_t k = 0; k < g.openings.size(); ++k) {
    const auto& o = g.openings[k];
    if (o.wall < 0) continue;
    const auto& w = g.walls[idx(o.wall)];
    const Vec2 d = X[idx(w.b)] - X[idx(w.a)];
    if (norm(d) < 1e-9 || std::fabs(dot(normalized(d), u)) < 0.7) continue;
    const double off = std::fabs(dot(opening_at[k] - P, u));
    const double along = std::fabs(dot(opening_at[k] - P, e));
    if (off <= 1.25 && along < best_along) {
      best_along = along;
      best = {-1, static_cast<int>(k), 0, 0.0};
    }
  }
  return best;
}

struct Association {
  Feature a;
  Feature b;
  Vec2 u_plan;
};

struct Setup {
  Projection proj;
  double s0 = 1.0;
  Vec2 origin;
  double ct = 1.0;
  double st = 0.0;
  int n_nodes = 0;
  int hd = 0;  // first homography delta in the state

  [[nodiscard]] Vec2 to_init_plan(Vec2 q) const {
    const Vec2 r = q - origin;
    return {(ct * r.x + st * r.y) / s0, (-st * r.x + ct * r.y) / s0};
  }
};

struct Built {
  std::vector<lm::Factor> factors;
  std::vector<double> x;
  struct Use {
    std::size_t index;
    std::vector<int> vars;  // the dimension factor's variables
    std::size_t nb;         // where b's variables start
    bool a_opening;
    bool b_opening;
    double a_offset;
    double b_offset;
    Vec2 u;
  };
  std::vector<Use> uses;
};

Vec2 feature_point(bool is_opening, const double* v) {
  if (is_opening) return {v[0] + v[4] * (v[2] - v[0]), v[1] + v[4] * (v[3] - v[1])};
  return {v[0], v[1]};
}

// The factors for a given set of dimension associations, starting from state x (nodes and homography).
Built build(const WallGraph& g, const std::vector<DimensionObservation>& dims,
            const std::vector<std::optional<Association>>& assoc, const Setup& S, const std::vector<double>& start,
            const std::vector<double>& opening_lambda_start, const PlanParams& p) {
  Built B;
  B.x.assign(start.begin(), start.begin() + static_cast<std::ptrdiff_t>(2 * S.n_nodes + kHomographyParams));
  const auto proj = S.proj;
  const int hd = S.hd;
  auto node_vars = [](int k) { return std::vector<int>{2 * k, 2 * k + 1}; };
  auto h_vars = [hd]() {
    std::vector<int> v;
    for (int i = 0; i < kHomographyParams; ++i) v.push_back(hd + i);
    return v;
  };
  for (int k = 0; k < S.n_nodes; ++k) {
    auto vars = node_vars(k);
    for (int v : h_vars()) vars.push_back(v);
    const Vec2 obs = g.nodes[idx(k)];
    const double sigma = p.node_sigma_px;
    B.factors.push_back({vars, 2, [proj, obs, sigma](const double* v, double* r) {
                           const Vec2 q = proj.apply({v[0], v[1]}, v + 2);
                           r[0] = (q.x - obs.x) / sigma;
                           r[1] = (q.y - obs.y) / sigma;
                         },
                         lm::Loss::kHuber, 2.0});
  }
  const double sin_sigma = std::sin(p.angle_sigma_deg * kPi / 180.0);
  for (const auto& w : g.walls) {
    const Vec2 A{start[idx(2 * w.a)], start[idx(2 * w.a + 1)]};
    const Vec2 Bp{start[idx(2 * w.b)], start[idx(2 * w.b + 1)]};
    if (dist(A, Bp) < 1e-6) continue;
    const Vec2 target = unit(snap45(std::atan2(Bp.y - A.y, Bp.x - A.x)));
    auto vars = node_vars(w.a);
    for (int v : node_vars(w.b)) vars.push_back(v);
    B.factors.push_back({vars, 1, [target, sin_sigma](const double* v, double* r) {
                           const Vec2 d{v[2] - v[0], v[3] - v[1]};
                           r[0] = cross(target, d) / std::max(norm(d), 1e-9) / sin_sigma;
                         },
                         lm::Loss::kCauchy, 1.0});
  }
  // gauge: pin node 0. The plan's scale is the dimensions' to set; without them it stays near the initial
  // estimate (within 30%).
  const Vec2 pin{start[0], start[1]};
  B.factors.push_back({node_vars(0), 2, [pin](const double* v, double* r) {
                         r[0] = (v[0] - pin.x) / 1e-3;
                         r[1] = (v[1] - pin.y) / 1e-3;
                       }});
  for (int i = 0; i < kHomographyParams; ++i) {
    const double sigma = (i == 0 || i == 1 || i == 3 || i == 4) ? 0.3 : 10.0;
    B.factors.push_back({{hd + i}, 1, [sigma](const double* v, double* r) { r[0] = v[0] / sigma; }});
  }
  std::vector<int> opening_var(g.openings.size(), -1);
  auto opening_vars = [&](int o) {
    const auto& op = g.openings[idx(o)];
    const auto& w = g.walls[idx(op.wall)];
    auto vars = node_vars(w.a);
    for (int v : node_vars(w.b)) vars.push_back(v);
    if (opening_var[idx(o)] < 0) {
      const int var = static_cast<int>(B.x.size());
      B.x.push_back(opening_lambda_start[idx(o)]);
      opening_var[idx(o)] = var;
      auto fv = vars;
      fv.push_back(var);
      for (int v : h_vars()) fv.push_back(v);
      const Vec2 obs = op.center;
      const double sigma = 2.0 * p.node_sigma_px;
      B.factors.push_back({fv, 2, [proj, obs, sigma](const double* v, double* r) {
                             const Vec2 q = proj.apply(feature_point(true, v), v + 5);
                             r[0] = (q.x - obs.x) / sigma;
                             r[1] = (q.y - obs.y) / sigma;
                           },
                           lm::Loss::kHuber, 2.0});
    }
    vars.push_back(opening_var[idx(o)]);
    return vars;
  };
  for (std::size_t i = 0; i < dims.size(); ++i) {
    if (!assoc[i]) continue;
    const auto& as = *assoc[i];
    Built::Use use;
    use.index = i;
    use.u = as.u_plan;
    use.a_opening = as.a.opening >= 0;
    use.b_opening = as.b.opening >= 0;
    use.a_offset = as.a.face * as.a.half_t_in;
    use.b_offset = as.b.face * as.b.half_t_in;
    use.vars = use.a_opening ? opening_vars(as.a.opening) : node_vars(as.a.node);
    use.nb = use.vars.size();
    for (int v : (use.b_opening ? opening_vars(as.b.opening) : node_vars(as.b.node))) use.vars.push_back(v);
    const double value = dims[i].value_in;
    const double sigma = p.dimension_sigma_in;
    const auto u = use;
    B.factors.push_back({use.vars, 1, [u, value, sigma](const double* v, double* r) {
                           const Vec2 A = feature_point(u.a_opening, v) + u.u * u.a_offset;
                           const Vec2 Bq = feature_point(u.b_opening, v + u.nb) + u.u * u.b_offset;
                           r[0] = (dot(Bq - A, u.u) - value) / sigma;
                         },
                         lm::Loss::kCauchy, 1.0});
    B.uses.push_back(use);
  }
  return B;
}

}  // namespace

PlanResult solve_plan(const WallGraph& g, const std::vector<DimensionObservation>& dims, const PlanParams& p) {
  PlanResult out;
  Setup S;
  S.n_nodes = static_cast<int>(g.nodes.size());
  if (S.n_nodes == 0) return out;

  // initial scale: photo length per inch along each dimension; else the wall thickness estimate
  std::vector<double> scales;
  for (const auto& dm : dims) {
    if (dm.value_in > 0.0) scales.push_back(dist(dm.a, dm.b) / dm.value_in);
  }
  S.s0 = g.px_per_inch > 0 ? g.px_per_inch : 1.0;
  if (!scales.empty()) {
    std::nth_element(scales.begin(), scales.begin() + static_cast<std::ptrdiff_t>(scales.size() / 2), scales.end());
    S.s0 = scales[scales.size() / 2];
  }
  out.px_per_inch = S.s0;

  // initial rotation: the walls' dominant direction, modulo 90 degrees
  double c4 = 0.0;
  double s4 = 0.0;
  for (const auto& w : g.walls) {
    const Vec2 d = g.nodes[idx(w.b)] - g.nodes[idx(w.a)];
    const double a = std::atan2(d.y, d.x);
    c4 += norm(d) * std::cos(4.0 * a);
    s4 += norm(d) * std::sin(4.0 * a);
  }
  const double theta = 0.25 * std::atan2(s4, c4);
  S.origin = g.nodes[0];
  S.ct = std::cos(theta);
  S.st = std::sin(theta);
  S.proj.h0 = {S.s0 * S.ct, -S.s0 * S.st, S.origin.x, S.s0 * S.st, S.s0 * S.ct, S.origin.y, 0.0, 0.0, 1.0};
  S.hd = 2 * S.n_nodes;
  std::vector<double> x0(idx(2 * S.n_nodes + kHomographyParams), 0.0);
  double extent = 1.0;
  for (int k = 0; k < S.n_nodes; ++k) {
    const Vec2 X = S.to_init_plan(g.nodes[idx(k)]);
    x0[idx(2 * k)] = X.x;
    x0[idx(2 * k + 1)] = X.y;
    extent = std::max(extent, norm(X));
  }
  S.proj.extent = extent;
  std::vector<double> lambda0(g.openings.size(), 0.5);
  for (std::size_t k = 0; k < g.openings.size(); ++k) {
    const auto& o = g.openings[k];
    if (o.wall < 0) continue;
    const Vec2 a = g.nodes[idx(g.walls[idx(o.wall)].a)];
    const Vec2 b = g.nodes[idx(g.walls[idx(o.wall)].b)];
    lambda0[k] = dot(o.center - a, b - a) / std::max(dot(b - a, b - a), 1e-9);
  }

  // pass 1: associate in the photo
  std::vector<std::optional<Association>> assoc(dims.size());
  for (std::size_t i = 0; i < dims.size(); ++i) {
    const auto& dm = dims[i];
    if (dist(dm.a, dm.b) < 1e-6) continue;
    const Vec2 d = normalized(dm.b - dm.a);
    const Feature fa = associate_photo(g, dm.a, d, S.s0, p.max_feature_distance_px);
    const Feature fb = associate_photo(g, dm.b, d, S.s0, p.max_feature_distance_px);
    if (!found(fa) || !found(fb) || (fa.node >= 0 && fa.node == fb.node)) continue;
    const Vec2 pa = S.to_init_plan(dm.a);
    const Vec2 pb = S.to_init_plan(dm.b);
    assoc[i] = Association{fa, fb, unit(snap45(std::atan2(pb.y - pa.y, pb.x - pa.x)))};
  }
  Built b1 = build(g, dims, assoc, S, x0, lambda0, p);
  lm::solve(b1.x, b1.factors);

  // pass 2: associate again in the solved plan, where perspective is gone, and solve from there
  std::vector<Vec2> X(idx(S.n_nodes));
  for (int k = 0; k < S.n_nodes; ++k) X[idx(k)] = {b1.x[idx(2 * k)], b1.x[idx(2 * k + 1)]};
  const auto H1 = S.proj.matrix(&b1.x[idx(S.hd)]);
  const auto Hinv = invert3(H1);
  std::vector<Vec2> opening_at(g.openings.size());
  std::vector<double> lambda1 = lambda0;
  for (std::size_t k = 0; k < g.openings.size(); ++k) {
    const auto& o = g.openings[k];
    if (o.wall < 0) continue;
    const Vec2 A = X[idx(g.walls[idx(o.wall)].a)];
    const Vec2 Bq = X[idx(g.walls[idx(o.wall)].b)];
    const Vec2 c = apply3(Hinv, o.center);
    lambda1[k] = dot(c - A, Bq - A) / std::max(dot(Bq - A, Bq - A), 1e-9);
    opening_at[k] = A + (Bq - A) * lambda1[k];
  }
  std::vector<std::optional<Association>> assoc2(dims.size());
  const double max_along_in = p.max_feature_distance_px / S.s0;
  for (std::size_t i = 0; i < dims.size(); ++i) {
    const auto& dm = dims[i];
    const Vec2 Pa = apply3(Hinv, dm.a);
    const Vec2 Pb = apply3(Hinv, dm.b);
    if (dist(Pa, Pb) < 1e-6) continue;
    const Vec2 u = unit(snap45(std::atan2(Pb.y - Pa.y, Pb.x - Pa.x)));
    const Feature fa = associate_plan(g, X, opening_at, H1, Pa, u, max_along_in);
    const Feature fb = associate_plan(g, X, opening_at, H1, Pb, u, max_along_in);
    if (!found(fa) || !found(fb) || (fa.node >= 0 && fa.node == fb.node)) continue;
    assoc2[i] = Association{fa, fb, u};
  }
  Built b2 = build(g, dims, assoc2, S, b1.x, lambda1, p);
  out.summary = lm::solve(b2.x, b2.factors);

  for (int k = 0; k < S.n_nodes; ++k) out.nodes_in.push_back({b2.x[idx(2 * k)], b2.x[idx(2 * k + 1)]});
  out.homography = S.proj.matrix(&b2.x[idx(S.hd)]);
  out.dims.resize(dims.size());
  for (std::size_t i = 0; i < dims.size(); ++i) out.dims[i].value_in = dims[i].value_in;
  for (const auto& u : b2.uses) {
    std::vector<double> v;
    for (int q : u.vars) v.push_back(b2.x[idx(q)]);
    const Vec2 A = feature_point(u.a_opening, v.data()) + u.u * u.a_offset;
    const Vec2 Bq = feature_point(u.b_opening, v.data() + u.nb) + u.u * u.b_offset;
    auto& r = out.dims[u.index];
    const auto& as = *assoc2[u.index];
    r.used = true;
    r.feature_a = as.a.node >= 0 ? as.a.node : -as.a.opening - 2;
    r.feature_b = as.b.node >= 0 ? as.b.node : -as.b.opening - 2;
    r.face_a = as.a.face;
    r.face_b = as.b.face;
    r.measured_in = dot(Bq - A, u.u);
  }
  return out;
}

}  // namespace fort
