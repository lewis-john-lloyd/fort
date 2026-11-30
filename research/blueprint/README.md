# Blueprint reading research

Tools behind [docs/blueprint-reading.md](../../docs/blueprint-reading.md).

- `synthplan.py` lays out made-up floor plans (rooms by recursive split, T and L junctions, a 45 degree
  corner, windows, swing doors, bifolds, sliders, cased openings, garage doors) and draws them in a plotter
  style (walls as two face lines, Hershey stroke fonts, extension lines, arrowheads, chains that sum
  exactly, wall notes, clutter, and fixtures against the walls: tubs, toilets, vanities, counters,
  peninsulas, stairs and built-ins, the shapes real sheets have that look most like doors), then photographs them badly (perspective, curl, shadow, uneven light, blur,
  noise, JPEG). It writes location-aware text ground truth (`gt.json`) and geometry (`walls.json`: walls,
  junctions, openings and dimensions, in photo pixels and inches). Every plan is invented, so its output may be shared; it is still not committed, since images are
  binaries. `python synthplan.py OUT_DIR [seed ...]`.
- `planeval.py` runs the plan solve (`fort_plan`) on the extracted walls with the plans' dimensions, and
  scores node positions in inches ([docs/plan-solve.md](../../docs/plan-solve.md)).
- `roleseg.py` trains a small network to label each ink pixel by role (wall, opening symbol, fixture,
  text), from the role maps `synthplan.py --roles` writes, and exports it to ONNX for the app;
  `train_roleseg.sh` runs the whole thing, on a GPU when there is one
  ([docs/development.md](../../docs/development.md)).
- `walleval.py` scores extracted walls, junctions and openings against `walls.json`
  ([docs/wall-extraction.md](../../docs/wall-extraction.md)), and splits false openings into those on a
  drawn fixture and the rest.
- `evalharness.py` scores predictions against ground truth: a prediction counts when its value is exactly
  right and it sits on the right label.

The ground truth for real drawings, and the reading pipeline's research code, live in the owner's Drive
(`housing/fort_dev/eval/`), because the real drawings describe a real house.

The models used are PP-OCRv6-small (detector and recognizer, ONNX), from the `onnxocr` package on PyPI,
run here with ONNX Runtime; the browser version will run the same models with ONNX Runtime Web. Load them
through `research/models.py`, by manifest id, so a candidate model is compared by swapping the id.
