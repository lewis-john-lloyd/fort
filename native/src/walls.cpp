#include "fort/walls.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <utility>

namespace fort {

namespace {

using Interval = std::pair<double, double>;

struct Pair {
  std::size_t ref;  // the longer segment
  std::size_t other;
  double s0;  // overlap along ref, from ref.a
  double s1;
  double separation;
  int ref_side;  // which side of ref (along perp(ref.dir)) the other lies on
  int other_side;
  double o0;  // overlap along other, from other.a
  double o1;
  bool composite = false;  // a third line runs its whole length between the two (two layers)
  double layer = 0.0;      // that line's offset from ref, along perp(ref.dir)
};

struct Piece {
  Vec2 a;
  Vec2 b;
  double t = 0.0;
  bool alive = true;
  bool layered = false;
  double layer = 0.0;  // composite: the layer line's offset from the centerline, along n()
  [[nodiscard]] double length() const { return dist(a, b); }
  [[nodiscard]] Vec2 u() const { return normalized(b - a); }
  [[nodiscard]] Vec2 n() const { return perp(u()); }
  [[nodiscard]] Vec2 at(double s, double across = 0.0) const { return a + u() * s + n() * across; }
};

struct Snap {
  bool found = false;
  std::size_t wall = 0;
  Vec2 point;
  double along = 0.0;  // on the other wall
};

double sign(double v) { return v < 0 ? -1.0 : 1.0; }

bool inked(const Field& ink, Vec2 p, double threshold) {
  const int cx = static_cast<int>(std::lround(p.x));
  const int cy = static_cast<int>(std::lround(p.y));
  for (int dy = -1; dy <= 1; ++dy) {
    for (int dx = -1; dx <= 1; ++dx) {
      if (ink.contains(cx + dx, cy + dy) && static_cast<double>(ink.at(cx + dx, cy + dy)) > threshold) return true;
    }
  }
  return false;
}

double claimed(const std::vector<Interval>& claims, double lo, double hi) {
  double c = 0.0;
  for (const auto& [a, b] : claims) c += std::max(0.0, std::min(b, hi) - std::max(a, lo));
  return c / std::max(hi - lo, 1e-9);
}

std::vector<Pair> find_pairs(const std::vector<Segment>& segs, const WallParams& p) {
  std::vector<Pair> pairs;
  for (std::size_t i = 0; i < segs.size(); ++i) {
    for (std::size_t j = i + 1; j < segs.size(); ++j) {
      const double shorter = std::min(segs[i].length(), segs[j].length());
      if (line_angle_between(segs[i].dir(), segs[j].dir()) > std::max(p.pair_angle, std::atan2(1.5, shorter))) continue;
      const bool i_ref = segs[i].length() >= segs[j].length();
      const std::size_t r = i_ref ? i : j;
      const std::size_t o = i_ref ? j : i;
      const Segment& R = segs[r];
      const Segment& O = segs[o];
      const Vec2 u = R.dir();
      const Vec2 n = perp(u);
      const double da = dot(O.a - R.a, n);
      const double db = dot(O.b - R.a, n);
      if (da * db <= 0) continue;
      const double sep = 0.5 * std::fabs(da + db);
      if (sep < p.min_separation || sep > p.max_separation) continue;
      if (std::fabs(da - db) > 0.15 * sep + 1.0) continue;
      const double p0 = std::min(dot(O.a - R.a, u), dot(O.b - R.a, u));
      const double p1 = std::max(dot(O.a - R.a, u), dot(O.b - R.a, u));
      const double s0 = std::max(0.0, p0);
      const double s1 = std::min(R.length(), p1);
      if (s1 - s0 < std::max(p.overlap_factor * sep, 5.0)) continue;
      const Vec2 ou = O.dir();
      const Vec2 mid = R.a + u * (0.5 * (s0 + s1));
      const double q0 = dot(R.a + u * s0 - O.a, ou);
      const double q1 = dot(R.a + u * s1 - O.a, ou);
      pairs.push_back({r, o, s0, s1, sep, static_cast<int>(sign(da)), static_cast<int>(sign(dot(mid - O.a, perp(ou)))),
                       std::min(q0, q1), std::max(q0, q1)});
    }
  }
  return pairs;
}

// The drawing's wall thicknesses: peaks of the length-weighted pair separation histogram, each supported by
// several pairs, holding at least 10% of the strongest and within max_ratio of it (exterior and interior
// walls, say). Two-layer pairs are left out; they are accepted on their own terms.
std::vector<double> thickness_peaks(const std::vector<Pair>& pairs, const WallParams& p, double max_ratio) {
  const double bin = 0.5;
  const auto nbins = static_cast<std::size_t>(p.max_separation / bin) + 2;
  std::vector<double> h(nbins, 0.0);
  std::vector<int> count(nbins, 0);
  for (const auto& q : pairs) {
    if (q.composite) continue;
    h[static_cast<std::size_t>(q.separation / bin)] += q.s1 - q.s0;
    ++count[static_cast<std::size_t>(q.separation / bin)];
  }
  std::vector<double> sm(nbins, 0.0);
  std::vector<int> near(nbins, 0);  // pairs within a pixel of each bin
  const double k[5] = {1, 2, 3, 2, 1};
  for (std::size_t i = 0; i < nbins; ++i) {
    for (int d = -2; d <= 2; ++d) {
      const auto j = static_cast<std::ptrdiff_t>(i) + d;
      if (j >= 0 && j < static_cast<std::ptrdiff_t>(nbins)) {
        sm[i] += k[d + 2] * h[static_cast<std::size_t>(j)];
        near[i] += count[static_cast<std::size_t>(j)];
      }
    }
  }
  // one long coincidental pair (a face and a dimension line) is not a wall thickness: a peak needs several
  for (std::size_t i = 0; i < nbins; ++i) {
    if (near[i] < 3) sm[i] = 0.0;
  }
  const auto top = static_cast<std::size_t>(std::max_element(sm.begin(), sm.end()) - sm.begin());
  std::vector<double> peaks;
  if (sm[top] <= 0.0) return peaks;
  const double mode = (static_cast<double>(top) + 0.5) * bin;
  for (std::size_t i = 1; i + 1 < nbins; ++i) {
    const double v = (static_cast<double>(i) + 0.5) * bin;
    if (sm[i] >= sm[i - 1] && sm[i] > sm[i + 1] && sm[i] >= 0.10 * sm[top] && v <= max_ratio * mode &&
        v >= mode / max_ratio) {
      peaks.push_back(v);
    }
  }
  return peaks;
}

struct Collinear {
  bool ok = false;
  double gap = 0.0;  // along the shared line, from A's far end to B (negative if they overlap)
  double a1 = 0.0;   // A's far end, along the shared line from A.a
  double j0 = 0.0;   // B's extent along the shared line from A.a
  double j1 = 0.0;
};

// Whether B continues A's line: tested against the longer piece's line, since a short piece's direction is
// only as good as a few pixels allow.
Collinear collinear(const Piece& A, const Piece& B, double angle_limit) {
  Collinear c;
  const bool a_long = A.length() >= B.length();
  const Piece& L = a_long ? A : B;
  const Piece& S = a_long ? B : A;
  const double limit = std::max(angle_limit, std::atan2(1.5, std::max(S.length(), 1.0)));
  if (line_angle_between(A.u(), B.u()) > limit) return c;
  const double tmax = std::max(A.t, B.t);
  const Vec2 n = L.n();
  if (std::fabs(dot(S.a - L.a, n)) > 0.35 * tmax + 1.0 || std::fabs(dot(S.b - L.a, n)) > 0.35 * tmax + 1.0) return c;
  if (std::fabs(A.t - B.t) > 0.3 * tmax + 1.0) return c;
  Vec2 u = L.u();
  if (dot(u, A.u()) < 0) u = -u;
  c.a1 = dot(A.b - A.a, u);
  c.j0 = std::min(dot(B.a - A.a, u), dot(B.b - A.a, u));
  c.j1 = std::max(dot(B.a - A.a, u), dot(B.b - A.a, u));
  c.gap = std::max(c.j0 - c.a1, -c.j1);
  c.ok = true;
  return c;
}

Piece merge(const Piece& A, const Piece& B) {
  const double la = A.length();
  const double lb = B.length();
  Vec2 ub = B.u();
  if (dot(ub, A.u()) < 0) ub = -ub;
  const Vec2 u = normalized(A.u() * la + ub * lb);
  const Vec2 c = ((A.a + A.b) * la + (B.a + B.b) * lb) / (2.0 * (la + lb));
  double smin = 1e300;
  double smax = -1e300;
  for (Vec2 q : {A.a, A.b, B.a, B.b}) {
    smin = std::min(smin, dot(q - c, u));
    smax = std::max(smax, dot(q - c, u));
  }
  const double layer_a = (dot(u, A.u()) >= 0 ? 1.0 : -1.0) * A.layer;
  const double layer_b = (dot(u, B.u()) >= 0 ? 1.0 : -1.0) * B.layer;
  // only pieces that saw the layer line say where it is (where it breaks, a piece has none)
  const double wa = A.layered ? la : 0.0;
  const double wb = B.layered ? lb : 0.0;
  // where they disagree, the longer side's line wins: a piece spanning only a window can take a glass line
  // for the layer line, and averaging it in would move the wall's layer line off the real one
  double layer = 0.0;
  if (wa > 0.0 && wb > 0.0 && std::fabs(layer_a - layer_b) > 2.5) {
    layer = wa >= wb ? layer_a : layer_b;
  } else if (wa + wb > 0.0) {
    layer = (layer_a * wa + layer_b * wb) / (wa + wb);
  }
  return {c + u * smin, c + u * smax, (A.t * la + B.t * lb) / (la + lb), true, wa + wb > 0.0, layer};
}

// Fraction of across-wall samples at a wall end that are inked: a cap line closing the wall.
bool capped(const Field& ink, Vec2 end, Vec2 inward, double t, double thr) {
  const Vec2 n = perp(inward);
  double best = 0.0;
  for (int d = -2; d <= 3; ++d) {
    int hit = 0;
    int total = 0;
    for (double s = -0.5 * t + 2.0; s <= 0.5 * t - 2.0; s += 1.0) {
      ++total;
      const Vec2 q = end + inward * static_cast<double>(d) + n * s;
      const int x = static_cast<int>(std::lround(q.x));
      const int y = static_cast<int>(std::lround(q.y));
      if (ink.contains(x, y) && static_cast<double>(ink.at(x, y)) > thr) ++hit;
    }
    if (total > 0) best = std::max(best, static_cast<double>(hit) / total);
  }
  return best >= 0.6;
}

struct Evidence {
  std::string kind;
  int hinge = -1;
  int side = 0;
  double width = 0.0;  // when the symbol measures it (a swing's radius)
};

// What fills the gap from g0 to g1 along a wall line with normal n: a door symbol, or nothing.
Evidence gap_evidence(const Field& ink, Vec2 g0, Vec2 g1, Vec2 n, double t, bool caps, const WallParams& p,
                      double px_per_in) {
  const double g = dist(g0, g1);
  const Vec2 u = normalized(g1 - g0);
  const double thr = p.ink_threshold;
  // swing: a quarter arc about a hinge on one face; its radius (the door's width) is searched near g,
  // since a jamb found from face lines can be off by a few pixels
  double best = 0.0;
  Evidence ev;
  for (int h = 0; h < 2; ++h) {
    const Vec2 jamb = h == 0 ? g0 : g1;
    const Vec2 toward = h == 0 ? u : -u;
    for (int side : {1, -1}) {
      const Vec2 hinge = jamb + n * (side * 0.5 * t);
      for (double radius = 0.85 * g; radius <= 1.1 * g; radius += 1.0) {
        int hit = 0;
        int total = 0;
        for (double a = 10.0; a <= 80.0; a += 2.0) {
          const double r = a * kPi / 180.0;
          const Vec2 dir = toward * std::cos(r) + n * (side * std::sin(r));
          ++total;
          bool any = false;
          for (double dr = -2.0; dr <= 2.0 && !any; dr += 1.0) any = inked(ink, hinge + dir * (radius + dr), thr);
          if (any) ++hit;
        }
        const double f = static_cast<double>(hit) / total;
        if (f > best) {
          best = f;
          ev = {"swing", h, side, radius};
        }
      }
    }
  }
  if (best >= 0.6 && g <= 54.0 * px_per_in) return ev;
  auto coverage = [&](double lo, double hi) {
    int hit = 0;
    int total = 0;
    for (double s = 0.1 * g; s <= 0.9 * g; s += 1.0) {
      ++total;
      bool any = false;
      for (double a = lo; a <= hi && !any; a += 1.0) any = inked(ink, g0 + u * s + n * a, thr);
      if (any) ++hit;
    }
    return total > 0 ? static_cast<double>(hit) / total : 0.0;
  };
  // bifold: ink just outside one face across the whole gap, zigzagging rather than a line along it
  for (int side : {1, -1}) {
    const double lo = 0.5 * t + 3.0;
    const double hi = 0.5 * t + std::max(4.0, g / 5.0);
    int hit = 0;
    int total = 0;
    double omin = 1e300;
    double omax = -1e300;
    for (double s = 0.1 * g; s <= 0.9 * g; s += 1.0) {
      ++total;
      for (double a = lo; a <= hi; a += 1.0) {
        if (inked(ink, g0 + u * s + n * (side * a), thr)) {
          ++hit;
          omin = std::min(omin, a);
          omax = std::max(omax, a);
          break;
        }
      }
    }
    if (total > 0 && static_cast<double>(hit) / total >= 0.8 && omax - omin >= std::max(3.0, g / 12.0) &&
        g <= 84.0 * px_per_in) {
      return {"bifold", -1, side};
    }
  }
  const double inside = coverage(-t / 3.0, t / 3.0);
  // glass spans the whole gap (one line at the center, or one on each side of it); a slider's two
  // panels are staggered, each covering part of it from opposite ends
  // the center line is tested pixel by pixel: a slider's panels lie a few pixels either side of it
  double center = 0.0;
  {
    int hit = 0;
    int total = 0;
    for (double s = 0.1 * g; s <= 0.9 * g; s += 1.0) {
      ++total;
      bool any = false;
      for (double a : {-0.5, 0.0, 0.5}) {
        const Vec2 q = g0 + u * s + n * a;
        const int x = static_cast<int>(std::lround(q.x));
        const int y = static_cast<int>(std::lround(q.y));
        any = any || (ink.contains(x, y) && static_cast<double>(ink.at(x, y)) > thr);
      }
      if (any) ++hit;
    }
    center = total > 0 ? static_cast<double>(hit) / total : 0.0;
  }
  const double upper = coverage(1.5, 0.3 * t);
  const double lower = coverage(-0.3 * t, -1.5);
  if (center >= 0.85 || (upper >= 0.85 && lower >= 0.85)) return {"window", -1, 0};
  if (inside >= 0.85 && g <= 120.0 * px_per_in) return {"slider", -1, 0};
  // garage door: dashes along the centerline, so several separate runs covering part of the gap
  if (inside >= 0.3 && inside <= 0.8 && g >= 7.0 * 12.0 * px_per_in) {
    int runs = 0;
    bool prev = false;
    for (double s = 0.05 * g; s <= 0.95 * g; s += 1.0) {
      bool any = false;
      for (double a = -t / 3.0; a <= t / 3.0 && !any; a += 1.0) any = inked(ink, g0 + u * s + n * a, thr);
      if (any && !prev) ++runs;
      prev = any;
    }
    if (runs >= 4) return {"garage", -1, 0};
  }
  if (caps && g <= p.max_cased_in * px_per_in) return {"cased", -1, 0};
  return {};
}

}  // namespace

WallGraph extract_walls(const Field& ink, const std::vector<Segment>& all_segs, const WallParams& p) {
  WallGraph out;
  std::vector<Segment> segs;
  for (const auto& s : all_segs) {
    if (s.length() >= 6.0) segs.push_back(s);
  }
  auto pairs = find_pairs(segs, p);
  if (pairs.empty()) return out;
  // stairs: four or more evenly spaced parallel lines. A pair is a stair's if each of its lines has another
  // parallel line beyond it at the same spacing; a two-layer wall's three lines don't qualify.
  {
    auto has_line_at = [&](std::size_t from, Vec2 n, double offset, double s0, double s1, const Vec2 u, Vec2 origin) {
      for (std::size_t k = 0; k < segs.size(); ++k) {
        if (k == from || line_angle_between(segs[k].dir(), u) > p.pair_angle) continue;
        const double oa = dot(segs[k].a - origin, n);
        const double ob = dot(segs[k].b - origin, n);
        if (std::fabs(0.5 * (oa + ob) - offset) > 0.15 * std::fabs(offset) + 1.0) continue;
        const double k0 = std::min(dot(segs[k].a - origin, u), dot(segs[k].b - origin, u));
        const double k1 = std::max(dot(segs[k].a - origin, u), dot(segs[k].b - origin, u));
        if (std::min(k1, s1) - std::max(k0, s0) >= 0.6 * (s1 - s0)) return true;
      }
      return false;
    };
    std::vector<Pair> kept;
    for (const auto& q : pairs) {
      const Segment& R = segs[q.ref];
      const Vec2 u = R.dir();
      const Vec2 n = perp(u) * static_cast<double>(q.ref_side);  // from ref toward other
      const double d = q.separation;
      const bool before = has_line_at(q.ref, n, -d, q.s0, q.s1, u, R.a);
      const bool beyond = has_line_at(q.other, n, 2.0 * d, q.s0, q.s1, u, R.a);
      const bool far_before = before && has_line_at(q.ref, n, -2.0 * d, q.s0, q.s1, u, R.a);
      const bool far_beyond = beyond && has_line_at(q.other, n, 3.0 * d, q.s0, q.s1, u, R.a);
      if ((before && beyond) || far_before || far_beyond) continue;
      // dimension rows: extension lines cross straight through both lines and past them; nothing crosses a
      // wall that way (window caps and meeting walls stop at its faces)
      int through = 0;
      const double lo = std::min(0.0, d) - 3.0;
      const double hi = std::max(0.0, d) + 3.0;
      for (const auto& s : segs) {
        if (line_angle_between(s.dir(), u) < 60.0 * kPi / 180.0) continue;
        const double sa = dot(s.a - R.a, u);
        const double sb = dot(s.b - R.a, u);
        if (0.5 * (sa + sb) < q.s0 || 0.5 * (sa + sb) > q.s1) continue;
        const double na = dot(s.a - R.a, n);
        const double nb = dot(s.b - R.a, n);
        if (std::min(na, nb) <= lo && std::max(na, nb) >= hi) ++through;
      }
      if (through >= 2) continue;
      kept.push_back(q);
    }
    pairs = std::move(kept);
    if (pairs.empty()) return out;
  }
  // A pair lying inside a wider pair is not a wall of its own. When its inner line runs only part of the way
  // (a window's glass line) the wider pair is a wall with a window; when it runs the whole way, the wider
  // pair is one wall drawn in two layers (a foundation wall and the framed wall on it, say). The wall
  // thicknesses are estimated, the nested pairs dropped, and the thicknesses estimated again.
  std::vector<double> first;
  {
    first = thickness_peaks(pairs, p, 1e9);
    const double first_thin = first.empty() ? 0.0 : *std::min_element(first.begin(), first.end());
    const double wide_lo = p.mode_low * first_thin;
    const double wide_hi = first.empty() ? 0.0 : p.mode_high * *std::max_element(first.begin(), first.end());
    std::vector<std::size_t> order(pairs.size());
    for (std::size_t i = 0; i < order.size(); ++i) order[i] = i;
    std::sort(order.begin(), order.end(), [&](std::size_t a, std::size_t b) { return pairs[a].separation > pairs[b].separation; });
    std::vector<char> nested(pairs.size(), 0);
    // how much of each pair lies inside wider pairs: a layer pair can span several of them, where walls
    // meeting the inner face break it into pieces
    std::vector<double> covered(pairs.size(), 0.0);
    for (std::size_t oi = 0; oi < order.size(); ++oi) {
      Pair& P = pairs[order[oi]];
      const bool wall_thick = P.separation >= wide_lo && P.separation <= wide_hi;
      const Segment& R = segs[P.ref];
      const Vec2 u = R.dir();
      const Vec2 n = perp(u);
      const double lo_off = std::min(0.0, P.ref_side * P.separation) - 1.5;
      const double hi_off = std::max(0.0, P.ref_side * P.separation) + 1.5;
      for (std::size_t qi = oi + 1; qi < order.size(); ++qi) {
        const std::size_t q = order[qi];
        const Pair& Q = pairs[q];
        if (nested[q] != 0 || Q.separation > P.separation - 1.5) continue;
        const Segment& QR = segs[Q.ref];
        const Segment& QO = segs[Q.other];
        if (line_angle_between(QR.dir(), u) > p.pair_angle) continue;
        bool inside = true;
        for (Vec2 v : {QR.a, QR.b, QO.a, QO.b}) {
          const double off = dot(v - R.a, n);
          inside = inside && off >= lo_off && off <= hi_off;
        }
        if (!inside) continue;
        // and along the wall, mostly within P's overlap
        const Vec2 q0 = QR.a + QR.dir() * Q.s0;
        const Vec2 q1 = QR.a + QR.dir() * Q.s1;
        const double a0 = std::min(dot(q0 - R.a, u), dot(q1 - R.a, u));
        const double a1 = std::max(dot(q0 - R.a, u), dot(q1 - R.a, u));
        const double within = std::max(0.0, std::min(a1, P.s1) - std::max(a0, P.s0));
        if (within < 0.8 * (P.s1 - P.s0) && within < 0.7 * (a1 - a0)) continue;
        bool full = within >= 0.8 * (P.s1 - P.s0);
        if (full && !P.composite) {
          // the line of Q strictly inside P is the layer boundary; each layer must itself be wall-thick, so
          // a dimension line beside a wall doesn't make a two-layer wall of it
          const double off_r = 0.5 * (dot(QR.a - R.a, n) + dot(QR.b - R.a, n));
          const double off_o = 0.5 * (dot(QO.a - R.a, n) + dot(QO.b - R.a, n));
          const double mid = 0.5 * (lo_off + hi_off);
          const double layer = std::fabs(off_r - mid) < std::fabs(off_o - mid) ? off_r : off_o;
          const double far = P.ref_side * P.separation;
          const double l1 = std::fabs(layer);
          const double l2 = std::fabs(far - layer);
          // each layer must be one of the drawing's pair spacings (the layer pairs make peaks of their own);
          // a counter run or a stair's lines don't space out that way
          auto is_peak = [&](double v) {
            for (double f : first) {
              if (std::fabs(v - f) <= 0.15 * f) return true;
            }
            return false;
          };
          const bool layers_ok = l1 >= wide_lo && l1 <= wide_hi && l2 >= wide_lo && l2 <= wide_hi && is_peak(l1) &&
                                 is_peak(l2);
          if (layers_ok) {
            P.composite = true;
            P.layer = layer;
          } else {
            full = false;
          }
        }
        if (full || wall_thick) {
          covered[q] += within;
          if (covered[q] >= 0.7 * (a1 - a0)) nested[q] = 1;
        }
      }
    }
    std::vector<Pair> kept;
    for (std::size_t i = 0; i < pairs.size(); ++i) {
      if (nested[i] == 0) kept.push_back(pairs[i]);
    }
    pairs = std::move(kept);
    // A drawing's two-layer walls are one construction: they share a thickness and make up a real share of
    // its walls. Scattered three-line patterns (a counter run against a wall, a stair's edge) do neither.
    std::vector<std::pair<double, double>> comp;  // separation, length
    double total = 0.0;
    for (const auto& q : pairs) {
      total += q.s1 - q.s0;
      if (q.composite) comp.emplace_back(q.separation, q.s1 - q.s0);
    }
    if (!comp.empty()) {
      std::sort(comp.begin(), comp.end());
      double half = 0.0;
      for (const auto& c : comp) half += 0.5 * c.second;
      double median = comp.front().first;
      for (const auto& c : comp) {
        half -= c.second;
        if (half <= 0) {
          median = c.first;
          break;
        }
      }
      double agree = 0.0;
      for (const auto& c : comp) {
        if (std::fabs(c.first - median) <= 0.15 * median) agree += c.second;
      }
      const bool enough = agree >= 0.1 * total;
      for (auto& q : pairs) {
        if (q.composite && (!enough || std::fabs(q.separation - median) > 0.15 * median)) q.composite = false;
      }
    }
  }
  // single-layer walls stay within about twice the thinnest; counters and fixtures don't
  auto peaks = thickness_peaks(pairs, p, 1e9);
  // a drawing with hardly any single-layer walls: their thicknesses are the layers' (first-pass peaks)
  if (peaks.empty()) peaks = first;
  if (!peaks.empty()) {
    const double thinnest = *std::min_element(peaks.begin(), peaks.end());
    peaks.erase(std::remove_if(peaks.begin(), peaks.end(), [&](double v) { return v > p.single_max * thinnest; }),
                peaks.end());
  }
  if (peaks.empty()) return out;
  const double thin = *std::min_element(peaks.begin(), peaks.end());
  const double thick = *std::max_element(peaks.begin(), peaks.end());
  const double mode = thin;  // the thinnest common wall: interior partitions
  const double px_per_in = mode / p.nominal_thickness_in;
  out.thickness_mode = mode;
  out.thicknesses = peaks;
  out.px_per_inch = px_per_in;

  // the drawing's two-layer wall thicknesses: separations of the pairs found to be two-layer, weighted by length
  std::vector<double> composite_thicknesses;
  {
    std::vector<Pair> comp;
    for (const auto& q : pairs) {
      if (q.composite) {
        comp.push_back(q);
        comp.back().composite = false;  // thickness_peaks leaves two-layer pairs out
      }
    }
    if (!comp.empty()) composite_thicknesses = thickness_peaks(comp, p, 1e9);
  }

  // claim faces, longest overlap first
  std::sort(pairs.begin(), pairs.end(), [](const Pair& a, const Pair& b) { return a.s1 - a.s0 > b.s1 - b.s0; });
  // a line is the face of at most one wall, whichever side the wall is on
  std::vector<std::vector<Interval>> claims(segs.size());
  std::vector<Piece> pieces;
  for (const auto& q : pairs) {
    if (q.separation < p.mode_low * thin) continue;
    // a two-layer wall where its layer line breaks (at a window, say) is still one of the drawing's
    // two-layer thicknesses
    bool two_layer_thick = false;
    for (double c : composite_thicknesses) two_layer_thick = two_layer_thick || std::fabs(q.separation - c) <= 0.08 * c + 1.0;
    // a two-layer pair is checked by its structure (a full-length middle line, wall-thick layers), not a ratio
    const double limit = (q.composite || two_layer_thick) ? p.max_separation : p.mode_high * thick;
    if (q.separation > limit) continue;
    auto& cr = claims[q.ref];
    auto& co = claims[q.other];
    if (claimed(cr, q.s0, q.s1) > p.claim_limit || claimed(co, q.o0, q.o1) > p.claim_limit) continue;
    cr.emplace_back(q.s0, q.s1);
    co.emplace_back(q.o0, q.o1);
    const Segment& R = segs[q.ref];
    const Segment& O = segs[q.other];
    const Vec2 u = R.dir();
    const Vec2 ou = O.dir();
    const Vec2 p0 = R.a + u * q.s0;
    const Vec2 p1 = R.a + u * q.s1;
    const Vec2 f0 = O.a + ou * dot(p0 - O.a, ou);
    const Vec2 f1 = O.a + ou * dot(p1 - O.a, ou);
    // a composite's layer line, from the centerline along the piece's normal (the piece runs along ref)
    const double layer = q.composite ? q.layer - q.ref_side * 0.5 * q.separation : 0.0;
    pieces.push_back({(p0 + f0) * 0.5, (p1 + f1) * 0.5, 0.5 * (dist(p0, f0) + dist(p1, f1)), true, q.composite, layer});
  }

  // join pieces of one wall split where another wall meets a face
  const double join_angle = 3.0 * kPi / 180.0;
  for (bool changed = true; changed;) {
    changed = false;
    for (std::size_t i = 0; i < pieces.size(); ++i) {
      if (!pieces[i].alive) continue;
      for (std::size_t j = 0; j < pieces.size(); ++j) {
        if (j == i || !pieces[j].alive) continue;
        const auto c = collinear(pieces[i], pieces[j], join_angle);
        if (!c.ok || c.gap > 2.2 * mode) continue;
        pieces[i] = merge(pieces[i], pieces[j]);
        pieces[j].alive = false;
        changed = true;
      }
    }
  }

  // the drawing's wall directions: peaks of the length-weighted piece angle histogram. A short piece's
  // own direction is only a few pixels' worth, so it must agree with one of them and takes it.
  {
    std::vector<double> hist(180, 0.0);
    for (const auto& w : pieces) {
      if (!w.alive || w.length() < 3.0 * w.t) continue;
      double a = std::atan2(w.u().y, w.u().x) * 180.0 / kPi;
      if (a < 0) a += 180.0;
      hist[static_cast<std::size_t>(a) % 180] += w.length();
    }
    std::vector<double> sm(180, 0.0);
    double total = 0.0;
    for (std::size_t i = 0; i < 180; ++i) {
      total += hist[i];
      for (int d = -2; d <= 2; ++d) sm[i] += hist[(i + 180 + static_cast<std::size_t>(d + 180)) % 180];
    }
    std::vector<double> directions;
    for (std::size_t i = 0; i < 180; ++i) {
      const double l = sm[(i + 179) % 180];
      const double r = sm[(i + 1) % 180];
      if (sm[i] >= l && sm[i] > r && sm[i] >= 0.015 * total) {
        // refine within the peak by the weighted mean of its bins
        double wsum = 0.0;
        double asum = 0.0;
        for (int d = -2; d <= 2; ++d) {
          const double w = hist[(i + 180 + static_cast<std::size_t>(d + 180)) % 180];
          wsum += w;
          asum += w * (static_cast<double>(i) + d + 0.5);
        }
        directions.push_back(wsum > 0 ? asum / wsum : static_cast<double>(i) + 0.5);
      }
    }
    for (auto& w : pieces) {
      if (!w.alive || w.length() >= 3.0 * w.t || directions.empty()) continue;
      double a = std::atan2(w.u().y, w.u().x) * 180.0 / kPi;
      double best = 1e300;
      double best_peak = 0.0;
      for (double pk : directions) {
        double d = std::fabs(a - pk);
        while (d > 180.0) d -= 180.0;
        d = std::min(d, 180.0 - d);
        if (d < best) {
          best = d;
          best_peak = pk;
        }
      }
      if (best > 6.0) {
        w.alive = false;
        continue;
      }
      Vec2 u = unit(best_peak * kPi / 180.0);
      if (dot(u, w.u()) < 0) u = -u;
      const Vec2 c = (w.a + w.b) * 0.5;
      const double half = 0.5 * w.length();
      w.a = c - u * half;
      w.b = c + u * half;
    }
  }

  for (const auto& w : pieces) {
    if (w.alive) out.debug_pieces.push_back({w.a.x, w.a.y, w.b.x, w.b.y, w.t});
  }

  // bridge openings between collinear pieces, nearest gaps first
  struct Found {
    std::string kind;
    Vec2 center;
    double width;
    Vec2 hinge;       // swing: the hinge jamb's centerline point
    Vec2 side_dir;    // swing, bifold: the side the symbol is on
    bool has_hinge;
    bool has_side;
  };
  std::vector<Found> found;
  for (bool changed = true; changed;) {
    changed = false;
    double best_gap = 1e300;
    std::size_t bi = 0;
    std::size_t bj = 0;
    Found bf{};
    for (std::size_t i = 0; i < pieces.size(); ++i) {
      if (!pieces[i].alive) continue;
      for (std::size_t j = 0; j < pieces.size(); ++j) {
        if (j == i || !pieces[j].alive) continue;
        const auto c = collinear(pieces[i], pieces[j], join_angle);
        if (!c.ok || c.j0 < c.a1) continue;  // j must lie beyond i's b end
        const double g = c.gap;
        if (g < p.min_opening_in * px_per_in || g > p.max_opening_in * px_per_in || g >= best_gap) continue;
        bool blocked = false;
        for (std::size_t k = 0; k < pieces.size() && !blocked; ++k) {
          if (k == i || k == j || !pieces[k].alive) continue;
          const auto ck = collinear(pieces[i], pieces[k], join_angle);
          blocked = ck.ok && ck.j1 > c.a1 && ck.j0 < c.j0;
        }
        if (blocked) continue;
        const Piece& A = pieces[i];
        const double t = 0.5 * (A.t + pieces[j].t);
        const Vec2 u = normalized(pieces[j].at(0.5 * pieces[j].length()) - A.at(0.5 * A.length()));
        const Vec2 g0 = A.a + u * c.a1;
        const Vec2 g1 = A.a + u * c.j0;
        const bool caps = capped(ink, g0, -u, t, p.ink_threshold) && capped(ink, g1, u, t, p.ink_threshold);
        const auto ev = gap_evidence(ink, g0, g1, perp(u), t, caps, p, px_per_in);
        if (ev.kind.empty()) continue;
        best_gap = g;
        bi = i;
        bj = j;
        const Vec2 hinge_pt = ev.hinge == 1 ? g1 : g0;
        const double width = ev.width > 0 ? ev.width : dist(g0, g1);
        const Vec2 center = ev.width > 0 ? hinge_pt + (ev.hinge == 1 ? -u : u) * (0.5 * width) : (g0 + g1) * 0.5;
        bf = {ev.kind, center, width, hinge_pt, perp(u) * ev.side, ev.hinge >= 0, ev.side != 0};
      }
    }
    if (best_gap < 1e299) {
      found.push_back(bf);
      pieces[bi] = merge(pieces[bi], pieces[bj]);
      pieces[bj].alive = false;
      changed = true;
    }
  }

  // windows: ink filling the inside of a wall between its faces, over a stretch longer than it is thick
  for (const auto& w : pieces) {
    if (!w.alive) continue;
    const double L = w.length();
    std::vector<Interval> runs;
    std::vector<char> inked_at;  // per 1-pixel step: any ink in the band
    // the line between the layers runs the whole wall, so it is the band of offsets around the layer that is
    // inked over most of the length; glass is inked only where the windows are. Skip exactly that band.
    double skip_lo = 1.0;
    double skip_hi = 0.0;
    if (w.layered) {
      const double a0 = -0.2 * w.t;
      const int na = static_cast<int>(std::floor(0.4 * w.t)) + 1;
      std::vector<int> cover(static_cast<std::size_t>(na), 0);
      int steps = 0;
      for (double s = 0.0; s <= L; s += 1.0, ++steps) {
        for (int i = 0; i < na; ++i) {
          const Vec2 q = w.at(s, a0 + i);
          const int x = static_cast<int>(std::lround(q.x));
          const int y = static_cast<int>(std::lround(q.y));
          if (ink.contains(x, y) && static_cast<double>(ink.at(x, y)) > p.ink_threshold) ++cover[static_cast<std::size_t>(i)];
        }
      }
      auto full = [&](int i) { return i >= 0 && i < na && cover[static_cast<std::size_t>(i)] >= 0.6 * steps; };
      int c = static_cast<int>(std::lround(w.layer - a0));
      // start from the most covered offset within 2.5 of the estimated layer
      int best = -1;
      for (int i = c - 2; i <= c + 2; ++i) {
        if (i >= 0 && i < na && (best < 0 || cover[static_cast<std::size_t>(i)] > cover[static_cast<std::size_t>(best)])) best = i;
      }
      if (best >= 0 && full(best)) {
        int lo = best;
        int hi = best;
        while (full(lo - 1)) --lo;
        while (full(hi + 1)) ++hi;
        skip_lo = a0 + lo - 1.0;
        skip_hi = a0 + hi + 1.0;
      } else {
        skip_lo = w.layer - 2.5;
        skip_hi = w.layer + 2.5;
      }
    }
    double start = -1.0;
    for (double s = 0.0; s <= L; s += 1.0) {
      bool any = false;
      for (double a = -0.2 * w.t; a <= 0.2 * w.t && !any; a += 1.0) {
        if (a >= skip_lo && a <= skip_hi) continue;  // the line between the layers
        const Vec2 q = w.at(s, a);
        const int x = static_cast<int>(std::lround(q.x));
        const int y = static_cast<int>(std::lround(q.y));
        any = ink.contains(x, y) && static_cast<double>(ink.at(x, y)) > p.ink_threshold;
      }
      inked_at.push_back(any ? 1 : 0);
      if (any && start < 0) start = s;
      if (!any && start >= 0) {
        runs.emplace_back(start, s);
        start = -1.0;
      }
    }
    if (start >= 0) runs.emplace_back(start, L);
    std::vector<Interval> merged;
    for (const auto& x : runs) {
      if (!merged.empty() && x.first <= merged.back().second + 3.0) {
        merged.back().second = x.second;
      } else {
        merged.push_back(x);
      }
    }
    for (const auto& [lo, hi] : merged) {
      if (hi - lo < 1.5 * w.t) continue;
      // glass is a solid line along the window; the blurred edge of a layer line is speckle along the whole
      // wall, which the small-gap merge above would otherwise join into one long false window
      int on = 0;
      int n = 0;
      for (auto k = static_cast<std::size_t>(lo); k < static_cast<std::size_t>(hi) && k < inked_at.size(); ++k) {
        on += inked_at[k];
        ++n;
      }
      if (n > 0 && on < 0.8 * n) continue;
      const Vec2 c = w.at(0.5 * (lo + hi));
      bool inside_opening = false;
      for (const auto& f : found) {
        inside_opening = inside_opening || dist(f.center, c) < 0.5 * (f.width + hi - lo);
      }
      if (!inside_opening) found.push_back({"window", c, hi - lo, {}, {}, false, false});
    }
  }

  // junctions: snap each end to the nearest crossing wall centerline
  std::vector<std::size_t> live;
  for (std::size_t i = 0; i < pieces.size(); ++i) {
    if (pieces[i].alive) live.push_back(i);
  }
  const std::size_t n_live = live.size();
  std::vector<Piece> walls;
  for (auto i : live) walls.push_back(pieces[i]);
  std::vector<std::array<Snap, 2>> snaps(n_live);
  for (std::size_t i = 0; i < n_live; ++i) {
    const Piece& W = walls[i];
    for (int k = 0; k < 2; ++k) {
      const Vec2 e = k == 0 ? W.a : W.b;
      const Vec2 out_dir = k == 0 ? -W.u() : W.u();
      double best = 1e300;
      for (std::size_t j = 0; j < n_live; ++j) {
        if (j == i) continue;
        const Piece& V = walls[j];
        if (line_angle_between(W.u(), V.u()) < 20.0 * kPi / 180.0) continue;
        Vec2 x;
        if (!intersect_lines(W.a, W.u(), V.a, V.u(), x)) continue;
        const double d = dist(e, x);
        if (d > 0.5 * (V.t + W.t) + 4.0 || dot(x - e, out_dir) < -(0.5 * V.t + 4.0)) continue;
        const double along = dot(x - V.a, V.u());
        if (along < -(0.5 * W.t + 4.0) || along > V.length() + 0.5 * W.t + 4.0) continue;
        if (d < best) {
          best = d;
          snaps[i][static_cast<std::size_t>(k)] = {true, j, x, along};
        }
      }
    }
  }
  std::vector<std::vector<double>> splits(n_live);
  std::vector<std::array<bool, 2>> supported(n_live, {false, false});
  std::vector<Piece> snapped = walls;
  for (std::size_t i = 0; i < n_live; ++i) {
    for (std::size_t k = 0; k < 2; ++k) {
      const auto& s = snaps[i][k];
      if (!s.found) continue;
      (k == 0 ? snapped[i].a : snapped[i].b) = s.point;
      supported[i][k] = true;
      const Piece& V = walls[s.wall];
      const double margin = 0.5 * walls[i].t + 4.0;
      if (s.along <= margin) {
        snapped[s.wall].a = s.point;
        supported[s.wall][0] = true;
      } else if (s.along >= V.length() - margin) {
        snapped[s.wall].b = s.point;
        supported[s.wall][1] = true;
      } else {
        splits[s.wall].push_back(s.along);
      }
    }
  }
  // a door between a free wall end and the face of a wall across from it: extend the wall to meet it
  for (std::size_t i = 0; i < n_live; ++i) {
    for (std::size_t k = 0; k < 2; ++k) {
      if (supported[i][k]) continue;
      const Piece& W = snapped[i];
      const Vec2 e = k == 0 ? W.a : W.b;
      const Vec2 out_dir = k == 0 ? -W.u() : W.u();
      double best = 1e300;
      std::size_t bj = 0;
      Vec2 bx;
      double b_along = 0.0;
      for (std::size_t j = 0; j < n_live; ++j) {
        if (j == i) continue;
        const Piece& V = snapped[j];
        if (line_angle_between(W.u(), V.u()) < 20.0 * kPi / 180.0) continue;
        Vec2 x;
        if (!intersect_lines(e, out_dir, V.a, V.u(), x)) continue;
        const double s = dot(x - e, out_dir);
        const double along = dot(x - V.a, V.u());
        if (s <= 0 || along < -(0.5 * W.t + 4.0) || along > V.length() + 0.5 * W.t + 4.0) continue;
        if (s < best) {
          best = s;
          bj = j;
          bx = x;
          b_along = along;
        }
      }
      if (best > 1e299) continue;
      const double g = best - 0.5 * snapped[bj].t;
      if (g < p.min_opening_in * px_per_in || g > p.max_opening_in * px_per_in) continue;
      const Vec2 g0 = e;
      const Vec2 g1 = e + out_dir * g;
      const auto ev = gap_evidence(ink, g0, g1, perp(out_dir), W.t, false, p, px_per_in);
      if (ev.kind != "swing" && ev.kind != "bifold") continue;
      const Vec2 hinge_pt = ev.hinge == 1 ? g1 : g0;
      const double width = ev.width > 0 ? ev.width : g;
      const Vec2 center = ev.width > 0 ? hinge_pt + (ev.hinge == 1 ? -out_dir : out_dir) * (0.5 * width) : (g0 + g1) * 0.5;
      found.push_back({ev.kind, center, width, hinge_pt, perp(out_dir) * ev.side, ev.hinge >= 0, ev.side != 0});
      (k == 0 ? snapped[i].a : snapped[i].b) = bx;
      supported[i][k] = true;
      const Piece& V = walls[bj];
      const double along_orig = dot(bx - V.a, V.u());
      if (along_orig <= 0.5 * W.t + 4.0) {
        snapped[bj].a = bx;
        supported[bj][0] = true;
      } else if (along_orig >= V.length() - 0.5 * W.t - 4.0) {
        snapped[bj].b = bx;
        supported[bj][1] = true;
      } else {
        splits[bj].push_back(along_orig);
      }
      (void)b_along;
    }
  }
  // unsupported ends: a cap closes a free wall end
  for (std::size_t i = 0; i < n_live; ++i) {
    const Piece& W = snapped[i];
    if (!supported[i][0]) supported[i][0] = capped(ink, W.a, W.u(), W.t, p.ink_threshold);
    if (!supported[i][1]) supported[i][1] = capped(ink, W.b, -W.u(), W.t, p.ink_threshold);
  }

  for (std::size_t i = 0; i < n_live; ++i) {
    out.debug_snapped.push_back({snapped[i].a.x, snapped[i].a.y, snapped[i].b.x, snapped[i].b.y,
                                 static_cast<double>(supported[i][0]) + 2.0 * static_cast<double>(supported[i][1])});
  }

  // graph: nodes at ends and T splits, merged within 2 px
  const double merge_px = std::max(2.0, 0.25 * mode);
  auto node = [&](Vec2 q) {
    for (std::size_t k = 0; k < out.nodes.size(); ++k) {
      if (dist(out.nodes[k], q) <= merge_px) return static_cast<int>(k);
    }
    out.nodes.push_back(q);
    return static_cast<int>(out.nodes.size() - 1);
  };
  for (std::size_t i = 0; i < n_live; ++i) {
    if (!supported[i][0] && !supported[i][1]) continue;
    const Piece& W = snapped[i];
    std::vector<double> cuts = splits[i];
    // splits were measured on the unsnapped wall; re-measure on the snapped one
    for (auto& c : cuts) c = dot(walls[i].a + walls[i].u() * c - W.a, W.u());
    std::sort(cuts.begin(), cuts.end());
    double prev = 0.0;
    int prev_node = node(W.a);
    for (double c : cuts) {
      if (c <= prev + 1.0 || c >= W.length() - 1.0) continue;
      const int nn = node(W.at(c));
      if (nn != prev_node) out.walls.push_back({prev_node, nn, W.t, W.layered, W.layer});
      prev = c;
      prev_node = nn;
    }
    const int last = node(W.b);
    if (last != prev_node) out.walls.push_back({prev_node, last, W.t, W.layered, W.layer});
  }

  // keep the building: drop small wall components (stroked lettering pairs up too) and anything away from
  // the largest component (a title block, a border)
  {
    const std::size_t nn = out.nodes.size();
    std::vector<std::size_t> parent(nn);
    for (std::size_t i = 0; i < nn; ++i) parent[i] = i;
    auto find = [&](std::size_t x) {
      while (parent[x] != x) x = parent[x] = parent[parent[x]];
      return x;
    };
    for (const auto& e : out.walls) parent[find(static_cast<std::size_t>(e.a))] = find(static_cast<std::size_t>(e.b));
    std::vector<double> length(nn, 0.0);
    std::vector<std::array<double, 4>> box(nn, {1e300, 1e300, -1e300, -1e300});
    for (const auto& e : out.walls) {
      const auto r = find(static_cast<std::size_t>(e.a));
      const Vec2 a = out.nodes[static_cast<std::size_t>(e.a)];
      const Vec2 b = out.nodes[static_cast<std::size_t>(e.b)];
      length[r] += dist(a, b);
      for (Vec2 q : {a, b}) {
        box[r] = {std::min(box[r][0], q.x), std::min(box[r][1], q.y), std::max(box[r][2], q.x), std::max(box[r][3], q.y)};
      }
    }
    // grow the building from its largest component: any substantial component near one already kept joins
    // it (a building can come apart where a junction is missed)
    const auto biggest = static_cast<std::size_t>(std::max_element(length.begin(), length.end()) - length.begin());
    const double margin = 10.0 * mode;
    std::vector<char> keep(nn, 0);
    keep[biggest] = 1;
    auto near = [&](const std::array<double, 4>& a, const std::array<double, 4>& b) {
      return a[2] >= b[0] - margin && a[0] <= b[2] + margin && a[3] >= b[1] - margin && a[1] <= b[3] + margin;
    };
    for (bool grew = true; grew;) {
      grew = false;
      for (std::size_t r = 0; r < nn; ++r) {
        if (keep[r] != 0 || length[r] < 15.0 * mode) continue;
        for (std::size_t s = 0; s < nn && keep[r] == 0; ++s) {
          if (keep[s] != 0 && near(box[r], box[s])) {
            keep[r] = 1;
            grew = true;
          }
        }
      }
    }
    std::vector<WallEdge> kept;
    for (const auto& e : out.walls) {
      if (keep[find(static_cast<std::size_t>(e.a))] != 0) kept.push_back(e);
    }
    out.walls = std::move(kept);
  }

  // openings onto the final edges
  for (const auto& f : found) {
    double best = 1e300;
    int wi = -1;
    for (std::size_t k = 0; k < out.walls.size(); ++k) {
      const Vec2 a = out.nodes[static_cast<std::size_t>(out.walls[k].a)];
      const Vec2 b = out.nodes[static_cast<std::size_t>(out.walls[k].b)];
      const Vec2 u = normalized(b - a);
      const double s = dot(f.center - a, u);
      if (s < -1.0 || s > dist(a, b) + 1.0) continue;
      const double d = std::fabs(dot(f.center - a, perp(u)));
      if (d < best && d <= out.walls[k].thickness) {
        best = d;
        wi = static_cast<int>(k);
      }
    }
    WallOpening o{f.kind, f.center, f.width, wi, -1, 0};
    if (wi >= 0) {
      const Vec2 a = out.nodes[static_cast<std::size_t>(out.walls[static_cast<std::size_t>(wi)].a)];
      const Vec2 b = out.nodes[static_cast<std::size_t>(out.walls[static_cast<std::size_t>(wi)].b)];
      if (f.has_hinge) o.hinge = dist(f.hinge, a) <= dist(f.hinge, b) ? 0 : 1;
      if (f.has_side) o.side = dot(f.side_dir, perp(normalized(b - a))) >= 0 ? 1 : -1;
    }
    if (wi >= 0) out.openings.push_back(o);
  }
  return out;
}

}  // namespace fort
