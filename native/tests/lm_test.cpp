#include <cmath>
#include <vector>

#include "check.hpp"
#include "fort/lm.hpp"

namespace {

using fort::lm::Factor;
using fort::lm::Loss;

void rosenbrock() {
  std::vector<double> x{-1.2, 1.0};
  std::vector<Factor> f;
  f.push_back({{0}, 1, [](const double* v, double* r) { r[0] = 1.0 - v[0]; }});
  f.push_back({{0, 1}, 1, [](const double* v, double* r) { r[0] = 10.0 * (v[1] - v[0] * v[0]); }});
  const auto s = fort::lm::solve(x, f);
  CHECK(s.converged);
  CHECK_NEAR(x[0], 1.0, 1e-6);
  CHECK_NEAR(x[1], 1.0, 1e-6);
}

// Fit y = a x + b to points with two gross outliers: plain least squares is pulled off, Cauchy is not.
void robust_line(Loss loss, double tol, bool expect_close) {
  std::vector<double> xs;
  std::vector<double> ys;
  for (int i = 0; i < 20; ++i) {
    xs.push_back(i);
    ys.push_back(2.0 * i + 1.0 + 0.01 * ((i * 7) % 5 - 2));
  }
  ys[3] += 40.0;
  ys[15] -= 60.0;
  std::vector<double> p{0.0, 0.0};
  std::vector<Factor> f;
  for (std::size_t i = 0; i < xs.size(); ++i) {
    const double xi = xs[i];
    const double yi = ys[i];
    f.push_back({{0, 1}, 1, [xi, yi](const double* v, double* r) { r[0] = (v[0] * xi + v[1] - yi) / 0.05; }, loss, 1.0});
  }
  fort::lm::solve(p, f);
  const bool close = std::fabs(p[0] - 2.0) < tol && std::fabs(p[1] - 1.0) < 10 * tol;
  CHECK(close == expect_close);
}

void cholesky() {
  std::vector<double> a{4, 2, 2, 3};
  std::vector<double> b{2, 1};
  CHECK(fort::lm::cholesky_solve(a, b, 2));
  CHECK_NEAR(b[0], 0.5, 1e-12);
  CHECK_NEAR(b[1], 0.0, 1e-12);
  std::vector<double> bad{1, 2, 2, 1};
  std::vector<double> rhs{1, 1};
  CHECK(!fort::lm::cholesky_solve(bad, rhs, 2));
}

}  // namespace

int main() {
  rosenbrock();
  robust_line(Loss::kCauchy, 0.01, true);
  robust_line(Loss::kTrivial, 0.01, false);
  cholesky();
  return fort::test::result();
}
