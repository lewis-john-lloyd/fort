// Command-line wall extractor for research and evals: reads a binary PGM, writes JSON.
//
//   fort_walls IN.pgm OUT.json [--segments SEG.json]
#include <chrono>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <string>

#include "fort/filter.hpp"
#include "fort/image.hpp"
#include "fort/ridges.hpp"
#include "fort/segments.hpp"
#include "fort/walls.hpp"

namespace {

void write_segments(const std::string& path, const std::vector<fort::Segment>& segs) {
  std::ofstream out(path);
  out << "{\"segments\": [";
  for (std::size_t i = 0; i < segs.size(); ++i) {
    const auto& s = segs[i];
    char buf[160];
    std::snprintf(buf, sizeof buf, "%s[%.2f, %.2f, %.2f, %.2f, %.4f]", i ? ", " : "", s.a.x, s.a.y, s.b.x, s.b.y,
                  s.strength());
    out << buf;
  }
  out << "]}\n";
}

void write_graph(const std::string& path, const fort::WallGraph& g) {
  std::ofstream out(path);
  char buf[256];
  std::snprintf(buf, sizeof buf, "{\"thickness_mode\": %.3f, \"px_per_inch\": %.4f,\n \"nodes\": [", g.thickness_mode,
                g.px_per_inch);
  out << buf;
  for (std::size_t i = 0; i < g.nodes.size(); ++i) {
    std::snprintf(buf, sizeof buf, "%s[%.2f, %.2f]", i ? ", " : "", g.nodes[i].x, g.nodes[i].y);
    out << buf;
  }
  out << "],\n \"thicknesses\": [";
  for (std::size_t i = 0; i < g.thicknesses.size(); ++i) {
    std::snprintf(buf, sizeof buf, "%s%.2f", i ? ", " : "", g.thicknesses[i]);
    out << buf;
  }
  out << "],\n \"walls\": [";
  for (std::size_t i = 0; i < g.walls.size(); ++i) {
    char layer[32] = "null";
    if (g.walls[i].layered) std::snprintf(layer, sizeof layer, "%.2f", g.walls[i].layer);
    std::snprintf(buf, sizeof buf, "%s{\"a\": %d, \"b\": %d, \"t\": %.2f, \"layer\": %s}", i ? ", " : "", g.walls[i].a,
                  g.walls[i].b, g.walls[i].thickness, layer);
    out << buf;
  }
  out << "],\n \"openings\": [";
  for (std::size_t i = 0; i < g.openings.size(); ++i) {
    const auto& o = g.openings[i];
    std::snprintf(buf, sizeof buf,
                  "%s{\"kind\": \"%s\", \"center\": [%.2f, %.2f], \"width\": %.2f, \"wall\": %d, \"hinge\": %d, "
                  "\"side\": %d}",
                  i ? ", " : "", o.kind.c_str(), o.center.x, o.center.y, o.width, o.wall, o.hinge, o.side);
    out << buf;
  }
  out << "],\n \"debug_pieces\": [";
  for (std::size_t i = 0; i < g.debug_pieces.size(); ++i) {
    const auto& d = g.debug_pieces[i];
    std::snprintf(buf, sizeof buf, "%s[%.2f, %.2f, %.2f, %.2f, %.2f]", i ? ", " : "", d[0], d[1], d[2], d[3], d[4]);
    out << buf;
  }
  out << "],\n \"debug_snapped\": [";
  for (std::size_t i = 0; i < g.debug_snapped.size(); ++i) {
    const auto& d = g.debug_snapped[i];
    std::snprintf(buf, sizeof buf, "%s[%.2f, %.2f, %.2f, %.2f, %.0f]", i ? ", " : "", d[0], d[1], d[2], d[3], d[4]);
    out << buf;
  }
  out << "]}\n";
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 3) {
    std::cerr << "usage: fort_walls IN.pgm OUT.json [--segments SEG.json]\n";
    return 2;
  }
  std::string seg_path;
  for (int i = 3; i + 1 < argc; i += 2) {
    if (std::string(argv[i]) == "--segments") seg_path = argv[i + 1];
  }
  using clock = std::chrono::steady_clock;
  const auto t0 = clock::now();
  const auto gray = fort::read_pgm(argv[1]);
  const auto ink = fort::ink_from_gray(gray);
  const auto ridges = fort::detect_ridges(ink);
  const auto t1 = clock::now();
  auto segs = fort::grow_segments(ridges);
  const auto n_raw = segs.size();
  segs = fort::merge_collinear(std::move(segs));
  const auto t2 = clock::now();
  if (!seg_path.empty()) write_segments(seg_path, segs);
  std::cerr << ridges.points.size() << " ridge points, " << n_raw << " segments, " << segs.size() << " merged; "
            << std::chrono::duration<double>(t1 - t0).count() << " s ridges, "
            << std::chrono::duration<double>(t2 - t1).count() << " s segments\n";
  const auto graph = fort::extract_walls(ink, segs);
  const auto t3 = clock::now();
  write_graph(argv[2], graph);
  std::cerr << graph.walls.size() << " walls, " << graph.openings.size() << " openings, mode " << graph.thickness_mode
            << " px; " << std::chrono::duration<double>(t3 - t2).count() << " s walls\n";
  return 0;
}
