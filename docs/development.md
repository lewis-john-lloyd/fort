# Development

## Setup

```
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
git config core.hooksPath .githooks
```

Then build the private denylist (CLAUDE.md, "Before every push"). Without it, commits stop.

For the app (Node 22 or later):

```
cd app
npm ci --ignore-scripts
npm run dev        # http://localhost:5173, with the same isolation headers as production
npm run check      # typecheck and unit tests
npm run build      # production build in app/dist
```

Dependencies are pinned exactly, installed only from the lockfile, and allowlisted in
`tests/test_repo_rules.py`; install scripts never run. Adding a package means adding it to that list.

The solver's C++ is tested natively and compiled to WASM with Emscripten, in CI and on a developer's
machine; it arrives with the solver.

## Checks

The same checks run in three places:

- **pre-commit and commit-msg hooks**: the staged changes and the message, against the leak patterns and
  the denylist.
- **pre-push hook**: every commit being pushed, again, then the leak guard over the whole checkout, Ruff,
  the tests, and the app's typecheck and tests.
- **CI** (`.github/workflows/ci.yml`): the leak guard, Ruff and the tests, and for the app the typecheck,
  unit tests and a production build. CI has no denylist; that check only runs on the owner's machines.

To run them by hand:

```
.venv/bin/python tools/leak_guard.py
.venv/bin/python -m ruff check tests tools
.venv/bin/python -m ruff format --check tests tools
.venv/bin/python -m pytest -q
```

## Releases

Ordinary commits leave the version alone. A release is a tag the owner creates; hosting deploys only tags.
Versions are semantic before 1.0: minor for anything new to use, patch for fixes, hardening, tooling and
docs. A change to the `project.json` schema needs a migration in the same release.
