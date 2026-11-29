// One level's plan, in inches, from a wall graph in photo pixels and the drawing's dimensions (decisions 7,
// 14, 15).
//
// Unknowns: every wall node's plan position, the homography from plan to photo, and the position along its
// wall of any opening a dimension points at. Factors:
// - each node where the photo shows it (Huber, sigma in px),
// - each wall along one of the plan's directions, multiples of 45 degrees (Cauchy, so a wall that really is
//   off the grid drops out),
// - each dimension: the distance between the features its extension lines point at, along its direction,
//   is the labeled value (Cauchy, sigma in inches): the blueprint is a strong prior, not a hard constraint,
//   and a wrong label loses its influence instead of bending the plan.
// The angle priors leave the plan defined up to a similarity; one node is pinned and the dimensions set the
// scale.
#pragma once

#include <array>
#include <vector>

#include "fort/geometry.hpp"
#include "fort/lm.hpp"
#include "fort/walls.hpp"

namespace fort {

struct DimensionObservation {
  double value_in = 0.0;
  Vec2 a;  // photo px: where the two extension lines meet the dimension line, or the measured points
  Vec2 b;
};

struct PlanParams {
  double node_sigma_px = 1.5;
  double angle_sigma_deg = 0.3;
  double dimension_sigma_in = 0.5;
  double max_feature_distance_px = 400.0;  // along an extension line, from its end to the feature
};

struct DimensionResult {
  bool used = false;      // both ends found a feature
  int feature_a = -1;     // node index, or -(opening index) - 2
  int feature_b = -1;
  int face_a = 0;         // -1, 0, +1: which face of the feature's wall, along the dimension, or its center
  int face_b = 0;
  double value_in = 0.0;
  double measured_in = 0.0;  // in the solved plan
};

struct PlanResult {
  std::vector<Vec2> nodes_in;
  std::array<double, 9> homography{};  // plan inches to photo px, row-major
  std::vector<DimensionResult> dims;
  double px_per_inch = 0.0;            // the initial scale estimate
  lm::Summary summary;
};

PlanResult solve_plan(const WallGraph& graph, const std::vector<DimensionObservation>& dims,
                      const PlanParams& params = {});

}  // namespace fort
