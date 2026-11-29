// A made-up room drawn in code: double-line walls 12 px thick, an interior wall meeting one at a T, a door
// with its swing arc, a window, and some lettering-sized clutter.
#include <cmath>
#include <cstdlib>

#include "check.hpp"
#include "draw.hpp"
#include "fort/filter.hpp"
#include "fort/ridges.hpp"
#include "fort/segments.hpp"
#include "fort/walls.hpp"

namespace {

using fort::Vec2;
namespace draw = fort::test;

constexpr double T = 12.0;  // wall thickness, px

fort::Gray room() {
  auto img = draw::paper(520, 380);
  // exterior: outer face 40..480 x 40..340, inner face inset by T
  const double x0 = 40, y0 = 40, x1 = 480, y1 = 340;
  draw::line(img, {x0, y0}, {x1, y0});
  draw::line(img, {x1, y0}, {x1, y1});
  draw::line(img, {x1, y1}, {x0, y1});
  draw::line(img, {x0, y1}, {x0, y0});
  // inner face, with a door gap in the bottom wall from x 150 to 230 (80 px), closed by caps
  draw::line(img, {x0 + T, y0 + T}, {260 - T / 2, y0 + T});
  draw::line(img, {260 + T / 2, y0 + T}, {x1 - T, y0 + T});
  draw::line(img, {x1 - T, y0 + T}, {x1 - T, y1 - T});
  draw::line(img, {x0 + T, y1 - T}, {x0 + T, y0 + T});
  draw::line(img, {x0 + T, y1 - T}, {150, y1 - T});
  draw::line(img, {230, y1 - T}, {x1 - T, y1 - T});
  // the outer face is cut at the door too: redraw the bottom outer face in two parts
  for (int x = 150; x <= 230; ++x) {
    for (int y = static_cast<int>(y1) - 2; y <= static_cast<int>(y1) + 2; ++y) img.at(x, y) = draw::kPaper;
  }
  draw::line(img, {150, y1 - T}, {150, y1});
  draw::line(img, {230, y1 - T}, {230, y1});
  // door: hinged at the left jamb on the inner face, leaf up, arc to the right jamb
  const Vec2 hinge{150, y1 - T};
  draw::line(img, hinge, hinge + Vec2{0, -80});
  draw::arc(img, hinge, 80, -fort::kPi / 2, 0.0);
  // interior wall from the top wall's inner face down to y 220, centered at x 260, with an end cap
  draw::line(img, {260 - T / 2, y0 + T}, {260 - T / 2, 220});
  draw::line(img, {260 + T / 2, y0 + T}, {260 + T / 2, 220});
  draw::line(img, {260 - T / 2, 220}, {260 + T / 2, 220});
  // window in the right wall from y 120 to 200: caps and a glass line at the center
  draw::line(img, {x1 - T, 120}, {x1, 120});
  draw::line(img, {x1 - T, 200}, {x1, 200});
  draw::line(img, {x1 - T / 2, 120}, {x1 - T / 2, 200});
  // clutter: a lettering-sized box and a dimension line outside
  draw::line(img, {100, 120}, {110, 120});
  draw::line(img, {100, 128}, {110, 128});
  draw::line(img, {x0, 20}, {x1, 20});
  return img;
}

fort::WallGraph extract(const fort::Gray& img) {
  const auto ink = fort::ink_from_gray(img);
  const auto segs = fort::merge_collinear(fort::grow_segments(fort::detect_ridges(ink)));
  return fort::extract_walls(ink, segs);
}

double covered_length(const fort::WallGraph& g, Vec2 a, Vec2 b) {
  // how much of the centerline a-b lies on some extracted wall, within 3 px
  const double L = fort::dist(a, b);
  const Vec2 u = (b - a) / L;
  int hit = 0;
  int total = 0;
  for (double s = 0; s <= L; s += 2.0) {
    ++total;
    const Vec2 p = a + u * s;
    for (const auto& w : g.walls) {
      const Vec2 wa = g.nodes[static_cast<std::size_t>(w.a)];
      const Vec2 wb = g.nodes[static_cast<std::size_t>(w.b)];
      const Vec2 wu = fort::normalized(wb - wa);
      const double along = fort::dot(p - wa, wu);
      if (along >= -3 && along <= fort::dist(wa, wb) + 3 && std::fabs(fort::dot(p - wa, fort::perp(wu))) <= 3) {
        ++hit;
        break;
      }
    }
  }
  return static_cast<double>(hit) / total;
}

void finds_the_walls_and_their_thickness() {
  const auto g = extract(room());
  const double h = T / 2;
  CHECK(covered_length(g, {40 + h, 40 + h}, {480 - h, 40 + h}) > 0.95);
  CHECK(covered_length(g, {480 - h, 40 + h}, {480 - h, 340 - h}) > 0.95);
  CHECK(covered_length(g, {40 + h, 340 - h}, {480 - h, 340 - h}) > 0.95);  // bridged across the door
  CHECK(covered_length(g, {40 + h, 40 + h}, {40 + h, 340 - h}) > 0.95);
  CHECK(covered_length(g, {260, 40 + h}, {260, 220}) > 0.9);
  CHECK_NEAR(g.thickness_mode, T, 1.0);
  for (const auto& w : g.walls) CHECK_NEAR(w.thickness, T, 1.5);
}

void the_interior_wall_meets_the_top_wall_at_a_t() {
  const auto g = extract(room());
  bool t_node = false;
  for (const auto& n : g.nodes) t_node = t_node || fort::dist(n, {260, 40 + T / 2}) < 3.0;
  CHECK(t_node);
}

void finds_the_door_and_the_window() {
  const auto g = extract(room());
  bool door = false;
  bool window = false;
  for (const auto& o : g.openings) {
    if (o.kind == "swing" && fort::dist(o.center, {190, 340 - T / 2}) < 6 && std::fabs(o.width - 80) < 6) door = true;
    if (o.kind == "window" && fort::dist(o.center, {480 - T / 2, 160}) < 6) window = true;
  }
  CHECK(door);
  CHECK(window);
}

// An outline drawn in two layers (a foundation wall and a framed wall on it, say): three lines, 10 px apart,
// with a single-layer interior wall across the middle.
fort::Gray two_layer_room() {
  auto img = draw::paper(520, 380);
  for (double inset : {0.0, 10.0, 20.0}) {
    const double x0 = 40 + inset, y0 = 40 + inset, x1 = 480 - inset, y1 = 340 - inset;
    draw::line(img, {x0, y0}, {x1, y0});
    draw::line(img, {x1, y0}, {x1, y1});
    draw::line(img, {x1, y1}, {x0, y1});
    draw::line(img, {x0, y1}, {x0, y0});
  }
  // the interior wall meets the inner face: open the inner line where it joins
  for (int y : {60, 320}) {
    for (int x = 255; x <= 265; ++x) {
      for (int d = -2; d <= 2; ++d) img.at(x, y + d) = draw::kPaper;
    }
  }
  draw::line(img, {255, 60}, {255, 320});
  draw::line(img, {265, 60}, {265, 320});
  return img;
}

void a_wall_drawn_in_two_layers_is_one_wall() {
  const auto g = extract(two_layer_room());
  int layered = 0;
  for (const auto& w : g.walls) {
    const Vec2 a = g.nodes[static_cast<std::size_t>(w.a)];
    const Vec2 b = g.nodes[static_cast<std::size_t>(w.b)];
    const bool interior = std::fabs(a.x - 260) < 3 && std::fabs(b.x - 260) < 3;
    if (interior) continue;
    CHECK_NEAR(w.thickness, 20.0, 1.5);
    if (w.layered) {
      ++layered;
      CHECK(std::fabs(w.layer) < 1.5);  // the layer line is at the center here
    }
  }
  CHECK(layered >= 4);
  CHECK(covered_length(g, {50, 50}, {470, 50}) > 0.95);
  CHECK(covered_length(g, {260, 60}, {260, 320}) > 0.9);
  CHECK(g.openings.empty());  // the line between the layers is not a window
}

void nothing_outside_the_building() {
  const auto g = extract(room());
  for (const auto& n : g.nodes) CHECK(n.y > 30.0);  // not the dimension line at y 20
}

}  // namespace

int main() {
  if (const char* dump = std::getenv("FORT_TEST_DUMP")) fort::write_pgm(dump, room());
  if (const char* dump = std::getenv("FORT_TEST_DUMP2")) fort::write_pgm(dump, two_layer_room());
  finds_the_walls_and_their_thickness();
  the_interior_wall_meets_the_top_wall_at_a_t();
  finds_the_door_and_the_window();
  nothing_outside_the_building();
  a_wall_drawn_in_two_layers_is_one_wall();
  return fort::test::result();
}
