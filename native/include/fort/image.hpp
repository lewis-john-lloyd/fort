// Row-major single-channel images, and reading and writing binary PGM for the command-line tools.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace fort {

template <class T>
struct Image {
  int width = 0;
  int height = 0;
  std::vector<T> px;

  Image() = default;
  Image(int w, int h, T fill = T{})
      : width(w), height(h), px(static_cast<std::size_t>(w) * static_cast<std::size_t>(h), fill) {}

  [[nodiscard]] std::size_t index(int x, int y) const {
    return static_cast<std::size_t>(y) * static_cast<std::size_t>(width) + static_cast<std::size_t>(x);
  }
  [[nodiscard]] bool contains(int x, int y) const { return x >= 0 && y >= 0 && x < width && y < height; }
  T& at(int x, int y) { return px[index(x, y)]; }
  [[nodiscard]] const T& at(int x, int y) const { return px[index(x, y)]; }
  // Clamped to the border, for filters and sampling near the edge.
  [[nodiscard]] const T& clamped(int x, int y) const {
    x = x < 0 ? 0 : (x >= width ? width - 1 : x);
    y = y < 0 ? 0 : (y >= height ? height - 1 : y);
    return at(x, y);
  }
};

using Gray = Image<std::uint8_t>;
using Field = Image<float>;

// Bilinear sample of a field at a real-valued position, clamped to the border.
float sample(const Field& f, double x, double y);

// Binary PGM (P5, 8 bit). Throws std::runtime_error on anything else.
Gray read_pgm(const std::string& path);
void write_pgm(const std::string& path, const Gray& img);

}  // namespace fort
