# Wall extraction

How walls, junctions and openings are read from a blueprint photo, and the eval behind it. The code is
`native/src/` (C++, decision 9) with the command-line tool `native/tools/fort_walls.cpp`; the synthetic plans
and the scorer are in `research/blueprint/`.

## Results

Scored by `research/blueprint/walleval.py` against made-up plans from `synthplan.py`, photographed badly
(perspective, curl, shadow, blur, noise, JPEG). Development plans are seeds 1 to 12; held-out plans, seeds
101 to 108, were not looked at while tuning.

| | Development (12) | Held out (8) |
|---|---|---|
| Wall centerline recall | 99.0% | 99.8% |
| Wall centerline precision | 99.9% | 99.5% |
| Thickness within 1.5 px | 100% | 100% |
| Junction recall / precision | 93.1% / 98.8% | 97.3% / 95.7% |
| Opening recall / precision | 94.7% / 97.6% | 97.9% / 88.7% |
| Opening kind right, when found | 99.4% | 98.9% |

A wall counts as found where its centerline is covered within max(3 px, 0.35 of its thickness) and 6
degrees; openings are part of their wall, so a wall must be bridged across its doors. A junction is found
when a node joining two or more walls is within 8 px. An opening matches within max(12 px, 0.3 of its width).
Each photo takes about 2 s on one core, almost all of it the ridge filter.

On real blueprint photos (no ground truth yet; checked by eye) the building's walls come out, including
walls at 45 degrees, with lettering and title blocks rejected. Known gaps there:

- **Composite walls.** A wall drawn with three lines (a foundation wall with a furred stud wall inside it,
  say) doesn't fit the two-face model, and is mostly missed.
- **Window or slider.** Where a window's face lines break, the gap is read from its marks, and a glass line
  slightly off center reads as a slider. The planned fix is to use the opening labels the text reader already
  finds ("WINDOW", "BI-FOLDING", "PATIO DOOR") next to each opening.
- **Short walls.** A wall that is almost all door, between two junctions, is sometimes missed, and with it
  its junctions.

## How it works

1. **Ink.** Gray divided by a coarse estimate of the paper (block maximum, smoothed), so shadows and light
   gradients drop out.
2. **Ridges.** Thin drawn lines are ridges of the ink: the Hessian's strongly negative eigenvalue across the
   line, at scale 1.5 px, kept at its maximum across the line and located to a fraction of a pixel.
3. **Segments.** Ridge points are grown into line-support regions the way LSD grows them (neighbors whose
   direction agrees), fit by weighted PCA, split where not straight, and merged when collinear across small
   breaks (text, junctions, noise).
4. **Pairs.** Two parallel segments a wall's thickness apart, overlapping, are a wall's two faces. Short
   segments get an angle tolerance in proportion to their few pixels.
5. **Thicknesses.** The drawing's wall thicknesses are the peaks of the length-weighted pair separation
   histogram that several pairs support, within a factor of two of the strongest. A pair inside a wider
   wall-thick pair (a window's glass line and a face) is not a wall. Pairs are kept from 0.75 of the thinnest
   peak to 1.3 of the thickest, so stair treads, counters and dimension rows drop out without a known scale.
6. **Claims.** A line is the face of at most one wall; longest pairs claim first.
7. **Directions.** The drawing's wall directions are the peaks of the piece angle histogram; a short piece
   must agree with one and takes it.
8. **Joining and openings.** Collinear pieces split where another wall meets one face are joined. A longer
   gap is bridged only with evidence for an opening: a quarter arc (radius searched near the gap, which
   gives the door's width), bifold zigzags, a slider's staggered panels, glass spanning the gap, a dashed
   garage door, or end caps on both jambs (a cased opening). A free wall end facing another wall across a
   swing or bifold door is extended to it.
9. **Windows.** Ink between a wall's faces, along more than 1.5 of its thickness.
10. **Junctions.** A wall end near another wall's centerline snaps to the crossing, as an L or a T that
    splits the other wall. An end with no junction, cap or opening is unsupported; a wall with no supported
    end is dropped.
11. **The building.** Small wall components (lettering pairs up too) and components away from the largest
    one (a title block, a border) are dropped.

Scale is never needed: the rough pixels per inch used for door width limits comes from the thinnest wall
thickness, taken as 4.75 in.

## What was tried and dropped

- **Window lines as segments.** Two glass lines a few pixels apart blur into one band with no ridge; windows
  are read from the ink between the faces instead.
- **Claims per side of a line.** A face and a door leaf then made a wall beside the real one.
- **A crossing test** (no line may cross a wall's interior): window caps cross every wall with a window.

## Running it

```
cmake --preset release -S native && cmake --build native/build/release
python research/blueprint/synthplan.py OUT 1 2 3          # photos, gt.json, walls.json
# convert each photo to 8-bit PGM, then
native/build/release/fort_walls OUT/synth_001.pgm PRED/synth_001.json
python research/blueprint/walleval.py OUT/walls.json PRED
```
