# Blueprint reading research

Tools behind [docs/blueprint-reading.md](../../docs/blueprint-reading.md).

- `synthplan.py` draws made-up floor plans in a plotter style (Hershey stroke fonts, extension lines,
  arrowheads, chains that sum exactly, windows, doors, garage doors, wall notes, clutter), then photographs
  them badly (perspective, curl, shadow, uneven light, blur, noise, JPEG), and writes location-aware ground
  truth. Every plan is invented, so its output may be shared; it is still not committed, since images are
  binaries. `python synthplan.py OUT_DIR [seed ...]`.
- `evalharness.py` scores predictions against ground truth: a prediction counts when its value is exactly
  right and it sits on the right label.

The ground truth for real drawings, and the reading pipeline's research code, live in the owner's Drive
(`housing/fort_dev/eval/`), because the real drawings describe a real house.

The models used are PP-OCRv6-small (detector and recognizer, ONNX), from the `onnxocr` package on PyPI,
run here with ONNX Runtime; the browser version will run the same models with ONNX Runtime Web. Load them
through `research/models.py`, by manifest id, so a candidate model is compared by swapping the id.
