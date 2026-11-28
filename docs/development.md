# Development

## Setup

```
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
git config core.hooksPath .githooks
```

Then build the private denylist (CLAUDE.md, "Before every push"). Without it, commits stop.

The app's own toolchain (npm, Emscripten) arrives with the first app code.

## Checks

The same checks run in three places:

- **pre-commit and commit-msg hooks**: the staged changes and the message, against the leak patterns and
  the denylist.
- **pre-push hook**: every commit being pushed, again, then the leak guard over the whole checkout, Ruff and
  the tests.
- **CI** (`.github/workflows/ci.yml`): the leak guard, Ruff and the tests. CI has no denylist; that check
  only runs on the owner's machines.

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
