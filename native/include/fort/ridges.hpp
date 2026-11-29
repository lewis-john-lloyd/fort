// Thin drawn lines as ridges of the ink image: the Hessian's strongly negative eigenvalue across a line,
// kept only at its maximum across the line, located to a fraction of a pixel.
#pragma once

#include <cstdint>
#include <vector>

#include "fort/geometry.hpp"
#include "fort/image.hpp"

namespace fort {

struct RidgePoint {
  Vec2 p;          // subpixel center of the line
  double angle;    // the line's direction, in [0, pi)
  float strength;  // scale-normalized curvature across the line
  int x;
  int y;
};

struct Ridges {
  std::vector<RidgePoint> points;  // sorted by strength, strongest first
  Image<std::int32_t> index;       // per pixel: its entry in points, or -1
};

struct RidgeParams {
  double sigma = 1.5;       // Gaussian scale in px; about the drawn line width
  double threshold = 0.015;  // minimum strength kept
  double blob_ratio = 0.5;  // reject where the along-line curvature is this large too (dots, text blobs)
};

Ridges detect_ridges(const Field& ink, const RidgeParams& params = {});

}  // namespace fort
