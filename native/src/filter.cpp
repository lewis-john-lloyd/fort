#include "fort/filter.hpp"

#include <algorithm>
#include <cmath>

namespace fort {

std::vector<float> gaussian_kernel(double sigma, int order) {
  const int r = static_cast<int>(std::ceil(4.0 * sigma));
  std::vector<float> k(static_cast<std::size_t>(2 * r + 1));
  const double s2 = sigma * sigma;
  double sum = 0.0;
  for (int i = -r; i <= r; ++i) {
    sum += std::exp(-0.5 * i * i / s2);
  }
  for (int i = -r; i <= r; ++i) {
    const double x = i;
    const double g = std::exp(-0.5 * x * x / s2) / sum;
    double v = g;
    if (order == 1) v = -x / s2 * g;
    if (order == 2) v = (x * x / s2 - 1.0) / s2 * g;
    k[static_cast<std::size_t>(i + r)] = static_cast<float>(v);
  }
  return k;
}

Field separable(const Field& in, const std::vector<float>& kx, const std::vector<float>& ky) {
  const int w = in.width;
  const int h = in.height;
  const int rx = static_cast<int>(kx.size() / 2);
  const int ry = static_cast<int>(ky.size() / 2);
  Field tmp(w, h);
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      float acc = 0.0f;
      for (int i = -rx; i <= rx; ++i) {
        // correlation with the flipped kernel is convolution
        acc += kx[static_cast<std::size_t>(rx - i)] * in.clamped(x + i, y);
      }
      tmp.at(x, y) = acc;
    }
  }
  Field out(w, h);
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      float acc = 0.0f;
      for (int i = -ry; i <= ry; ++i) {
        acc += ky[static_cast<std::size_t>(ry - i)] * tmp.clamped(x, y + i);
      }
      out.at(x, y) = acc;
    }
  }
  return out;
}

Field ink_from_gray(const Gray& gray, int block) {
  const int w = gray.width;
  const int h = gray.height;
  const int bw = (w + block - 1) / block;
  const int bh = (h + block - 1) / block;
  Field bmax(bw, bh, 0.0f);
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      float& m = bmax.at(x / block, y / block);
      m = std::max(m, static_cast<float>(gray.at(x, y)));
    }
  }
  // grow by one block so a line on a block boundary still sees paper, then smooth
  Field grown(bw, bh);
  for (int y = 0; y < bh; ++y) {
    for (int x = 0; x < bw; ++x) {
      float m = 0.0f;
      for (int dy = -1; dy <= 1; ++dy) {
        for (int dx = -1; dx <= 1; ++dx) m = std::max(m, bmax.clamped(x + dx, y + dy));
      }
      grown.at(x, y) = m;
    }
  }
  const Field paper = separable(grown, gaussian_kernel(1.0, 0), gaussian_kernel(1.0, 0));
  Field ink(w, h);
  const double scale = 1.0 / block;
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      const float p = std::max(sample(paper, (x + 0.5) * scale - 0.5, (y + 0.5) * scale - 0.5), 1.0f);
      ink.at(x, y) = std::clamp(1.0f - static_cast<float>(gray.at(x, y)) / p, 0.0f, 1.0f);
    }
  }
  return ink;
}

}  // namespace fort
