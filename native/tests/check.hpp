// A minimal test harness: no third-party framework until one earns its place.
#pragma once

#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace fort::test {

inline int failures = 0;

inline void check(bool ok, const char* expr, const char* file, int line) {
  if (!ok) {
    std::fprintf(stderr, "%s:%d: check failed: %s\n", file, line, expr);
    ++failures;
  }
}

inline void near(double a, double b, double tol, const char* expr, const char* file, int line) {
  if (!(std::fabs(a - b) <= tol)) {
    std::fprintf(stderr, "%s:%d: %s: %.17g vs %.17g (tol %.3g)\n", file, line, expr, a, b, tol);
    ++failures;
  }
}

inline int result() { return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE; }

}  // namespace fort::test

#define CHECK(expr) ::fort::test::check(static_cast<bool>(expr), #expr, __FILE__, __LINE__)
#define CHECK_NEAR(a, b, tol) ::fort::test::near((a), (b), (tol), #a " ~ " #b, __FILE__, __LINE__)
