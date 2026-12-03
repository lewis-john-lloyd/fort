# The native core: the reconstruction solver and the image geometry that feeds it.
#
# One source tree builds two ways (decision 19): natively, where it is tested and profiled, and with
# Emscripten into the WASM module the app runs in a worker. Presets in CMakePresets.json name both.

cmake_minimum_required(VERSION 3.25)
project(fort_native VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

option(FORT_WERROR "Treat compiler warnings as errors" ON)
option(FORT_SANITIZE "Build with address and undefined-behavior sanitizers (not MSVC, not WASM)" OFF)

# Warnings every target opts into by linking fort_warnings.
add_library(fort_warnings INTERFACE)
if(MSVC)
  target_compile_options(fort_warnings INTERFACE /W4 /permissive- $<$<BOOL:${FORT_WERROR}>:/WX>)
else()
  target_compile_options(fort_warnings INTERFACE
    -Wall -Wextra -Wpedantic -Wshadow -Wconversion -Wsign-conversion -Wdouble-promotion
    -Wnon-virtual-dtor -Wold-style-cast -Woverloaded-virtual
    $<$<BOOL:${FORT_WERROR}>:-Werror>)
endif()

if(FORT_SANITIZE AND NOT MSVC AND NOT EMSCRIPTEN)
  add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer -fno-sanitize-recover=all)
  add_link_options(-fsanitize=address,undefined)
endif()

add_library(fort_core
  src/filter.cpp
  src/image.cpp
  src/lm.cpp
  src/plan.cpp
  src/read.cpp
  src/ridges.cpp
  src/robust.cpp
  src/segments.cpp
  src/walls.cpp
)
target_include_directories(fort_core PUBLIC include)
target_link_libraries(fort_core PRIVATE fort_warnings)

# Third-party code (Eigen next) comes in through FetchContent with a URL pinned by SHA-256, never a branch
# or a tag, the same rule CI's actions and the npm lockfile follow.

if(NOT EMSCRIPTEN)
  add_executable(fort_walls tools/fort_walls.cpp)
  target_link_libraries(fort_walls PRIVATE fort_core fort_warnings)
  add_executable(fort_plan tools/fort_plan.cpp)
  target_link_libraries(fort_plan PRIVATE fort_core fort_warnings)
endif()

if(EMSCRIPTEN)
  # The module the app loads in a worker: an ES module factory plus its .wasm, both copied into the app.
  add_executable(fort_wasm wasm/fort_wasm.cpp)
  target_link_libraries(fort_wasm PRIVATE fort_core fort_warnings)
  set_target_properties(fort_wasm PROPERTIES SUFFIX ".mjs")
  target_link_options(fort_wasm PRIVATE
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=2GB
    -sEXPORTED_FUNCTIONS=_fort_alloc,_fort_free,_fort_read_walls -sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8
    -sFILESYSTEM=0 -sDYNAMIC_EXECUTION=0)
endif()

include(CTest)
if(BUILD_TESTING AND NOT EMSCRIPTEN)
  add_subdirectory(tests)
endif()
