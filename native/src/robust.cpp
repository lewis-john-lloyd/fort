#include "fort/robust.hpp"

#include <cmath>

namespace fort::robust {

double Huber::rho(double s) const {
  const double d2 = delta * delta;
  return s <= d2 ? s : 2.0 * delta * std::sqrt(s) - d2;
}

double Huber::weight(double s) const {
  const double d2 = delta * delta;
  return s <= d2 ? 1.0 : delta / std::sqrt(s);
}

double Cauchy::rho(double s) const {
  const double c2 = c * c;
  return c2 * std::log1p(s / c2);
}

double Cauchy::weight(double s) const {
  const double c2 = c * c;
  return 1.0 / (1.0 + s / c2);
}

}  // namespace fort::robust
