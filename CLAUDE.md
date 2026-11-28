# Working in this repo

This repo is public. A real house never goes in it: no address, street, town, parcel number or
coordinates, no names of the people who live there or the contractors who worked on it, no photos, floor
plans, panel schedules, scans or exports, no Wi-Fi names, MAC addresses or device serials, no Drive file or
folder IDs, and no figures from a quote or invoice. Fixtures and examples are made up.

The app is built for one owner's houses, but nothing in the code is about a particular house. A fact about
the owner's house belongs in that project's folder in Drive, never in a default, a comment, a test or a
commit message.

## Made-up vocabulary

Examples, tests, docstrings and commit messages use only these, even when the example is about a real
situation. Never copy a name, a dimension, a circuit label or an amount from a real project, a photo, a PDF,
a log or the conversation.

- The house: `Example House`, `1 Sample Way`, `Exampleton`. Its site frame sits at null island, with
  coordinates of two decimals or fewer (`lat: 0.01`): three or more decimals reads as a real place.
- People: `alex`, `sam` (and `partner`).
- Contractors and suppliers: `Acme Electric`, `Blue Pipe Plumbing`, `Widget Builders`.
- Panels: the generic templates in the code (a 40-space 200 A panel, say). Circuit labels are generic
  (`kitchen counter east`, `bedroom 2`), never copied from a real panel.
- Networks: `example-wifi`, MAC addresses only from the documentation range `00:00:5e:00:53:xx`, and only
  with `leak-guard: allow` on the line.
- Amounts: under 100, or round.

## Before every push

1. The hooks must be on: `git config core.hooksPath .githooks` (pre-commit and commit-msg check each
   commit, pre-push checks the push). Never commit or push with `--no-verify`.
2. The denylist must exist at `~/.config/fort/denylist.txt`. In a fresh session, build it before the first
   commit: download `fort-denylist-words.txt` from the owner's house projects folder in Drive, then
   `python tools/denylist.py --words fort-denylist-words.txt > ~/.config/fort/denylist.txt`. The words file
   and the denylist stay outside the repo.
3. When a guard reports a real value, change it to a made-up one and amend the commit. A real value is
   never marked `leak-guard: allow`. When a word that belongs on the list isn't there, add it to the Drive
   words file.
4. Real values seen while debugging (from a project file, a photo, a PDF, a log) stay out of comments,
   docstrings, tests and commit messages.
5. A binary file goes in only as a made-up fixture or one of the app's own images, listed by hash in
   `tests/fixtures/BINARIES`, and an image must carry no EXIF or XMP. Never a photo, scan or plan of a real
   house, even cropped.

## Decisions

Design choices are recorded in `docs/decisions.md` as Decided, Why and Cost. A new decision goes at the end;
one that is reversed stays, marked as replaced, with a pointer to the one that replaced it.

## Style

No em dashes in code, docs or messages (a test checks).
