# Wall extraction

How walls, junctions and openings are read from a blueprint photo, and the eval behind it. The code is
`native/src/` (C++, decision 9) with the command-line tool `native/tools/fort_walls.cpp`; the synthetic plans
and the scorer are in `research/blueprint/`.

## Results

Scored by `research/blueprint/walleval.py` against made-up plans from `synthplan.py`, photographed badly
(perspective, curl, shadow, blur, noise, JPEG). About a third of the plans have an exterior drawn in two
layers (a foundation wall with a framed wall on it). Development plans are seeds 1 to 12; held-out plans,
seeds 101 to 108, were not looked at while tuning.

| | Development (12) | Held out (8) |
|---|---|---|
| Wall centerline recall | 98.7% | 98.3% |
| Wall centerline precision | 98.8% | 99.8% |
| Thickness within 1.5 px | 98.8% | 100% |
| Two-layer walls: layer line within 2.5 px | 94% | 95% |
| Junction recall / precision | 91% / 96% | 96% / 97% |
| Opening recall / precision | 93% / 99% | 98% / 95% |
| Opening kind right, when found | 99% | 99% |
| With fixtures against the walls: opening recall / precision | 93% / 91% | 97% / 91% |
| With fixtures: junction precision | 89% | 91% |

The fixtures rows are the same plans with tubs, toilets, vanities, counters, peninsulas, stairs and
built-ins drawn against the walls, as real sheets have them. Of the false openings they add, most are swing
openings sit on phantom walls: two fixture lines a wall's thickness apart (a toilet tank's front edge and
the room wall, a tub's edge, a stair stringer), read as a wall, with the bowl, rim or stair arrow inside it
then read as a window or door. Requiring a door's leaf line to stop at its arc removed some false swings
but also lost real doors hinged beside a corner, whose leaf runs along the next wall; it was dropped. The fix
belongs at the wall step: a short pair closed at both ends and joined to nothing is a fixture, not a wall.
Most false openings elsewhere are windows.

The ink-role model (decision 27) addresses the phantom walls. Erasing the ink it calls fixture or text before
extraction made things worse (development wall recall 98% to 86%): its pixel errors break real wall lines.
A vote does better (`research/blueprint/rolevote.py`). A wall is dropped when most of the ink on each face,
separately, is fixture: a real wall with stairs or a counter against one side keeps a wall face on the
other, and lettering written in an opening (a garage door's size) sits on the wall line, so text does not
vote. An opening is dropped with its wall, or when over 80% of the ink inside its wall band, between the
faces, is fixture.

The synthetic sheets now also vary drafting style: lettering weight, face and width, and window symbols
(plain glass lines, three lines with a projecting sill, jamb ticks past the faces). Those styles cost the
geometric steps on their own (development opening recall 91.6% to 86.9%; windows with sills or ticks are
found 71% and 73% of the time, plain ones 88%). Most of that loss, and most false windows, came from walls
drawn in two layers. The window step skipped a fixed 2.5 px either side of the line between the layers,
but a blurred layer line is wider than that, and its speckled edge, joined across small gaps, read as one
long window that hid the real ones; merging wall pieces also averaged a misplaced layer estimate into a
good one. The step now measures the layer line: the band of offsets inked along most of the wall's length
(glass is inked only at the windows) is skipped, whatever its width. A merged run must also be inked over
80% of its length, and a merged piece keeps the longer piece's layer when the two disagree. Windows with
sills are now found 86% of the time, ticks 73%, plain 94%.

With the vote, by set (before the vote to after; the vote never cost recall):

| Set | Wall precision | Opening precision | Opening recall |
|---|---|---|---|
| Development, no fixtures | unchanged | unchanged | 93.5%, unchanged |
| Development, fixtures | 97.6% to 99.5% | 90.8% to 96.9% | 93.5%, unchanged |
| Held out, fixtures | 98.5% to 99.6% | 91.2% to 94.9% | 96.9%, unchanged |
| Development, fixtures and new styles | 96.9% to 99.5% | 88.3% to 95.0% | 89.9%, unchanged |
| Held out, fixtures and new styles | 97.7% to 98.7% | 89.1% to 92.8% | 93.8%, unchanged |

The app runs the same model and vote (`app/src/models/adapters/unetRoles.ts`, `app/src/blueprint/rolevote.ts`).
Checked against the research code on 40 synthetic sheets: the ink matches to float rounding, the vote
drops exactly the same walls and openings, and the exported model in ONNX Runtime Web labels every inked
pixel as JAX does. On one WASM thread it takes about 10 s for a 1400 px sheet.

On the first real sheet it removes the phantom walls made from stair runs, a raised hearth and built-ins,
with their false openings, and keeps the garage doors, closet walls and all but one window: a window over
a kitchen counter, whose glass the model calls fixture.


A wall counts as found where its centerline is covered within max(3 px, 0.35 of its thickness) and 6
degrees; openings are part of their wall, so a wall must be bridged across its doors. A junction is found
when a node joining two or more walls is within 8 px. An opening matches within max(12 px, 0.3 of its width).
Each photo takes about 2 s on one core, almost all of it the ridge filter.

On real blueprint photos (checked by eye until their reviews are done; see `docs/sheet-review.md`) the building's walls come out, including
walls at 45 degrees and foundation walls drawn in two layers, with lettering and title blocks rejected.
Known gaps there:

- **Doors on a real sheet.** On the first real sheet checked against its labels, the windows all come out at
  the right place and width, but most interior doors are missed, and tubs, toilets, stair treads and
  built-ins are read as doors. The synthetic fixtures above reproduce the second failure, not yet the first.

- **Window or slider.** Where a window's face lines break, the gap is read from its marks, and a glass line
  slightly off center reads as a slider. The planned fix is to use the opening labels the text reader already
  finds ("WINDOW", "BI-FOLDING", "PATIO DOOR") next to each opening.
- **Clutter in service rooms.** Appliance and fixture outlines that happen to sit a wall's thickness apart
  can pass as short walls.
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
5. **Stairs and dimension rows.** Four or more evenly spaced parallel lines are a stair; a pair crossed
   straight through by two or more lines (extension lines) is a pair of dimension rows. Neither is a wall.
6. **Thicknesses.** The drawing's wall thicknesses are the peaks of the length-weighted pair separation
   histogram that several pairs support. A pair inside a wider wall-thick pair is not a wall: if its inner
   line runs only part of the way it is a window's glass line; if it runs the whole way, the wider pair is
   one wall drawn in two layers, provided each layer is itself one of the drawing's pair spacings and the
   two-layer walls agree on one thickness and make up a real share of the drawing. Single walls are kept from
   0.75 of the thinnest peak to 1.3 of the thickest (peaks beyond 2.2 times the thinnest are counters and
   fixtures); two-layer walls are judged by that structure instead.
7. **Claims.** A line is the face of at most one wall; longest pairs claim first.
8. **Directions.** The drawing's wall directions are the peaks of the piece angle histogram; a short piece
   must agree with one and takes it.
9. **Joining and openings.** Collinear pieces split where another wall meets one face are joined. A longer
   gap is bridged only with evidence for an opening: a quarter arc (radius searched near the gap, which
   gives the door's width), bifold zigzags, a slider's staggered panels, glass spanning the gap, a dashed
   garage door, or end caps on both jambs (a cased opening). A free wall end facing another wall across a
   swing or bifold door is extended to it.
10. **Windows.** Ink between a wall's faces, along more than 1.5 of its thickness and inked over 80% of that
    stretch. In a two-layer wall the line between the layers is skipped: the band of offsets inked along
    most of the wall's length, measured per wall.
11. **Junctions.** A wall end near another wall's centerline snaps to the crossing, as an L or a T that
    splits the other wall. An end with no junction, cap or opening is unsupported; a wall with no supported
    end is dropped.
12. **The building.** Grown from the largest wall component: any substantial component near one already
    kept joins it. Small components (lettering pairs up too) and those away from the building (a title
    block, a border) are dropped.

Scale is never needed: the rough pixels per inch used for door width limits comes from the thinnest wall
thickness, taken as 4.75 in.

## What was tried and dropped

- **Window lines as segments.** Two glass lines a few pixels apart blur into one band with no ridge; windows
  are read from the ink between the faces instead.
- **Claims per side of a line.** A face and a door leaf then made a wall beside the real one.
- **A crossing test** (no line may cross a wall's interior): window caps cross every wall with a window.
  Lines crossing straight through and past both faces are another matter; that is the dimension-row test.
- **Ratio limits for two-layer walls.** Whether to compare to the thinnest or the thickest single wall, some
  drawing broke it; their structure is the better test.

## Running it

```
cmake --preset release -S native && cmake --build native/build/release
python research/blueprint/synthplan.py OUT 1 2 3          # photos, gt.json, walls.json
# convert each photo to 8-bit PGM, then
native/build/release/fort_walls OUT/synth_001.pgm PRED/synth_001.json
python research/blueprint/walleval.py OUT/walls.json PRED
```
