#include "fort/image.hpp"

#include <cmath>
#include <fstream>
#include <stdexcept>

namespace fort {

float sample(const Field& f, double x, double y) {
  const double fx = std::floor(x);
  const double fy = std::floor(y);
  const int x0 = static_cast<int>(fx);
  const int y0 = static_cast<int>(fy);
  const auto ax = static_cast<float>(x - fx);
  const auto ay = static_cast<float>(y - fy);
  const float a = f.clamped(x0, y0);
  const float b = f.clamped(x0 + 1, y0);
  const float c = f.clamped(x0, y0 + 1);
  const float d = f.clamped(x0 + 1, y0 + 1);
  return (a * (1.0f - ax) + b * ax) * (1.0f - ay) + (c * (1.0f - ax) + d * ax) * ay;
}

namespace {

std::string token(std::istream& in) {
  std::string t;
  char c = 0;
  while (in.get(c)) {
    if (c == '#') {
      std::string skip;
      std::getline(in, skip);
      continue;
    }
    if (std::isspace(static_cast<unsigned char>(c)) != 0) {
      if (!t.empty()) break;
      continue;
    }
    t.push_back(c);
  }
  return t;
}

}  // namespace

Gray read_pgm(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) throw std::runtime_error("cannot open " + path);
  if (token(in) != "P5") throw std::runtime_error(path + ": not a binary PGM");
  const int w = std::stoi(token(in));
  const int h = std::stoi(token(in));
  const int maxval = std::stoi(token(in));
  if (w <= 0 || h <= 0 || maxval != 255) throw std::runtime_error(path + ": unsupported PGM");
  Gray img(w, h);
  in.read(reinterpret_cast<char*>(img.px.data()), static_cast<std::streamsize>(img.px.size()));
  if (!in) throw std::runtime_error(path + ": truncated");
  return img;
}

void write_pgm(const std::string& path, const Gray& img) {
  std::ofstream out(path, std::ios::binary);
  if (!out) throw std::runtime_error("cannot write " + path);
  out << "P5\n" << img.width << ' ' << img.height << "\n255\n";
  out.write(reinterpret_cast<const char*>(img.px.data()), static_cast<std::streamsize>(img.px.size()));
}

}  // namespace fort
