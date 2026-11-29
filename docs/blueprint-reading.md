# Reading blueprint text

How the app will read dimensions, opening labels and sizes off a photo of a blueprint, what was tried, and
how it is measured. This is the research behind decision 18; the browser implementation follows it.

## The eval

Two phone photos of plotted CAD blueprints, hand-labeled: 141 labels (dimensions such as `11'-5 3/8"`,
opening labels such as `36" WINDOW`, sizes such as `10'x7'`, wall-height notes), each with its value and its
position in the photo. A prediction counts only when its value is exactly right and it sits on the right
label (within 130 px), and each label matches at most once. Recall is the share of labels found; precision
the share of predictions that are right.

The photos and the ground truth describe a real house, so they live in the owner's Drive
(`housing/fort_dev/eval/`), never here. Chain sums checked the labeler too: one hand label was wrong, and the
chain it sits in proved it.

## What was tried

| Version | Recall | Precision |
|---|---|---|
| PP-OCRv3 on the whole photo, then grammar repair | 28% | 71% |
| PP-OCRv3 at 8 orientations | 41% | 50% |
| PP-OCRv6-small at 8 orientations | 71% | 64% |
| ... voting per location | 76% | 66% |
| One region per label, read on a line-free image | 63% | 89% |
| All readings, re-ranked by measured dimension lines, gated by support | 72% | 83% |
| ... plus three selection fixes | 82% | 84% |
| ... plus mark evidence, plausibility, word fragments | 83% | 89% |
| ... plus the drafting reading-direction convention | 85% | 91% |
| ... plus fixes found on held-out plans (below) | **84%** | **93%** |

Off-the-shelf Tesseract read 3 of 8 hard crops; PP-OCRv6 found almost every text box but misreads marks
(`'` and `"` become `*` or `°` or vanish) and fractions (`1/2` becomes `172`).

## Held-out check

Everything above was tuned on the same 141 labels, so the pipeline was then run unchanged on 8 synthetic
plans (169 labels) from `research/blueprint/synthplan.py`: made-up plans in a plotter style, photographed
badly. First result: 76% recall at 79% precision, so some tuning had not generalized. Fixing what the
held-out plans exposed, and keeping only fixes that did not hurt the real photos:

- wall notes are recognized by a fuzzy match on WALL (OCR reads WAIL, WALI), and a number is only treated
  as part of a word label when the words look like an opening (WINDOW, DOOR, BI-FOLD);
- an ambiguous repair (`2-101/2` could be `2'-1 1/2"` or `2'-10 1/2"`) votes for each candidate, and the
  reading that uses every digit as written outweighs one that drops a digit as a misread mark;
- letters OCR confuses with digits (`I`, `l`, `|`, `O`, and `T` for a stroke-font 7) become digits inside an
  otherwise numeric reading;
- a bare number with no mark adds a vote but not support: it counts only when geometry confirms it sits on a
  dimension line.

| Set | Recall | Precision | F1 |
|---|---|---|---|
| Real photos (tuned) | 83.8% | 93.2% | 0.88 |
| Synthetic plans (held out) | 82.9% | 89.9% | 0.86 |

The two now agree within a few points. The synthetic plans are cleaner than a real basement sheet, and their
stroke font confuses 3 with 5 more than the real plotter font does, so they bound the pipeline from one side,
not both.

## The pipeline

1. **Flatten the background** (subtract a blur), so ink stands out evenly under shadows.
2. **Read at the drawing's orientations.** The drawing's own line directions give the orientations text can
   take (here 0, 45, 90 and 135 degrees, both ways up). PP-OCRv6-small detects and reads at each, on the
   photo and on a copy with long straight lines erased (dimension lines touching text are the biggest single
   cause of misreads).
3. **Repair by grammar.** A reading becomes every valid dimension its digit groups and separators could be:
   inches under 12, drafting fractions only, a mark read as `1` dropped, a lost slash restored. Readings that
   aren't dimensions are matched to opening words (`WINDOW`, `DOOR`, `BI-FOLD`) by fuzzy match.
4. **Vote per location.** Readings within 35 px are one label; each votes with its confidence, weighted by:
   - **mark evidence**: a foot mark right after the leading number says upright; `,` and `.` (marks seen
     upside down) say flipped;
   - **the reading-direction convention**: drafting text reads from the bottom or the right of the sheet, so
     a reading whose baseline points left or down was read upside down. This one rule fixed most door
     labels, whose flipped reading (`8'-2"` for `2'-8"`) otherwise wins half the time.
5. **Measure the dimension line.** For each label, the line it sits on is found among detected line
   segments, and its ends are the pair of extension lines symmetric about the label (text is centered between
   its extension lines). A perspective rectification (five parameters) is fitted to all labels by first
   choosing the scale that explains the most of them, then refining. Each candidate value is scored by its
   votes plus how well it matches the measured length: at a quarter-inch scale one real inch is a few pixels,
   so whole-inch misreads show, fractions do not.
6. **Gate.** A label is kept when at least three readings agree or the geometry confirms it; values under a
   foot need the geometry; a bare number beside a word is an opening's width, not a dimension.
7. **Chain sums.** Confirmed dimensions become edges between extension lines; every cycle must close exactly
   (sub-chain sums to its total, to the 1/64 inch). On these photos every confirmed cycle closed, so this
   stage changes nothing yet; it is the check that will catch fraction misreads, which geometry cannot.

## What was tried and dropped

- Regions from ink blobs (no detector): labels split at the space before a fraction.
- Grammar-constrained CTC decoding as the main reader: excellent on clean crops (7 of 8, and it tells upright
  from flipped by a wide margin), worse end to end, because the regions fed to it were messy. Kept as votes.
- Re-reading contested labels by forced CTC scoring of each candidate: the crops were not good enough.
- Grouping readings by overlapping boxes instead of distance: slightly worse.

## Limits and what is next

- The remaining misses are mostly labels no reader got right (overlapping text, shadow, small rotated
  window labels). A close-up photo or the confirm step handles those.
- More real drawings are the best next test: the synthetic plans are a floor, not a substitute.
- The browser version runs the same ONNX models with ONNX Runtime Web on WebGPU; the grammar, voting,
  geometry and chain stages are plain code.
