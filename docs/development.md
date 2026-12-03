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

The native core (`native/`, C++20) builds with CMake 3.25 or later and Ninja (decision 19):

```
cd native
cmake --preset sanitize && cmake --build --preset sanitize && ctest --preset sanitize
cmake --preset release  && cmake --build --preset release  && ctest --preset release
cmake --preset wasm     && cmake --build --preset wasm     # needs the Emscripten SDK, with EMSDK set
```

The app reads plan sheets with that WASM build, in a worker. `node tools/wasm.mjs` (or `npm run wasm` in
`app/`) builds it and copies it into `app/public/native/`, which git ignores; without it the app runs but
says the reader is not built. Installing a release builds it too. To get the Emscripten SDK once per
computer:

```
git clone https://github.com/emscripten-core/emsdk.git ~/emsdk   # anywhere outside the repo
cd ~/emsdk && ./emsdk install latest && ./emsdk activate latest
source ./emsdk_env.sh                                            # Windows: emsdk_env.bat
```

`emsdk_env` sets `EMSDK` for that terminal; add it to your shell's startup to keep it. The module has been
built and checked with Emscripten 3.1.6 (its output matches the native reader on the synthetic sheets); a
newer SDK's compiler may warn where 3.1.6 did not, and warnings are errors here, so a failure there is a fix
to make in the code, not in the SDK.

On macOS, `brew install cmake ninja` (Xcode's clang is the compiler). On Windows, run from a Visual Studio
developer prompt so Ninja finds MSVC; the `sanitize` preset is for clang and gcc, so use `debug` there.
The push guard runs these when CMake and Ninja are on the path and says so when they are not; CI always
runs them, with gcc and clang.

Third-party models are described by manifests in `app/src/models/manifests/` and loaded by role, in the
app and in research code alike (decision 20). A new candidate is a new manifest; a new model family also
needs an adapter.

## Checks

The same checks run in three places:

- **pre-commit and commit-msg hooks**: the staged changes and the message, against the leak patterns and
  the denylist.
- **pre-push hook**: every commit being pushed, again, then the leak guard over the whole checkout, Ruff,
  the tests, the app's typecheck and tests, and the native build and tests.
- **CI** (`.github/workflows/ci.yml`): the leak guard, Ruff and the tests; the native core's build and tests
  with gcc and clang, with sanitizers and in release; and for the app the typecheck, unit tests and a
  production build. CI has no denylist; that check only runs on the owner's machines.

To run them by hand:

```
.venv/bin/python tools/leak_guard.py
.venv/bin/python -m ruff check tests tools
.venv/bin/python -m ruff format --check tests tools
.venv/bin/python -m pytest -q
```

## Training on a GPU

Models the app runs (the ink-role model, `research/blueprint/roleseg.py`) train in plain JAX, which uses a
GPU when it finds one. On Windows with an NVIDIA card, train inside WSL2: JAX has no native Windows GPU
build, and in WSL2 it uses the card through the ordinary Windows NVIDIA driver, with no Linux driver.

1. In PowerShell: `wsl --install -d Ubuntu`, then keep the Windows NVIDIA driver current.
2. In Ubuntu: `python3 -m venv ~/fort-train && . ~/fort-train/bin/activate`, then
   `pip install "jax[cuda12]" optax opencv-python-headless onnx`. Stay on CUDA 12: older cards (Pascal,
   Volta) are not supported by CUDA 13.
3. Check: `python -c "import jax; print(jax.devices())"` lists a CUDA device.
4. From a clone of the repo: `research/blueprint/train_roleseg.sh ~/fort-runs/NAME`. It generates the
   synthetic sheets, trains, prints per-role scores, exports ONNX and its SHA-256, all under the run folder.
5. Upload the ONNX file, and the `.npz` weights to fine-tune from later, to `fort_dev/models` in Drive.
   Its manifest (decisions 20 and 28) names it by path, `{ "kind": "owner-drive", "path":
   "models/NAME.onnx" }`, with its hash. Research code reads models from a local copy of that folder,
   `$FORT_OWNER_DRIVE` (default `~/.cache/fort/owner-drive`). The run folder and the weights never go in
   the repo.

## Releases

Ordinary commits leave the version alone. A release is a tag the owner creates; only a tag reaches the
running app. When work is ready, one release commit sets the version in `app/package.json` (and its
lockfile), and the owner tags that commit `v` plus the version and pushes the tag.

Until the app is hosted (decision 29), a release is installed and run on the owner's computer, from a
checkout of the tag:

```
git fetch --tags && git checkout v0.1.0
node tools/local.mjs              # dry run: checks, CI's verdict, build; installs nothing
node tools/local.mjs --apply      # installs it and puts it in use
node tools/local.mjs serve        # http://localhost:5310/, this computer only
node tools/local.mjs list         # installed releases; * marks the one in use
node tools/local.mjs use v0.0.9   # roll back to an installed release
```

Releases are installed per user, outside the repo (`$FORT_HOME`; by default under `%LOCALAPPDATA%` on
Windows, `~/Library/Application Support` on a Mac). The app's home page shows the release it is. CI runs
the tool's tests on made-up releases.
Versions are semantic before 1.0: minor for anything new to use, patch for fixes, hardening, tooling and
docs. A change to the `project.json` schema needs a migration in the same release.
