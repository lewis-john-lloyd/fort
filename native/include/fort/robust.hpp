// Robust losses for the factor graph (decision 15): the blueprint is a strong prior, not a hard
// constraint, so a dimension that many photos contradict loses influence instead of bending the model.
//
// Each loss gives rho(s), its value on the squared, whitened residual s = r^2, and weight(s) =
// rho'(s), the factor iteratively reweighted least squares and Levenberg-Marquardt apply to that
// residual. Both are 1 near zero, so a small residual behaves exactly as plain least squares.
#pragma once

namespace fort::robust {

// Quadratic inside delta, linear outside.
struct Huber {
  double delta = 1.0;
  [[nodiscard]] double rho(double s) const;
  [[nodiscard]] double weight(double s) const;
};

// Influence falls off as 1/r for large residuals: a gross outlier still pulls, but barely.
struct Cauchy {
  double c = 1.0;
  [[nodiscard]] double rho(double s) const;
  [[nodiscard]] double weight(double s) const;
};

// No loss: plain least squares, for measurements that are trusted outright.
struct Trivial {
  [[nodiscard]] double rho(double s) const { return s; }
  [[nodiscard]] double weight(double /*s*/) const { return 1.0; }
};

}  // namespace fort::robust
