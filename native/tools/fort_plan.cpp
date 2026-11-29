// Command-line plan solve for research and evals. Reads a wall graph and dimensions as plain text, writes the
// solved plan as plain text.
//
// Input:
//   nodes N          then N lines: x y            (photo px)
//   walls M          then M lines: a b thickness  (node indices, px)
//   openings P       then P lines: kind cx cy width wall
//   dims K           then K lines: value_in ax ay bx by
//   scale 1          then one line: the extractor's rough px per inch (optional)
// Output:
//   nodes N          then N lines: X Y            (plan inches)
//   dims K           then K lines: used feature_a face_a feature_b face_b value_in measured_in
//   homography       then 9 numbers, plan inches to photo px
//   summary iterations initial_cost final_cost px_per_inch
#include <fstream>
#include <iostream>
#include <string>

#include "fort/plan.hpp"

int main(int argc, char** argv) {
  if (argc != 3) {
    std::cerr << "usage: fort_plan IN.txt OUT.txt\n";
    return 2;
  }
  std::ifstream in(argv[1]);
  fort::WallGraph g;
  std::vector<fort::DimensionObservation> dims;
  std::string key;
  std::size_t n = 0;
  while (in >> key >> n) {
    for (std::size_t i = 0; i < n; ++i) {
      if (key == "nodes") {
        fort::Vec2 p;
        in >> p.x >> p.y;
        g.nodes.push_back(p);
      } else if (key == "walls") {
        fort::WallEdge e;
        in >> e.a >> e.b >> e.thickness;
        g.walls.push_back(e);
      } else if (key == "openings") {
        fort::WallOpening o;
        in >> o.kind >> o.center.x >> o.center.y >> o.width >> o.wall;
        g.openings.push_back(o);
      } else if (key == "scale") {
        in >> g.px_per_inch;
      } else if (key == "dims") {
        fort::DimensionObservation d;
        in >> d.value_in >> d.a.x >> d.a.y >> d.b.x >> d.b.y;
        dims.push_back(d);
      }
    }
  }
  const auto r = fort::solve_plan(g, dims);
  std::ofstream out(argv[2]);
  out.precision(10);
  out << "nodes " << r.nodes_in.size() << "\n";
  for (const auto& p : r.nodes_in) out << p.x << ' ' << p.y << "\n";
  out << "dims " << r.dims.size() << "\n";
  for (const auto& d : r.dims) {
    out << (d.used ? 1 : 0) << ' ' << d.feature_a << ' ' << d.face_a << ' ' << d.feature_b << ' ' << d.face_b << ' '
        << d.value_in << ' ' << d.measured_in << "\n";
  }
  out << "homography 9\n";
  for (double h : r.homography) out << h << ' ';
  out << "\nsummary " << r.summary.iterations << ' ' << r.summary.initial_cost << ' ' << r.summary.final_cost << ' '
      << r.px_per_inch << "\n";
  std::cerr << r.summary.iterations << " iterations, cost " << r.summary.initial_cost << " -> " << r.summary.final_cost
            << "\n";
  return 0;
}
