"""Drop extracted walls and openings whose ink the role model mostly calls fixture or text.

Usage: python rolevote.py MODEL.npz SHEET_DIR PRED_DIR OUT_DIR [WALL_THRESH] [OPENING_THRESH]

A wall goes when most of the ink on each of its two faces is fixture (lettering written in an opening,
like a garage door's size, sits on the wall line and must not count); an opening goes with its wall, or
when most of the ink in its wall band is fixture. A vote over a whole line tolerates the pixel errors that
make erasing ink (roleseg.py clean) break real walls.
Writes filtered predictions (same JSON shape) for walleval.py, and beside each NAME.vote.json listing what
was dropped and why, in the shape the app's review screen reads (app/src/blueprint/rolevote.ts).
"""
import json
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import roleseg  # noqa: E402

model, sheets, preds, out = sys.argv[1:5]
thresh = float(sys.argv[5]) if len(sys.argv) > 5 else 0.5
op_thresh = float(sys.argv[6]) if len(sys.argv) > 6 else 0.8  # openings: only when the glass is clearly fixture
os.makedirs(out, exist_ok=True)
params = roleseg.load(model)
S = roleseg.SCALE


def votes(roles, ink, pts):
    """Role counts over inked samples (half-res lookup)."""
    c = np.zeros(5)
    for x, y in pts:
        u, v = int(round(x * S)), int(round(y * S))
        best = None
        for dv in (-1, 0, 1):
            for du in (-1, 0, 1):
                uu, vv = u + du, v + dv
                if 0 <= vv < ink.shape[0] and 0 <= uu < ink.shape[1] and ink[vv, uu] > 0.2:
                    if best is None or ink[vv, uu] > best[0]:
                        best = (ink[vv, uu], roles[vv, uu])
        if best:
            c[best[1]] += 1
    return c


dropped_w = dropped_o = 0
for f in sorted(os.listdir(preds)):
    if not f.endswith(".json") or f.endswith(".vote.json"):
        continue
    p = json.load(open(os.path.join(preds, f)))
    gray = cv2.imread(os.path.join(sheets, f.replace(".json", ".pgm")), cv2.IMREAD_GRAYSCALE)
    ink = roleseg.ink_image(gray)
    roles = roleseg.predict_ink(params, ink).argmax(0)
    N = np.array(p["nodes"])
    keep = []
    drops = []
    for i, w in enumerate(p["walls"]):
        a, b = N[w["a"]], N[w["b"]]
        L = np.linalg.norm(b - a)
        u = (b - a) / max(L, 1e-9)
        n = np.array([-u[1], u[0]])
        # each face votes on its own: a real wall with stairs or a counter against one side still has a
        # wall face on the other, while a fixture's outline is fixture on both lines
        drop = True
        shares = []
        for side in (-1, 1):
            c = votes(roles, ink, [a + u * s + n * side * w["t"] / 2 for s in np.arange(0, L, 2.0)])
            tot = c[1:].sum()
            shares.append(round(float(c[3] / tot), 3) if tot else 0.0)
            if not (tot >= 5 and c[3] / tot > thresh):
                drop = False
        keep.append(not drop)
        if drop:
            drops.append({"kind": "wall", "index": i, "fixtureShare": shares})
    remap = {}
    walls = []
    for i, w in enumerate(p["walls"]):
        if keep[i]:
            remap[i] = len(walls)
            walls.append(w)
        else:
            dropped_w += 1
    ops = []
    for oi, o in enumerate(p["openings"]):
        if o["wall"] not in remap:
            dropped_o += 1
            drops.append({"kind": "opening", "index": oi, "reason": "wall dropped", "wall": o["wall"]})
            continue
        c = np.array(o["center"])
        r = max(o.get("width", 20.0) / 2, 6.0)
        w = walls[remap[o["wall"]]]
        a, b = N[w["a"]], N[w["b"]]
        u = (b - a) / max(np.linalg.norm(b - a), 1e-9)
        n = np.array([-u[1], u[0]])
        # only the wall band across the opening: labels and swings outside it do not vote
        pts = [c + u * s + n * k for s in np.arange(-r, r + 1, 2.0) for k in np.linspace(-0.3 * w["t"], 0.3 * w["t"], 4)]
        v = votes(roles, ink, pts)
        tot = v[1:].sum()
        if tot >= 10 and v[3] / tot > op_thresh:
            dropped_o += 1
            drops.append({"kind": "opening", "index": oi, "reason": "fixture in band", "fixtureShare": round(float(v[3] / tot), 3)})
            continue
        ops.append({**o, "wall": remap[o["wall"]]})
    p["walls"], p["openings"] = walls, ops
    json.dump(p, open(os.path.join(out, f), "w"))
    json.dump({"dropped": drops}, open(os.path.join(out, f.replace(".json", ".vote.json")), "w"))
print("dropped walls", dropped_w, "openings", dropped_o)
