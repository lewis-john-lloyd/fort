#include "fort/read.hpp"

#include <cstdio>
#include <string>
#include <utility>

#include "fort/filter.hpp"
#include "fort/ridges.hpp"

namespace fort {

SheetReading read_sheet(const Gray& gray) {
  SheetReading r;
  const auto ink = ink_from_gray(gray);
  const auto ridges = detect_ridges(ink);
  r.ridge_points = ridges.points.size();
  auto segs = grow_segments(ridges);
  r.raw_segments = segs.size();
  r.segments = merge_collinear(std::move(segs));
  r.graph = extract_walls(ink, r.segments);
  return r;
}

namespace {

// Appends printf-formatted text; every caller's output fits the buffer.
template <class... Args>
void put(std::string& out, const char* fmt, Args... args) {
  char buf[256];
  const int n = std::snprintf(buf, sizeof buf, fmt, args...);
  if (n > 0) out.append(buf, static_cast<std::size_t>(n) < sizeof buf ? static_cast<std::size_t>(n) : sizeof buf - 1);
}

void put5(std::string& out, const std::vector<std::array<double, 5>>& rows, const char* fmt) {
  for (std::size_t i = 0; i < rows.size(); ++i) {
    const auto& d = rows[i];
    out += i ? ", " : "";
    put(out, fmt, d[0], d[1], d[2], d[3], d[4]);
  }
}

}  // namespace

std::string graph_json(const WallGraph& g, bool research) {
  std::string out;
  put(out, "{\"thickness_mode\": %.3f, \"px_per_inch\": %.4f,\n \"nodes\": [", g.thickness_mode, g.px_per_inch);
  for (std::size_t i = 0; i < g.nodes.size(); ++i) put(out, "%s[%.2f, %.2f]", i ? ", " : "", g.nodes[i].x, g.nodes[i].y);
  out += "],\n \"thicknesses\": [";
  for (std::size_t i = 0; i < g.thicknesses.size(); ++i) put(out, "%s%.2f", i ? ", " : "", g.thicknesses[i]);
  out += "],\n \"walls\": [";
  for (std::size_t i = 0; i < g.walls.size(); ++i) {
    char layer[32] = "null";
    if (g.walls[i].layered) std::snprintf(layer, sizeof layer, "%.2f", g.walls[i].layer);
    put(out, "%s{\"a\": %d, \"b\": %d, \"t\": %.2f, \"layer\": %s}", i ? ", " : "", g.walls[i].a, g.walls[i].b,
        g.walls[i].thickness, layer);
  }
  out += "],\n \"openings\": [";
  for (std::size_t i = 0; i < g.openings.size(); ++i) {
    const auto& o = g.openings[i];
    put(out, "%s{\"kind\": \"%s\", \"center\": [%.2f, %.2f], \"width\": %.2f, \"wall\": %d, \"hinge\": %d, \"side\": %d}",
        i ? ", " : "", o.kind.c_str(), o.center.x, o.center.y, o.width, o.wall, o.hinge, o.side);
  }
  out += "]";
  if (research) {
    out += ",\n \"debug_pieces\": [";
    put5(out, g.debug_pieces, "[%.2f, %.2f, %.2f, %.2f, %.2f]");
    out += "],\n \"debug_snapped\": [";
    put5(out, g.debug_snapped, "[%.2f, %.2f, %.2f, %.2f, %.0f]");
    out += "]";
  }
  out += "}\n";
  return out;
}

std::string segments_json(const std::vector<Segment>& segs) {
  std::string out = "{\"segments\": [";
  for (std::size_t i = 0; i < segs.size(); ++i) {
    const auto& s = segs[i];
    put(out, "%s[%.2f, %.2f, %.2f, %.2f, %.4f]", i ? ", " : "", s.a.x, s.a.y, s.b.x, s.b.y, s.strength());
  }
  out += "]}\n";
  return out;
}

}  // namespace fort
