// Small 2D geometry: points, directions and lines in image or plan coordinates.
#pragma once

#include <cmath>
#include <numbers>

namespace fort {

struct Vec2 {
  double x = 0.0;
  double y = 0.0;

  constexpr Vec2 operator+(Vec2 o) const { return {x + o.x, y + o.y}; }
  constexpr Vec2 operator-(Vec2 o) const { return {x - o.x, y - o.y}; }
  constexpr Vec2 operator*(double s) const { return {x * s, y * s}; }
  constexpr Vec2 operator/(double s) const { return {x / s, y / s}; }
  constexpr Vec2 operator-() const { return {-x, -y}; }
  constexpr Vec2& operator+=(Vec2 o) {
    x += o.x;
    y += o.y;
    return *this;
  }
};

constexpr Vec2 operator*(double s, Vec2 v) { return v * s; }
constexpr double dot(Vec2 a, Vec2 b) { return a.x * b.x + a.y * b.y; }
constexpr double cross(Vec2 a, Vec2 b) { return a.x * b.y - a.y * b.x; }
inline double norm(Vec2 v) { return std::hypot(v.x, v.y); }
inline double dist(Vec2 a, Vec2 b) { return norm(a - b); }
inline Vec2 normalized(Vec2 v) { return v / norm(v); }
// Rotated a quarter turn: in image coordinates (y down), the left-hand normal of a direction.
constexpr Vec2 perp(Vec2 v) { return {-v.y, v.x}; }
inline Vec2 unit(double angle) { return {std::cos(angle), std::sin(angle)}; }

// The angle between two undirected lines, in [0, pi/2].
inline double line_angle_between(Vec2 u, Vec2 v) {
  const double c = std::fabs(dot(u, v)) / (norm(u) * norm(v));
  return std::acos(c > 1.0 ? 1.0 : c);
}

// Intersection of the lines p + s u and q + r v; false when parallel.
inline bool intersect_lines(Vec2 p, Vec2 u, Vec2 q, Vec2 v, Vec2& out) {
  const double den = cross(u, v);
  if (std::fabs(den) < 1e-12) return false;
  const double s = cross(q - p, v) / den;
  out = p + u * s;
  return true;
}

constexpr double kPi = std::numbers::pi;

}  // namespace fort
