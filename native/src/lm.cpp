#include "fort/lm.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>

#include "fort/robust.hpp"

namespace fort::lm {

double rho(Loss loss, double scale, double s) {
  switch (loss) {
    case Loss::kHuber:
      return robust::Huber{scale}.rho(s);
    case Loss::kCauchy:
      return robust::Cauchy{scale}.rho(s);
    case Loss::kTrivial:
      break;
  }
  return s;
}

double weight(Loss loss, double scale, double s) {
  switch (loss) {
    case Loss::kHuber:
      return robust::Huber{scale}.weight(s);
    case Loss::kCauchy:
      return robust::Cauchy{scale}.weight(s);
    case Loss::kTrivial:
      break;
  }
  return 1.0;
}

namespace {

std::size_t idx(int i) { return static_cast<std::size_t>(i); }

void gather(const std::vector<double>& x, const Factor& f, std::vector<double>& v) {
  v.resize(f.vars.size());
  for (std::size_t k = 0; k < f.vars.size(); ++k) v[k] = x[idx(f.vars[k])];
}

double factor_cost(const std::vector<double>& x, const Factor& f, std::vector<double>& v, std::vector<double>& r) {
  gather(x, f, v);
  r.assign(idx(f.dim), 0.0);
  f.fn(v.data(), r.data());
  double s = 0.0;
  for (double e : r) s += e * e;
  return rho(f.loss, f.scale, s);
}

}  // namespace

double cost(const std::vector<double>& x, const std::vector<Factor>& factors) {
  std::vector<double> v;
  std::vector<double> r;
  double c = 0.0;
  for (const auto& f : factors) c += factor_cost(x, f, v, r);
  return 0.5 * c;
}

bool cholesky_solve(std::vector<double>& a, std::vector<double>& b, int n) {
  const auto N = idx(n);
  for (std::size_t j = 0; j < N; ++j) {
    double d = a[j * N + j];
    for (std::size_t k = 0; k < j; ++k) d -= a[j * N + k] * a[j * N + k];
    if (!(d > 0.0)) return false;
    d = std::sqrt(d);
    a[j * N + j] = d;
    for (std::size_t i = j + 1; i < N; ++i) {
      double s = a[i * N + j];
      for (std::size_t k = 0; k < j; ++k) s -= a[i * N + k] * a[j * N + k];
      a[i * N + j] = s / d;
    }
  }
  for (std::size_t i = 0; i < N; ++i) {
    double s = b[i];
    for (std::size_t k = 0; k < i; ++k) s -= a[i * N + k] * b[k];
    b[i] = s / a[i * N + i];
  }
  for (std::size_t ii = N; ii-- > 0;) {
    double s = b[ii];
    for (std::size_t k = ii + 1; k < N; ++k) s -= a[k * N + ii] * b[k];
    b[ii] = s / a[ii * N + ii];
  }
  return true;
}

Summary solve(std::vector<double>& x, const std::vector<Factor>& factors, const Options& options) {
  Summary sum;
  const int n = static_cast<int>(x.size());
  const auto N = idx(n);
  double lambda = options.initial_lambda;
  double c = cost(x, factors);
  sum.initial_cost = c;
  std::vector<double> H(N * N);
  std::vector<double> g(N);
  std::vector<double> v;
  std::vector<double> r;
  std::vector<double> rp;
  std::vector<double> rm;
  std::vector<double> J;
  for (int it = 0; it < options.max_iterations; ++it) {
    sum.iterations = it + 1;
    std::fill(H.begin(), H.end(), 0.0);
    std::fill(g.begin(), g.end(), 0.0);
    for (const auto& f : factors) {
      gather(x, f, v);
      const std::size_t m = f.vars.size();
      const auto d = idx(f.dim);
      r.assign(d, 0.0);
      f.fn(v.data(), r.data());
      double s = 0.0;
      for (double e : r) s += e * e;
      const double w = weight(f.loss, f.scale, s);
      J.assign(d * m, 0.0);
      for (std::size_t k = 0; k < m; ++k) {
        const double h = 1e-6 * std::max(1.0, std::fabs(v[k]));
        const double keep = v[k];
        v[k] = keep + h;
        rp.assign(d, 0.0);
        f.fn(v.data(), rp.data());
        v[k] = keep - h;
        rm.assign(d, 0.0);
        f.fn(v.data(), rm.data());
        v[k] = keep;
        for (std::size_t q = 0; q < d; ++q) J[q * m + k] = (rp[q] - rm[q]) / (2.0 * h);
      }
      for (std::size_t a = 0; a < m; ++a) {
        const std::size_t ia = idx(f.vars[a]);
        for (std::size_t q = 0; q < d; ++q) g[ia] += w * J[q * m + a] * r[q];
        for (std::size_t b = 0; b < m; ++b) {
          const std::size_t ib = idx(f.vars[b]);
          double s2 = 0.0;
          for (std::size_t q = 0; q < d; ++q) s2 += J[q * m + a] * J[q * m + b];
          H[ia * N + ib] += w * s2;
        }
      }
    }
    bool stepped = false;
    for (int attempt = 0; attempt < 20 && !stepped; ++attempt) {
      std::vector<double> A = H;
      std::vector<double> step(N);
      for (std::size_t i = 0; i < N; ++i) {
        A[i * N + i] += lambda * std::max(H[i * N + i], 1e-9);
        step[i] = -g[i];
      }
      if (!cholesky_solve(A, step, n)) {
        lambda *= 10.0;
        continue;
      }
      std::vector<double> trial = x;
      double step_norm = 0.0;
      double x_norm = 0.0;
      for (std::size_t i = 0; i < N; ++i) {
        trial[i] += step[i];
        step_norm += step[i] * step[i];
        x_norm += x[i] * x[i];
      }
      const double ct = cost(trial, factors);
      if (ct < c) {
        const double decrease = (c - ct) / std::max(c, 1e-300);
        x = trial;
        c = ct;
        lambda = std::max(lambda / 3.0, 1e-12);
        stepped = true;
        if (decrease < options.function_tolerance ||
            std::sqrt(step_norm) < options.step_tolerance * (std::sqrt(x_norm) + options.step_tolerance)) {
          sum.converged = true;
          sum.final_cost = c;
          return sum;
        }
      } else {
        lambda *= 4.0;
      }
    }
    if (!stepped) {
      sum.converged = true;  // no step improves the cost: at a minimum to numerical precision
      break;
    }
  }
  sum.final_cost = c;
  return sum;
}

}  // namespace fort::lm
