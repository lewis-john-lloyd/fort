#include "fort/segments.hpp"

#include <algorithm>
#include <cmath>
#include <deque>

namespace fort {

void Moments::add(Vec2 p, double weight) {
  w += weight;
  x += weight * p.x;
  y += weight * p.y;
  xx += weight * p.x * p.x;
  xy += weight * p.x * p.y;
  yy += weight * p.y * p.y;
}

Moments& Moments::operator+=(const Moments& o) {
  w += o.w;
  x += o.x;
  y += o.y;
  xx += o.xx;
  xy += o.xy;
  yy += o.yy;
  return *this;
}

void Moments::principal(Vec2& dir, double& rms) const {
  const Vec2 c = mean();
  const double cxx = xx / w - c.x * c.x;
  const double cxy = xy / w - c.x * c.y;
  const double cyy = yy / w - c.y * c.y;
  const double theta = 0.5 * std::atan2(2.0 * cxy, cxx - cyy);
  dir = unit(theta);
  const double mean_eig = 0.5 * (cxx + cyy);
  const double rad = std::sqrt(0.25 * (cxx - cyy) * (cxx - cyy) + cxy * cxy);
  rms = std::sqrt(std::max(0.0, mean_eig - rad));
}

namespace {

double angle_diff(double a, double b) {
  double d = std::fabs(a - b);
  while (d > kPi) d -= kPi;
  return std::min(d, kPi - d);
}

// Fit a segment to points, splitting at the median until each piece is straight enough.
void fit(const Ridges& r, std::vector<std::int32_t>& pts, const SegmentParams& params, std::vector<Segment>& out) {
  if (static_cast<int>(pts.size()) < params.min_points) return;
  Moments m;
  for (auto i : pts) {
    const auto& p = r.points[static_cast<std::size_t>(i)];
    m.add(p.p, static_cast<double>(p.strength));
  }
  Vec2 dir;
  double rms = 0.0;
  m.principal(dir, rms);
  const Vec2 c = m.mean();
  if (rms > params.max_rms && static_cast<int>(pts.size()) >= 2 * params.min_points) {
    std::sort(pts.begin(), pts.end(), [&](std::int32_t i, std::int32_t j) {
      return dot(r.points[static_cast<std::size_t>(i)].p - c, dir) < dot(r.points[static_cast<std::size_t>(j)].p - c, dir);
    });
    const auto half = static_cast<std::ptrdiff_t>(pts.size() / 2);
    std::vector<std::int32_t> lo(pts.begin(), pts.begin() + half);
    std::vector<std::int32_t> hi(pts.begin() + half, pts.end());
    fit(r, lo, params, out);
    fit(r, hi, params, out);
    return;
  }
  if (rms > params.max_rms) return;
  double smin = 1e300;
  double smax = -1e300;
  for (auto i : pts) {
    const double s = dot(r.points[static_cast<std::size_t>(i)].p - c, dir);
    smin = std::min(smin, s);
    smax = std::max(smax, s);
  }
  if (smax - smin < params.min_length) return;
  out.push_back({c + dir * smin, c + dir * smax, m, static_cast<int>(pts.size())});
}

}  // namespace

std::vector<Segment> grow_segments(const Ridges& r, const SegmentParams& params) {
  std::vector<char> used(r.points.size(), 0);
  std::vector<Segment> out;
  std::vector<std::int32_t> region;
  std::deque<std::int32_t> queue;
  for (std::size_t seed = 0; seed < r.points.size(); ++seed) {
    if (used[seed] != 0) continue;
    region.clear();
    queue.clear();
    used[seed] = 1;
    queue.push_back(static_cast<std::int32_t>(seed));
    double cx = 0.0;
    double cy = 0.0;
    double mean_angle = r.points[seed].angle;
    while (!queue.empty()) {
      const auto i = queue.front();
      queue.pop_front();
      region.push_back(i);
      const auto& p = r.points[static_cast<std::size_t>(i)];
      const auto w = static_cast<double>(p.strength);
      cx += w * std::cos(2.0 * p.angle);
      cy += w * std::sin(2.0 * p.angle);
      mean_angle = 0.5 * std::atan2(cy, cx);
      for (int dy = -1; dy <= 1; ++dy) {
        for (int dx = -1; dx <= 1; ++dx) {
          const int nx = p.x + dx;
          const int ny = p.y + dy;
          if ((dx == 0 && dy == 0) || !r.index.contains(nx, ny)) continue;
          const auto j = r.index.at(nx, ny);
          if (j < 0 || used[static_cast<std::size_t>(j)] != 0) continue;
          if (angle_diff(r.points[static_cast<std::size_t>(j)].angle, mean_angle) > params.angle_tolerance) continue;
          used[static_cast<std::size_t>(j)] = 1;
          queue.push_back(j);
        }
      }
    }
    fit(r, region, params, out);
  }
  return out;
}

namespace {

double seg_angle(const Segment& s) {
  const Vec2 d = s.b - s.a;
  double a = std::atan2(d.y, d.x);
  if (a < 0) a += kPi;
  if (a >= kPi) a -= kPi;
  return a;
}

// Try to merge b into a; true if merged.
bool try_merge(Segment& a, const Segment& b, const SegmentParams& params) {
  const Vec2 u = a.dir();
  const Vec2 n = perp(u);
  if (line_angle_between(u, b.dir()) > params.merge_angle) return false;
  if (std::fabs(dot(b.a - a.a, n)) > params.merge_offset || std::fabs(dot(b.b - a.a, n)) > params.merge_offset) {
    return false;
  }
  const double a0 = 0.0;
  const double a1 = a.length();
  const double b0 = std::min(dot(b.a - a.a, u), dot(b.b - a.a, u));
  const double b1 = std::max(dot(b.a - a.a, u), dot(b.b - a.a, u));
  const double gap = std::max({b0 - a1, a0 - b1, 0.0});
  if (gap > params.merge_gap) return false;
  Moments m = a.m;
  m += b.m;
  Vec2 dir;
  double rms = 0.0;
  m.principal(dir, rms);
  const Vec2 c = m.mean();
  double smin = 1e300;
  double smax = -1e300;
  for (Vec2 p : {a.a, a.b, b.a, b.b}) {
    const double s = dot(p - c, dir);
    smin = std::min(smin, s);
    smax = std::max(smax, s);
  }
  a = {c + dir * smin, c + dir * smax, m, a.support + b.support};
  return true;
}

}  // namespace

std::vector<Segment> merge_collinear(std::vector<Segment> segs, const SegmentParams& params) {
  bool changed = true;
  while (changed) {
    changed = false;
    std::sort(segs.begin(), segs.end(), [](const Segment& a, const Segment& b) { return seg_angle(a) < seg_angle(b); });
    const std::size_t n = segs.size();
    std::vector<double> ang(n);
    for (std::size_t i = 0; i < n; ++i) ang[i] = seg_angle(segs[i]);
    std::vector<char> dead(n, 0);
    for (std::size_t i = 0; i < n; ++i) {
      if (dead[i] != 0) continue;
      // candidates within the angle window, wrapping around pi
      for (std::size_t step = 1; step < n; ++step) {
        const std::size_t j = (i + step) % n;
        double d = ang[j] - ang[i];
        if (d < 0) d += kPi;
        if (d > params.merge_angle) break;
        if (dead[j] != 0) continue;
        Segment& big = segs[i].length() >= segs[j].length() ? segs[i] : segs[j];
        const Segment& small = &big == &segs[i] ? segs[j] : segs[i];
        if (try_merge(big, small, params)) {
          if (&big != &segs[i]) segs[i] = big;
          dead[j] = 1;
          ang[i] = seg_angle(segs[i]);
          changed = true;
        }
      }
    }
    std::vector<Segment> kept;
    kept.reserve(n);
    for (std::size_t i = 0; i < n; ++i) {
      if (dead[i] == 0) kept.push_back(segs[i]);
    }
    segs = std::move(kept);
  }
  return segs;
}

}  // namespace fort
