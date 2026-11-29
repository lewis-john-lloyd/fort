#include <cmath>

#include "check.hpp"
#include "draw.hpp"
#include "fort/filter.hpp"
#include "fort/ridges.hpp"
#include "fort/segments.hpp"

namespace {

std::vector<fort::Segment> segments_of(const fort::Gray& img) {
  const auto ridges = fort::detect_ridges(fort::ink_from_gray(img));
  return fort::merge_collinear(fort::grow_segments(ridges));
}

const fort::Segment* longest(const std::vector<fort::Segment>& segs) {
  const fort::Segment* best = nullptr;
  for (const auto& s : segs) {
    if (best == nullptr || s.length() > best->length()) best = &s;
  }
  return best;
}

void a_slanted_line_is_one_segment_at_its_place() {
  auto img = fort::test::paper(240, 160);
  const fort::Vec2 a{30.0, 40.3};
  const fort::Vec2 b{210.0, 112.7};
  fort::test::line(img, a, b);
  const auto segs = segments_of(img);
  const auto* s = longest(segs);
  CHECK(s != nullptr);
  if (s == nullptr) return;
  CHECK(s->length() > 0.95 * fort::dist(a, b) - 4.0);
  CHECK(fort::line_angle_between(s->dir(), b - a) < 0.5 * fort::kPi / 180.0);
  // the fitted line passes through the drawn one to a fraction of a pixel
  const fort::Vec2 n = fort::perp(fort::normalized(b - a));
  CHECK(std::fabs(fort::dot(s->a - a, n)) < 0.3);
  CHECK(std::fabs(fort::dot(s->b - a, n)) < 0.3);
}

void a_broken_line_is_merged_but_a_door_gap_is_not() {
  auto img = fort::test::paper(300, 80);
  fort::test::line(img, {20, 40}, {120, 40});
  fort::test::line(img, {126, 40}, {200, 40});  // a 6 px break
  fort::test::line(img, {260, 40}, {290, 40});  // a 60 px gap
  const auto segs = segments_of(img);
  int long_ones = 0;
  for (const auto& s : segs) {
    if (s.length() > 150.0) ++long_ones;
  }
  CHECK(long_ones == 1);
  bool far_piece = false;
  for (const auto& s : segs) far_piece = far_piece || (s.a.x > 250.0 && s.length() > 20.0);
  CHECK(far_piece);
}

}  // namespace

int main() {
  a_slanted_line_is_one_segment_at_its_place();
  a_broken_line_is_merged_but_a_door_gap_is_not();
  return fort::test::result();
}
