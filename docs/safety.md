# Safety and privacy

How the public repo stays free of a real house's data, what the app is allowed to do, and where the data
lives.

## Why it matters

A house model is a physical-security document. It shows where the doors and windows are, which rooms are
which, where the panel, the network gear and the shutoffs are, and with photos, what is inside. Photos from
a phone also carry GPS coordinates in their metadata. So the data is treated like a financial ledger: it
stays in the owner's own storage, and the code never holds any of it.

## Rules for this public repo

- No real house data: no address, parcel number or coordinates, no names, no photos, plans, panel
  schedules, scans or exports, no network names, MAC addresses or serials, no Drive IDs.
- Test fixtures under `tests/fixtures/` are synthetic: the made-up house in CLAUDE.md.
- `tools/leak_guard.py` enforces the pattern rules in CI and as part of the hooks. A deliberate exception is
  marked on its line with `leak-guard: allow`, and a real value is never one.
- `tools/push_guard.py` runs on every commit and push (see [Before pushing](#before-pushing)) and also
  checks against a private list of the house's real values.

## What the app can do

These are the limits the app is built to. The Content Security Policy, the served headers and the
dependency allowlist are already held by tests (`app/test/headers.test.ts`, `tests/test_repo_rules.py`); the
rest get theirs when the code that needs them lands:

- **No server.** The app is static files. Nothing it computes or loads leaves the machine except the
  project files it saves to the owner's Drive.
- **Network reach is fixed by a Content Security Policy.** `connect-src` allows only Google's sign-in and
  Drive API origins, `script-src` only the app's own origin, with no CDNs and no inline scripts. WASM
  modules and ML models are served from the app's own origin. Trusted Types are required, with one policy that passes only the app's own
  worker scripts (decision 30), and `innerHTML` with dynamic content is not used. A test holds the policy, so widening it is a visible change in review.
- **No analytics, telemetry or crash reporting**, first or third party.
- **The smallest Drive scope.** `drive.file` only: the app sees the files it created or that the owner
  opened with it, never the rest of the Drive. The OAuth client ID is public by design; there is no client
  secret.
- **Tokens live in memory.** The Drive access token is never written to localStorage, IndexedDB or a
  project file. It lasts about an hour and the app asks for a new one.
- **Dependencies are pinned and few.** Every npm package is pinned by the lockfile and installed with
  `npm ci`; adding one is a reviewed change to an allowlist a test holds.
- **Exports strip metadata.** Any image or file the app writes for sharing drops EXIF and XMP.

## Repo controls

- Only the owner creates release tags, and only a tag is installed (`tools/local.mjs`, decision 29; a host
  later), so nothing reaches the running app without the owner reviewing the diff (`/compare/<old tag>...<new tag>`). A tag ruleset on GitHub
  (Settings, Rules, Rulesets: target tags matching `v*`, restrict creations, updates and deletions, with
  only the repository admin role allowed to bypass) makes that a control rather than a convention. Rulesets
  are available on public repos on GitHub's free plan, which is one reason this repo is public.
- CI's token can only read the repo, and every action it uses is pinned to a commit, not a tag that could
  be moved (`tests/test_repo_rules.py` holds both). To update an action, look up the commit its new tag
  points to (`git ls-remote --tags https://github.com/actions/<name>`).

## Where the data lives

Nothing about a house is in this repo or in the hosted app. A project lives in one of two places, with the
same folder layout ([architecture.md](architecture.md)):

- **The owner's Google Drive**, in a project folder the app created under `housing/fort/`. The app can only
  create it after the owner picks `housing/` once in the app's Google file picker, since `drive.file` lets
  the app see only what it made or was handed. Who can see it is decided by Drive
  sharing, not by this code. Share a project folder only with people who should see the house's layout,
  and look at its sharing now and then.
- **A local folder** the owner picked, through Chrome's File System Access API. It is as private as the
  machine it is on.

The app also keeps a working copy and a cache of derived files (meshes, photorealistic layers) in Chrome's
private storage for the app's origin (OPFS). Clearing the site's data in Chrome removes it; the project
folder is the copy that counts.

Developer files live apart from projects, in `housing/fort_dev/`: the denylist words file and `eval/`, the
hand-labeled ground truth that measures blueprint reading on real drawings. Both describe a real house, so
neither ever enters the repo; the eval code is generic and reads them from a local copy.

To remove a photo or a fact for good, delete it from the project folder, from Drive's trash, and from any
copies or exports made of the project.

## Before pushing

This repo is public, so hooks check for house data before it can leave the machine. Turn them on once per
clone with `git config core.hooksPath .githooks`. The pre-commit and commit-msg hooks run the text checks on
the staged changes and the message (`push_guard.py --staged`, `--message`), so a value is caught before it
is in a commit; the pre-push hook runs everything again as the backstop, then the leak guard over the whole
checkout, Ruff and the tests.

Binary files (photos, scans, PDFs, meshes, point clouds, archives) are refused outright unless
`tests/fixtures/BINARIES` lists them by hash as made-up fixtures (`tests/fixtures/`) or the app's own
images (`assets/`). A listed image is refused if it carries EXIF or XMP, and a listed PDF's text is checked
like any other file.

The private denylist (`~/.config/fort/denylist.txt`) holds the words that identify a real house (names, the
street, town and parcel, contractors, network names, serials) and any uneven amounts from quotes or
invoices. `tools/denylist.py` builds it from a words file kept in the owner's Drive. A word matches whole,
with "_" counted as a break (so a file named for it is caught), after invisible characters are dropped and
wide letters folded; file names are checked like lines. A name inside a GitHub address is not checked,
since it is public. Without a denylist the commit or push stops (`FORT_NO_DENYLIST=1` skips that check;
`FORT_PUSH_QUICK=1` skips the tests).

Dimensions are not on the denylist: a real wall length and a made-up one look the same. They are kept out by
the rule, not the check: never copy a measurement from a real project.
