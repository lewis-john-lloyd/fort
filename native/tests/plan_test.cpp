// A made-up plan (inches) seen through a known perspective: the solve must recover it from the photo
// positions and the dimensions, and a misread dimension must lose its influence.
#include <array>
#include <cmath>
#include <vector>

#include "check.hpp"
#include "fort/plan.hpp"

namespace {

using fort::Vec2;

// plan inches to photo px: about 3 px per inch, a small rotation and some perspective
Vec2 photo(Vec2 X) {
  const std::array<double, 9> H{2.9, -0.15, 400.0, 0.12, 3.05, 300.0, 8e-5, -5e-5, 1.0};
  const double w = H[6] * X.x + H[7] * X.y + H[8];
  return {(H[0] * X.x + H[1] * X.y + H[2]) / w, (H[3] * X.x + H[4] * X.y + H[5]) / w};
}

// A 40 ft by 24 ft outline with an interior wall at x = 180 in, 6 in exterior and 4.5 in interior walls,
// all as centerlines.
struct Example {
  std::vector<Vec2> plan{{3, 3}, {477, 3}, {477, 285}, {3, 285}, {180, 3}, {180, 285}};
  fort::WallGraph graph;
  std::vector<fort::DimensionObservation> dims;

  Example() {
    for (Vec2 X : plan) graph.nodes.push_back(photo(X));
    // thickness as the photo shows it: the faces projected at the wall's middle
    auto wall = [&](int a, int b, double t_in) {
      const Vec2 A = plan[static_cast<std::size_t>(a)];
      const Vec2 B = plan[static_cast<std::size_t>(b)];
      const Vec2 m = (A + B) * 0.5;
      const Vec2 n = fort::perp(fort::normalized(B - A));
      return fort::WallEdge{a, b, fort::dist(photo(m + n * (0.5 * t_in)), photo(m - n * (0.5 * t_in)))};
    };
    graph.walls = {wall(0, 4, 6), wall(4, 1, 6), wall(1, 2, 6), wall(2, 5, 6), wall(5, 3, 6), wall(3, 0, 6),
                   wall(4, 5, 4.5)};
    // overall width and depth to the outer faces, and the interior wall's center from the left outer face
    dims.push_back({480.0, photo({0, 0}), photo({480, 0})});
    dims.push_back({288.0, photo({0, 0}), photo({0, 288})});
    dims.push_back({180.0, photo({0, 288}), photo({180, 288})});
    dims.push_back({300.0, photo({180, 288}), photo({480, 288})});
  }
};

// Compare the solved nodes to the true plan after removing translation and rotation only.
double rms_error(const std::vector<Vec2>& solved, const std::vector<Vec2>& truth) {
  Vec2 cs;
  Vec2 ct;
  for (std::size_t i = 0; i < solved.size(); ++i) {
    cs += solved[i];
    ct += truth[i];
  }
  cs = cs / static_cast<double>(solved.size());
  ct = ct / static_cast<double>(truth.size());
  double num = 0.0;
  double den = 0.0;
  for (std::size_t i = 0; i < solved.size(); ++i) {
    const Vec2 a = solved[i] - cs;
    const Vec2 b = truth[i] - ct;
    num += fort::cross(a, b);
    den += fort::dot(a, b);
  }
  const double phi = std::atan2(num, den);
  double sum = 0.0;
  for (std::size_t i = 0; i < solved.size(); ++i) {
    const Vec2 a = solved[i] - cs;
    const Vec2 r{std::cos(phi) * a.x - std::sin(phi) * a.y, std::sin(phi) * a.x + std::cos(phi) * a.y};
    const Vec2 d = r - (truth[i] - ct);
    sum += fort::dot(d, d);
  }
  return std::sqrt(sum / static_cast<double>(solved.size()));
}

void recovers_the_plan() {
  const Example ex;
  const auto r = fort::solve_plan(ex.graph, ex.dims);
  CHECK(r.nodes_in.size() == ex.plan.size());
  CHECK(rms_error(r.nodes_in, ex.plan) < 0.1);
  for (const auto& d : r.dims) {
    CHECK(d.used);
    CHECK_NEAR(d.measured_in, d.value_in, 0.1);
  }
  // the overall width is measured to the outer faces: the ends are the corners' faces, not their centers
  CHECK(r.dims[0].face_a != 0 && r.dims[0].face_b != 0);
  CHECK(r.dims[2].face_b == 0);  // the interior wall's center
}

void a_misread_dimension_is_outvoted() {
  Example ex;
  ex.dims.push_back({200.0, ex.dims[2].a, ex.dims[2].b});  // the same 180 in span, misread as 200
  const auto r = fort::solve_plan(ex.graph, ex.dims);
  CHECK(rms_error(r.nodes_in, ex.plan) < 0.5);
  CHECK(std::fabs(r.dims.back().measured_in - 200.0) > 15.0);  // it stands out
  CHECK_NEAR(r.dims[2].measured_in, 180.0, 0.5);
}

}  // namespace

int main() {
  recovers_the_plan();
  a_misread_dimension_is_outvoted();
  return fort::test::result();
}
