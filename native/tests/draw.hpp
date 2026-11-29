// Drawing made-up test images: anti-aliased lines and arcs on paper, enough to exercise the extractor.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

#include "fort/geometry.hpp"
#include "fort/image.hpp"

namespace fort::test {

constexpr std::uint8_t kPaper = 225;
constexpr std::uint8_t kInk = 70;

inline Gray paper(int w, int h) { return Gray(w, h, kPaper); }

// Darken pixels within half_width of the shape, with a one-pixel soft edge.
template <class Distance>
void stroke(Gray& img, Distance distance, double half_width) {
  for (int y = 0; y < img.height; ++y) {
    for (int x = 0; x < img.width; ++x) {
      const double d = distance(Vec2{static_cast<double>(x), static_cast<double>(y)});
      const double cover = std::clamp(half_width + 0.5 - d, 0.0, 1.0);
      if (cover <= 0.0) continue;
      const double v = static_cast<double>(img.at(x, y)) * (1.0 - cover) + kInk * cover;
      img.at(x, y) = static_cast<std::uint8_t>(std::min(static_cast<double>(img.at(x, y)), v));
    }
  }
}

inline void line(Gray& img, Vec2 a, Vec2 b, double half_width = 0.7) {
  const Vec2 d = b - a;
  const double L2 = dot(d, d);
  stroke(img, [&](Vec2 p) {
    const double s = std::clamp(dot(p - a, d) / L2, 0.0, 1.0);
    return dist(p, a + d * s);
  }, half_width);
}

// Arc of radius r about c, from angle a0 to a1 (radians, image coordinates).
inline void arc(Gray& img, Vec2 c, double r, double a0, double a1, double half_width = 0.6) {
  stroke(img, [&](Vec2 p) {
    double a = std::atan2(p.y - c.y, p.x - c.x);
    const double lo = std::min(a0, a1);
    const double hi = std::max(a0, a1);
    while (a < lo) a += 2.0 * kPi;
    if (a <= hi) return std::fabs(dist(p, c) - r);
    return std::min(dist(p, c + unit(a0) * r), dist(p, c + unit(a1) * r));
  }, half_width);
}

}  // namespace fort::test
