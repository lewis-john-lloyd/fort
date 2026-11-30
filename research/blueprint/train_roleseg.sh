#!/usr/bin/env bash
# Train the ink-role model end to end: synthetic sheets, tiles, training, scores, ONNX, hash.
#
#   research/blueprint/train_roleseg.sh [RUN_DIR] [STEPS]
#
# Runs wherever JAX finds a device: CPU anywhere, an NVIDIA GPU on Linux or in WSL2 (see
# docs/development.md, "Training on a GPU"). Everything it writes stays in RUN_DIR, outside the repo;
# the ONNX model goes to Drive (fort_dev/models) and its hash into a model manifest.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
run="${1:-$HOME/fort-runs/roleseg-$(date +%Y%m%d-%H%M)}"
steps="${2:-6000}"
mkdir -p "$run"
case "$run" in "$(git -C "$here" rev-parse --show-toplevel)"*) echo "RUN_DIR must be outside the repo" >&2; exit 1 ;; esac

python -c "import jax; print('jax', jax.__version__, 'devices', jax.devices())" | tee "$run/devices.txt"

python "$here/synthplan.py" "$run/train" $(seq 1001 1060) --roles > "$run/gen_train.log"
python "$here/synthplan.py" "$run/val" $(seq 2001 2010) --roles > "$run/gen_val.log"
python "$here/roleseg.py" tiles "$run/train.npz" "$run/train"
python "$here/roleseg.py" tiles "$run/val.npz" "$run/val"

STEPS="$steps" python "$here/roleseg.py" train "$run/train.npz" "$run/val.npz" "$run/roleseg.npz" | tee "$run/train.log"
python "$here/roleseg.py" export "$run/roleseg.npz" "$run/roleseg.onnx"
sha256sum "$run/roleseg.onnx" | tee "$run/roleseg.onnx.sha256"
echo "done: $run"
