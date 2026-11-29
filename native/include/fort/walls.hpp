// Walls from line segments, for drawings that draw a wall as its two face lines.
//
// 1. Pair: two parallel segments a wall's thickness apart, overlapping along their length, are the two
//    faces of a wall. The drawing's wall thickness is the dominant pair separation, weighted by length,
//    so stairs, counters and dimension rows (other spacings) drop out without a known scale.
// 2. Claim: each side of a segment is the face of at most one wall, longest pairs first, so a window's
//    inner lines cannot form a thin wall inside a real one.
// 3. Join: collinear pieces of one wall (split where another wall meets one face) are merged; a longer gap
//    is bridged as an opening only with evidence for one: a swing arc, bifold or slider marks, a dashed
//    garage door, or end caps on both jambs (a cased opening).
// 4. Windows: lines along the inside of a wall between its faces.
// 5. Junctions: a wall end near another wall's centerline snaps to it, as an L corner or a T that splits
//    the other wall. An end with no junction, cap or opening is unsupported; a piece with no supported
//    end is dropped (paired extension lines, for one).
#pragma once

#include <array>
#include <string>
#include <vector>

#include "fort/geometry.hpp"
#include "fort/image.hpp"
#include "fort/segments.hpp"

namespace fort {

struct WallParams {
  double pair_angle = 3.0 * kPi / 180.0;
  double min_separation = 4.0;   // px; the search range for wall thickness
  double max_separation = 45.0;  // px
  double overlap_factor = 0.5;   // a pair must overlap at least this many thicknesses
  double mode_low = 0.75;        // keep pairs from this multiple of the thinnest wall thickness peak
  double mode_high = 1.3;        // to this multiple of the thickest
  double single_max = 2.2;       // single-layer wall thicknesses, up to this multiple of the thinnest
  double claim_limit = 0.25;      // a pair is refused if this much of a face side is already claimed
  double ink_threshold = 0.12;    // ink fraction that counts as drawn
  double nominal_thickness_in = 4.75;  // the dominant wall's assumed thickness, for a rough scale
  double min_opening_in = 18.0;
  double max_opening_in = 20.0 * 12.0;
  double max_cased_in = 6.5 * 12.0;
};

struct WallOpening {
  std::string kind;  // swing, bifold, slider, garage, cased, window
  Vec2 center;
  double width = 0.0;  // px
  int wall = -1;       // edge index
  int hinge = -1;      // swing: 0 hinged at the edge's a side, 1 at b
  int side = 0;        // swing, bifold: +1 toward the edge's left normal, -1 right
};

struct WallEdge {
  int a = -1;
  int b = -1;
  double thickness = 0.0;  // px, face to face
  bool layered = false;    // drawn in two layers (a foundation wall and the framed wall on it, say)
  double layer = 0.0;      // then: the line between them, from the centerline toward the left of a to b, px
};

struct WallGraph {
  std::vector<Vec2> nodes;
  std::vector<WallEdge> walls;
  std::vector<WallOpening> openings;
  double thickness_mode = 0.0;  // px
  std::vector<double> thicknesses;  // px, each peak in the drawing's wall thickness histogram
  double px_per_inch = 0.0;     // rough, from the mode and nominal thickness
  // research: wall pieces after pairing and joining, before openings (ax, ay, bx, by, t)
  std::vector<std::array<double, 5>> debug_pieces;
  // research: snapped walls before the support and component filters (ax, ay, bx, by, supported ends)
  std::vector<std::array<double, 5>> debug_snapped;
};

WallGraph extract_walls(const Field& ink, const std::vector<Segment>& segs, const WallParams& params = {});

}  // namespace fort
