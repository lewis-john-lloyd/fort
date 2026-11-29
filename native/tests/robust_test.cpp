#include "check.hpp"
#include "fort/robust.hpp"

#include <initializer_list>

using fort::robust::Cauchy;
using fort::robust::Huber;
using fort::robust::Trivial;

namespace {

// weight(s) must be rho'(s): compare with a central difference.
template <class Loss>
void weight_is_the_derivative(const Loss& loss) {
  for (double s : {0.01, 0.5, 0.99, 1.5, 4.0, 100.0}) {
    const double h = 1e-6 * s;
    const double numeric = (loss.rho(s + h) - loss.rho(s - h)) / (2.0 * h);
    CHECK_NEAR(loss.weight(s), numeric, 1e-6);
  }
}

void small_residuals_are_plain_least_squares() {
  CHECK_NEAR(Huber{2.0}.rho(1.0), 1.0, 1e-15);
  CHECK_NEAR(Huber{2.0}.weight(1.0), 1.0, 1e-15);
  CHECK_NEAR(Cauchy{1.0}.weight(0.0), 1.0, 1e-15);
  CHECK_NEAR(Cauchy{1.0}.rho(1e-9), 1e-9, 1e-15);
}

void outliers_lose_influence() {
  // A residual of 10 sigma: Huber keeps 1/10 of its pull, Cauchy about 1/100.
  CHECK_NEAR(Huber{1.0}.weight(100.0), 0.1, 1e-15);
  CHECK_NEAR(Cauchy{1.0}.weight(100.0), 1.0 / 101.0, 1e-15);
  CHECK(Cauchy{1.0}.weight(100.0) < Huber{1.0}.weight(100.0));
}

void huber_is_continuous_at_delta() {
  const Huber h{1.5};
  const double s = h.delta * h.delta;
  CHECK_NEAR(h.rho(s * (1 - 1e-12)), h.rho(s * (1 + 1e-12)), 1e-9);
  CHECK_NEAR(h.weight(s * (1 - 1e-12)), h.weight(s * (1 + 1e-12)), 1e-9);
}

}  // namespace

int main() {
  weight_is_the_derivative(Huber{1.0});
  weight_is_the_derivative(Huber{0.3});
  weight_is_the_derivative(Cauchy{1.0});
  weight_is_the_derivative(Cauchy{2.5});
  weight_is_the_derivative(Trivial{});
  small_residuals_are_plain_least_squares();
  outliers_lose_influence();
  huber_is_continuous_at_delta();
  return fort::test::result();
}
