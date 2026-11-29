// A small Levenberg-Marquardt solver for robust nonlinear least squares (decision 7).
//
// The state is a vector of doubles; each factor reads a few of them and returns whitened residuals (already
// divided by their standard deviation), with a robust loss on the squared norm. Jacobians are by central
// differences over each factor's own variables, and the normal equations are dense, which suits problems of
// a few hundred variables (one level of a plan). Robust losses enter by iteratively reweighting each factor.
#pragma once

#include <functional>
#include <vector>

namespace fort::lm {

enum class Loss { kTrivial, kHuber, kCauchy };

struct Factor {
  std::vector<int> vars;  // indices into the state
  int dim = 1;
  // values of vars, in order -> dim whitened residuals
  std::function<void(const double* v, double* r)> fn;
  Loss loss = Loss::kTrivial;
  double scale = 1.0;  // the robust loss's scale, in whitened units
};

struct Options {
  int max_iterations = 200;
  double function_tolerance = 1e-12;  // relative cost decrease that counts as converged
  double step_tolerance = 1e-12;      // relative step size that counts as converged
  double initial_lambda = 1e-4;
};

struct Summary {
  int iterations = 0;
  double initial_cost = 0.0;
  double final_cost = 0.0;
  bool converged = false;
};

// rho of a factor's squared whitened residual norm, and its derivative (the IRLS weight)
double rho(Loss loss, double scale, double s);
double weight(Loss loss, double scale, double s);

double cost(const std::vector<double>& x, const std::vector<Factor>& factors);
Summary solve(std::vector<double>& x, const std::vector<Factor>& factors, const Options& options = {});

// Solve the symmetric positive definite system a x = b in place (a is n x n, row-major); false if not SPD.
bool cholesky_solve(std::vector<double>& a, std::vector<double>& b, int n);

}  // namespace fort::lm
