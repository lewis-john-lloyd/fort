#include <cstddef>

#include "check.hpp"
#include "draw.hpp"
#include "fort/filter.hpp"

namespace {

using fort::gaussian_kernel;

void kernels_have_the_right_moments() {
  for (double sigma : {0.8, 1.5, 3.0}) {
    const auto g0 = gaussian_kernel(sigma, 0);
    const auto g1 = gaussian_kernel(sigma, 1);
    const auto g2 = gaussian_kernel(sigma, 2);
    const auto r = static_cast<double>(g0.size() / 2);
    double s0 = 0;
    double m1 = 0;
    double m2 = 0;
    for (std::size_t i = 0; i < g0.size(); ++i) {
      const double x = static_cast<double>(i) - r;
      s0 += static_cast<double>(g0[i]);
      m1 += x * static_cast<double>(g1[i]);
      m2 += x * x * static_cast<double>(g2[i]);
    }
    // smoothing keeps a constant; the first derivative of x is 1; the second derivative of x^2 is 2
    CHECK_NEAR(s0, 1.0, 1e-6);
    CHECK_NEAR(-m1, 1.0, 1e-2);
    CHECK_NEAR(m2, 2.0, 2e-2);
  }
}

void separable_derivative_of_a_ramp_is_its_slope() {
  fort::Field ramp(40, 20);
  for (int y = 0; y < 20; ++y) {
    for (int x = 0; x < 40; ++x) ramp.at(x, y) = static_cast<float>(0.5 * x);
  }
  const auto d = fort::separable(ramp, gaussian_kernel(1.5, 1), gaussian_kernel(1.5, 0));
  CHECK_NEAR(static_cast<double>(d.at(20, 10)), 0.5, 1e-2);
}

void ink_ignores_uneven_paper_and_finds_lines() {
  auto img = fort::test::paper(200, 120);
  // light falling off across the sheet
  for (int y = 0; y < img.height; ++y) {
    for (int x = 0; x < img.width; ++x) img.at(x, y) = static_cast<std::uint8_t>(230 - x / 4);
  }
  fort::test::line(img, {20, 60}, {180, 60});
  const auto ink = fort::ink_from_gray(img);
  CHECK(static_cast<double>(ink.at(100, 20)) < 0.05);
  CHECK(static_cast<double>(ink.at(190, 100)) < 0.05);
  CHECK(static_cast<double>(ink.at(100, 60)) > 0.4);
}

}  // namespace

int main() {
  kernels_have_the_right_moments();
  separable_derivative_of_a_ramp_is_its_slope();
  ink_ignores_uneven_paper_and_finds_lines();
  return fort::test::result();
}
