// Straight line segments from ridge points, grown the way LSD grows line-support regions: from the
// strongest point, add neighbors whose direction agrees with the region's, then fit a line by weighted
// PCA, splitting a region that is not straight enough. Collinear pieces broken by text, junctions or
// noise are then merged.
#pragma once

#include <vector>

#include "fort/geometry.hpp"
#include "fort/ridges.hpp"

namespace fort {

// Weighted first and second moments of a point set, so merged segments are refit exactly.
struct Moments {
  double w = 0.0;
  double x = 0.0;
  double y = 0.0;
  double xx = 0.0;
  double xy = 0.0;
  double yy = 0.0;

  void add(Vec2 p, double weight);
  Moments& operator+=(const Moments& o);
  [[nodiscard]] Vec2 mean() const { return {x / w, y / w}; }
  // Principal direction (unit) and the RMS spread across it.
  void principal(Vec2& dir, double& rms) const;
};

struct Segment {
  Vec2 a;
  Vec2 b;
  Moments m;
  int support = 0;  // ridge points behind it

  [[nodiscard]] double length() const { return dist(a, b); }
  [[nodiscard]] Vec2 dir() const { return normalized(b - a); }
  [[nodiscard]] double strength() const { return m.w / support; }
};

struct SegmentParams {
  double angle_tolerance = 15.0 * kPi / 180.0;  // region growing
  int min_points = 6;
  double max_rms = 0.8;      // px across the line before a region is split
  double min_length = 6.0;   // px, after fitting
  double merge_angle = 2.5 * kPi / 180.0;
  double merge_offset = 1.5;  // px, endpoints off the other segment's line
  double merge_gap = 10.0;    // px along the line
};

std::vector<Segment> grow_segments(const Ridges& ridges, const SegmentParams& params = {});
std::vector<Segment> merge_collinear(std::vector<Segment> segs, const SegmentParams& params = {});

}  // namespace fort
