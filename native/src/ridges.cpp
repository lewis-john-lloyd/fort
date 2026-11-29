#include "fort/ridges.hpp"

#include <algorithm>
#include <cmath>

#include "fort/filter.hpp"

namespace fort {

Ridges detect_ridges(const Field& ink, const RidgeParams& params) {
  const auto g0 = gaussian_kernel(params.sigma, 0);
  const auto g1 = gaussian_kernel(params.sigma, 1);
  const auto g2 = gaussian_kernel(params.sigma, 2);
  const Field ixx = separable(ink, g2, g0);
  const Field iyy = separable(ink, g0, g2);
  const Field ixy = separable(ink, g1, g1);
  const int w = ink.width;
  const int h = ink.height;
  const auto s2 = static_cast<float>(params.sigma * params.sigma);

  Field strength(w, h, 0.0f);
  Field angle(w, h, 0.0f);
  for (std::size_t i = 0; i < strength.px.size(); ++i) {
    const float a = ixx.px[i];
    const float c = iyy.px[i];
    const float b = ixy.px[i];
    const float mean = 0.5f * (a + c);
    const float rad = std::sqrt(0.25f * (a - c) * (a - c) + b * b);
    const float lmin = mean - rad;
    const float lmax = mean + rad;
    if (lmin >= 0.0f) continue;
    if (lmax < 0.0f && -lmax > static_cast<float>(params.blob_ratio) * -lmin) continue;
    strength.px[i] = -lmin * s2;
    float phi = 0.5f * std::atan2(2.0f * b, a - c);
    if (phi < 0.0f) phi += static_cast<float>(kPi);
    angle.px[i] = phi;
  }

  Ridges out;
  out.index = Image<std::int32_t>(w, h, -1);
  const auto thr = static_cast<float>(params.threshold);
  for (int y = 1; y < h - 1; ++y) {
    for (int x = 1; x < w - 1; ++x) {
      const float s = strength.at(x, y);
      if (s <= thr) continue;
      const double phi = static_cast<double>(angle.at(x, y));
      const Vec2 n{-std::sin(phi), std::cos(phi)};
      const float sm = sample(strength, x - n.x, y - n.y);
      const float sp = sample(strength, x + n.x, y + n.y);
      if (s < sm || s <= sp) continue;
      const float den = sm - 2.0f * s + sp;
      double delta = den < 0.0f ? 0.5 * static_cast<double>((sm - sp) / den) : 0.0;
      delta = std::clamp(delta, -0.5, 0.5);
      out.points.push_back({Vec2{static_cast<double>(x), static_cast<double>(y)} + n * delta, phi, s, x, y});
    }
  }
  std::sort(out.points.begin(), out.points.end(),
            [](const RidgePoint& a, const RidgePoint& b) { return a.strength > b.strength; });
  for (std::size_t i = 0; i < out.points.size(); ++i) {
    out.index.at(out.points[i].x, out.points[i].y) = static_cast<std::int32_t>(i);
  }
  return out;
}

}  // namespace fort
