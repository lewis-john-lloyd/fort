# Plan solve

How one level's plan, in inches, is solved from the wall graph the extractor finds in a blueprint photo and
the drawing's dimensions. The code is `native/src/plan.cpp` on the small Levenberg-Marquardt solver in
`native/src/lm.cpp`, with the command-line tool `native/tools/fort_plan.cpp`; the scorer is
`research/blueprint/planeval.py`.

## Results

Scored against made-up plans' true geometry (`walls.json` from `synthplan.py`), with the extractor's wall
graph and the plans' dimensions given as an oracle for the text reader, so this scores the solve alone.
Solved nodes are matched to the true wall ends and junctions they were found at, and compared after removing
rotation and translation only: the scale has to be right too.

| | Development (12) | Held out (8) |
|---|---|---|
| Node error, RMS | 0.37 in | 0.38 in |
| Nodes within 1 in | 97.6% | 100% |
| Worst node | 2.1 in | 0.9 in |
| Scale error | 0.10% | 0.08% |
| Dimensions tied to wall features | 219 of 253 | 135 of 147 |
| With 10% of labels misread by 1 to 24 in: node RMS | 0.38 in | 0.34 in |
| Misread labels flagged (off by more than 1 in) | 26 of 27 | 17 of 18 |
| Correct labels flagged | 10 of 192 | 2 of 117 |

The plans include exterior walls drawn in two layers (see [wall-extraction.md](wall-extraction.md)); fewer
dimensions tie to features on those (on plans without them, 95% did).

With few dimensions, a misread label can pull the photographed geometry with it (an earlier held-out set
had one such plan, 3 in off). That is the intended weighting: on real blueprints drawn lines are
only accurate to a pen width, several inches at 1/4 in to the foot, so a written dimension outweighs the
drawing. Without dimensions the shape still comes out (about 1.5 to 3 in RMS with the scale fitted), but the scale is only the wall-thickness guess, about 7% off.

On real blueprint photos, with dimensions as the text reader actually read them and the extractor's walls,
the dimensions that tie to a wall feature all agree with the solved plan within 1 in. Dimensions whose
walls the extractor misses (see [wall-extraction.md](wall-extraction.md)) tie to nothing and are not used.

## The problem

Unknowns: every wall node's plan position (inches), the homography from plan to photo (8 parameters, as a
correction to an initial similarity, scaled so each is of order one), and, for an opening a dimension points
at, its position along its wall.

Factors (decisions 7, 15):

- **Photo.** Each node projects to where the photo shows it: Huber, sigma 1.5 px.
- **Directions.** Each wall lies along one of the plan's directions, multiples of 45 degrees: Cauchy, sigma
  0.3 degrees, so a wall that really is off the grid drops out. With two or more directions this leaves the
  plan defined up to a similarity, which is what removes the photo's perspective.
- **Dimensions.** The distance, along the dimension, between the features its extension lines point at is
  the labeled value: Cauchy, sigma 0.5 in. A feature is a node's center or one of its wall's faces (from the
  wall's thickness at the photo's local scale), or an opening's center.
- **Gauge.** One node is pinned; the homography's linear part has a loose prior, so without dimensions the
  scale stays near its initial estimate.

The solve runs twice. The first pass ties each dimension's ends to features in the photo, where perspective
makes extension lines only roughly perpendicular to the dimension. The second maps the dimension's points
into the solved plan and ties them again there, where they are exactly perpendicular, then solves from the
first solution.

Initial values: the scale from the median of photo length per labeled inch, the rotation from the walls'
dominant direction modulo 90 degrees.

## Running it

```
python research/blueprint/planeval.py OUT/walls.json PRED fort_plan [--corrupt 0.1] [--no-dims]
```

`fort_plan` reads and writes plain text, described at the top of `native/tools/fort_plan.cpp`.
