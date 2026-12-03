// Command-line wall extractor for research and evals: reads a binary PGM, writes JSON.
//
//   fort_walls IN.pgm OUT.json [--segments SEG.json]

#include <chrono>
#include <fstream>
#include <iostream>
#include <string>

#include "fort/image.hpp"
#include "fort/read.hpp"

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
  const auto r = fort::read_sheet(fort::read_pgm(argv[1]));
  const auto t1 = clock::now();
  if (!seg_path.empty()) std::ofstream(seg_path) << fort::segments_json(r.segments);
  std::ofstream(argv[2]) << fort::graph_json(r.graph, true);
  std::cerr << r.ridge_points << " ridge points, " << r.raw_segments << " segments, " << r.segments.size()
            << " merged; " << r.graph.walls.size() << " walls, " << r.graph.openings.size() << " openings, mode "
            << r.graph.thickness_mode << " px; " << std::chrono::duration<double>(t1 - t0).count() << " s\n";
  return 0;
}
