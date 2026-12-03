# Reviewing a plan sheet

The review screen (`#review` in the app, `app/src/review/`) is where the owner checks what was read from a
plan photo, line by line, and where real sheets get an answer key for the eval (decision 24).

## Using it

Open the sheet photo: the app reads it on the spot, with the native reader compiled to WASM (a large photo
takes a few seconds), and draws what it found over the photo. A saved reading and the role vote's list of
drops can be opened instead or as well:

| Color | Meaning |
|---|---|
| Blue | Found by the reader, not reviewed yet |
| Orange, dashed | Found by the reader, then dropped by the role vote; the panel says why, with the fixture shares |
| Green | Real, by the owner's word |
| Red, dashed | Not real, by the owner's word |
| Purple | Added by the owner: missed by the reader |

`j` steps to the next unreviewed line and frames it; `y` and `n` answer and move on; `k` goes back; `u`
undoes the last answer of this sitting. `w` adds a wall (click its two ends on the centerline) and `o` adds
an opening (click its two jambs), with the kind from the panel. Changing a selected opening's kind or
leaves records it as real with that kind. Drag pans and the wheel zooms.

**Save review** downloads the journal; **Download answer key** downloads the truth file. Answers are also
kept in the browser for that photo, so a reload loses nothing; saving to the project folder in Drive comes
with the Drive storage work.

## What is recorded

Every answer is an entry in an append-only journal (`NAME.review.jsonl`): a header naming the photo by its
SHA-256, then one line per answer with the time, the sitting it was given in, and the line or opening it is
about. Undo appends the earlier answer again, or a retraction; nothing is erased. An answer names its line
by geometry on the sheet, not by the reader's index, so it still applies when the reader runs again and
renumbers everything: a wall matches when it is parallel, on the same line and overlapping over 70% of
both lengths; an opening matches by center as the eval does. A journal opened against a different photo is
refused.

## The answer key

The key (`NAME.truth.json`) is in the eval's truth format, keyed by the photo's name, so
`research/blueprint/walleval.py` scores a reviewed real sheet the way it scores synthetic ones. Walls are the
owner's real walls; junctions are their ends that meet another real wall, as a corner or a T; openings sit on
the nearest real wall. A key is marked complete only when every line the reader found has an answer, and only
a complete key is an eval case. Keys and journals of real sheets live in the owner's `fort_dev/eval` folder
in Drive, never in the repo.

Checked by rebuilding the 12 development sheets' truth through the review model: the reader scores the same
on walls and openings against both, and within three of 262 junctions.

**View in 3D** shows what is real so far (your "real" answers, your additions, and whatever the reader
found that you have not answered yet), with each wall extruded to a story and its openings cut out. The
heights are typical, not measured: 8 ft 1 in ceilings, 6 ft 8 in doors and window heads, 3 ft sills, 7 ft
garage doors. Answer a line and open 3D again to see it change. It draws with WebGPU on a real GPU and
with WebGL 2 where the GPU is emulated in software or WebGPU stops responding.

## Not yet

- The role vote does not run in the app yet: it needs the model file, which comes from Drive once the app
  can sign in. Until then a reading in the app keeps the phantoms the vote would drop.
- Heights come from typical values; your measurements do not reach the 3D view yet.
- Moving a wall's ends or an opening's jambs is done by answering "not real" and adding the right one.
