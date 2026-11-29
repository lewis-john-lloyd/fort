// Image filters for line drawings: separable Gaussian derivatives, and flattening uneven paper.
#pragma once

#include <vector>

#include "fort/image.hpp"

namespace fort {

// A sampled Gaussian (order 0), or its first or second derivative, with radius ceil(4 sigma).
std::vector<float> gaussian_kernel(double sigma, int order);

// Convolve rows with kx, then columns with ky, clamping at the border.
Field separable(const Field& in, const std::vector<float>& kx, const std::vector<float>& ky);

// Ink as a fraction of the local paper brightness, 0 on paper and up to 1 on black: 1 - gray / paper,
// with paper estimated by a coarse block maximum, so shadows and light gradients drop out.
Field ink_from_gray(const Gray& gray, int block = 16);

}  // namespace fort
