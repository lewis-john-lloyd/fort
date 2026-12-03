// The WASM module's whole interface: a few C functions over the module's own memory (decision 18 keeps the
// boundary narrow). The app copies gray pixels in, calls fort_read_walls, and copies the JSON out.
//
//   ptr = fort_alloc(w * h); write pixels at ptr; json = fort_read_walls(ptr, w, h); fort_free(ptr)
//
// The returned string lives until the next call. On failure it is {"error": "..."}.

#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <exception>
#include <stdexcept>
#include <string>

#include "fort/image.hpp"
#include "fort/read.hpp"

namespace {
std::string last;  // NOLINT: the one result the caller reads before calling again
}

extern "C" {

void* fort_alloc(std::size_t n) { return std::malloc(n); }

void fort_free(void* p) { std::free(p); }

const char* fort_read_walls(const std::uint8_t* gray, int width, int height) {
  try {
    if (width <= 0 || height <= 0 || gray == nullptr) throw std::invalid_argument("empty image");
    fort::Gray g(width, height);
    const auto n = static_cast<std::size_t>(width) * static_cast<std::size_t>(height);
    std::copy(gray, gray + n, g.px.begin());
    last = fort::graph_json(fort::read_sheet(g).graph, false);
  } catch (const std::exception& e) {
    std::string msg;
    for (const char c : std::string(e.what())) {
      if (c == '"' || c == '\\') msg += '\\';
      if (static_cast<unsigned char>(c) >= 0x20) msg += c;
    }
    last = "{\"error\": \"" + msg + "\"}";
  }
  return last.c_str();
}

}  // extern "C"
