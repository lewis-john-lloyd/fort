// Reading a plan sheet end to end: gray pixels in, the wall graph out, and the graph as JSON. The command-line
// tool and the WASM module both call these, so the research evals and the app see the same reader and the
// same format.
#pragma once

#include <string>
#include <vector>

#include "fort/image.hpp"
#include "fort/segments.hpp"
#include "fort/walls.hpp"

namespace fort {

struct SheetReading {
  WallGraph graph;
  std::vector<Segment> segments;  // merged line segments the walls were paired from
  std::size_t ridge_points = 0;
  std::size_t raw_segments = 0;
};

// Ink, ridges, segments, walls and openings, with the default parameters.
SheetReading read_sheet(const Gray& gray);

// The graph as JSON. `research` adds the debug pieces the evals plot.
std::string graph_json(const WallGraph& g, bool research);
std::string segments_json(const std::vector<Segment>& segs);

}  // namespace fort
