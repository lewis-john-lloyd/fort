"""Score the plan solve against synthetic plans' true geometry, in inches.

For each photo: take the wall extractor's graph (PRED_DIR/NAME.json), the plan's dimensions from walls.json
(their values and measured points: an oracle for the text reader, so this scores the solve alone), run
fort_plan, then match each solved node to the true wall end or junction it was found at (within 8 px in the
photo) and compare positions after a rigid alignment: rotation and translation only, so the scale must be
right too.

    python planeval.py walls.json PRED_DIR FORT_PLAN [image ...] [--no-dims] [--corrupt FRACTION]

--corrupt changes that fraction of dimension values by 1 to 24 inches (a misread label), to check that the
solve holds and flags them.
"""

import json
import os
import subprocess
import sys
import tempfile

import numpy as np


def write_input(path, pred, dims):
    nodes = pred.get("nodes", [])
    with open(path, "w") as f:
        f.write(f"nodes {len(nodes)}\n")
        for x, y in nodes:
            f.write(f"{x} {y}\n")
        f.write(f"walls {len(pred['walls'])}\n")
        for w in pred["walls"]:
            f.write(f"{w['a']} {w['b']} {w['t']}\n")
        ops = pred.get("openings", [])
        f.write(f"openings {len(ops)}\n")
        for o in ops:
            f.write(f"{o['kind']} {o['center'][0]} {o['center'][1]} {o['width']} {o['wall']}\n")
        if pred.get("px_per_inch"):
            f.write(f"scale 1\n{pred['px_per_inch']}\n")
        f.write(f"dims {len(dims)}\n")
        for d in dims:
            f.write(f"{d['value_in']} {d['a'][0]} {d['a'][1]} {d['b'][0]} {d['b'][1]}\n")


def read_output(path):
    out = {}
    with open(path) as f:
        tokens = f.read().split()
    i = 0
    while i < len(tokens):
        key = tokens[i]
        if key == "nodes":
            n = int(tokens[i + 1])
            out["nodes"] = np.array(tokens[i + 2 : i + 2 + 2 * n], float).reshape(n, 2)
            i += 2 + 2 * n
        elif key == "dims":
            n = int(tokens[i + 1])
            out["dims"] = np.array(tokens[i + 2 : i + 2 + 7 * n], float).reshape(n, 7)
            i += 2 + 7 * n
        elif key == "homography":
            out["homography"] = np.array(tokens[i + 2 : i + 11], float).reshape(3, 3)
            i += 11
        elif key == "summary":
            out["summary"] = [float(v) for v in tokens[i + 1 : i + 5]]
            i += 5
        else:
            i += 1
    return out


def rigid(a, b, scale=False):
    """Least-squares rotation (and optionally scale) and translation taking points a onto b."""
    ca, cb = a.mean(0), b.mean(0)
    u, s, vt = np.linalg.svd((a - ca).T @ (b - cb))
    d = np.sign(np.linalg.det(u @ vt))
    r = u @ np.diag([1, d]) @ vt
    k = (s * [1, d]).sum() / ((a - ca) ** 2).sum() if scale else 1.0
    return lambda p: k * (p - ca) @ r + cb, k


def score(gt, pred, solved):
    pts_px, pts_in = [], []
    for w in gt["walls"]:
        for e in ("a", "b"):
            pts_px.append(w[e])
            pts_in.append(w[e + "_in"])
    pts_px, pts_in = np.array(pts_px), np.array(pts_in)
    nodes_px = np.array(pred["nodes"], float).reshape(-1, 2)
    src, dst = [], []
    for k, p in enumerate(nodes_px):
        d = np.hypot(*(pts_px - p).T)
        j = int(np.argmin(d))
        if d[j] <= 8:
            src.append(solved["nodes"][k])
            dst.append(pts_in[j])
    src, dst = np.array(src), np.array(dst)
    if len(src) < 3:
        return None
    f, _ = rigid(src, dst)
    err = np.hypot(*(f(src) - dst).T)
    fs, k = rigid(src, dst, scale=True)
    shape = np.hypot(*(fs(src) - dst).T)
    dims = solved.get("dims", np.zeros((0, 7)))
    used = dims[dims[:, 0] > 0]
    dres = np.abs(used[:, 6] - used[:, 5]) if len(used) else np.zeros(0)
    return {
        "matched": len(src),
        "nodes": len(nodes_px),
        "rms_in": float(np.sqrt((err**2).mean())),
        "median_in": float(np.median(err)),
        "max_in": float(err.max()),
        "within_1in": float((err <= 1.0).mean()),
        "shape_rms_in": float(np.sqrt((shape**2).mean())),
        "scale_error": float(1.0 / k - 1.0),
        "dims_used": int(len(used)),
        "dims_total": int(len(dims)),
        "dims_within_half_in": float((dres <= 0.5).mean()) if len(dres) else None,
    }


def corrupt(dims, fraction, rng):
    out, bad = [], []
    for k, d in enumerate(dims):
        d = dict(d)
        if rng.random() < fraction:
            d["value_in"] = max(1.0, d["value_in"] + rng.choice([-1, 1]) * rng.integers(1, 25))
            bad.append(k)
        out.append(d)
    return out, bad


def main(argv):
    no_dims = "--no-dims" in argv
    argv = [a for a in argv if a != "--no-dims"]
    fraction = 0.0
    if "--corrupt" in argv:
        k = argv.index("--corrupt")
        fraction = float(argv[k + 1])
        argv = argv[:k] + argv[k + 2 :]
    rng = np.random.default_rng(0)
    flagged = {"bad": 0, "bad_flagged": 0, "good": 0, "good_flagged": 0}
    gt_path, pred_dir, binary, names = argv[0], argv[1], argv[2], argv[3:]
    gt_all = json.load(open(gt_path))
    names = names or sorted(gt_all)
    rows = {}
    with tempfile.TemporaryDirectory() as tmp:
        for name in names:
            pred = json.load(open(os.path.join(pred_dir, os.path.splitext(name)[0] + ".json")))
            dims = [] if no_dims else gt_all[name]["dims"]
            dims, bad = corrupt(dims, fraction, rng)
            inp, outp = os.path.join(tmp, "in.txt"), os.path.join(tmp, "out.txt")
            write_input(inp, pred, dims)
            subprocess.run([binary, inp, outp], check=True, capture_output=True)
            solved = read_output(outp)
            r = score(gt_all[name], pred, solved)
            for k, row in enumerate(solved.get("dims", [])):
                if row[0] <= 0:
                    continue
                off = abs(row[6] - row[5]) > 1.0
                key = "bad" if k in bad else "good"
                flagged[key] += 1
                flagged[key + "_flagged"] += int(off)
            rows[name] = r
            if r:
                print(
                    f"{name}: nodes {r['matched']}/{r['nodes']}  rms {r['rms_in']:.2f} in  median {r['median_in']:.2f}"
                    f"  max {r['max_in']:.2f}  <=1in {r['within_1in']:.2f}  shape {r['shape_rms_in']:.2f}"
                    f"  scale {100 * r['scale_error']:+.2f}%  dims {r['dims_used']}/{r['dims_total']}"
                    f" ok {r['dims_within_half_in'] if r['dims_within_half_in'] is not None else float('nan'):.2f}"
                )
    ok = [r for r in rows.values() if r]
    all_err = {
        "rms_in": float(np.sqrt(np.mean([r["rms_in"] ** 2 for r in ok]))),
        "median_of_medians_in": float(np.median([r["median_in"] for r in ok])),
        "worst_max_in": float(max(r["max_in"] for r in ok)),
        "within_1in": float(np.mean([r["within_1in"] for r in ok])),
        "shape_rms_in": float(np.sqrt(np.mean([r["shape_rms_in"] ** 2 for r in ok]))),
        "abs_scale_error_pct": float(100 * np.mean([abs(r["scale_error"]) for r in ok])),
        "dims_used": sum(r["dims_used"] for r in ok),
        "dims_total": sum(r["dims_total"] for r in ok),
    }
    if fraction:
        all_err["misread_dims_flagged"] = f"{flagged['bad_flagged']}/{flagged['bad']}"
        all_err["good_dims_flagged"] = f"{flagged['good_flagged']}/{flagged['good']}"
    print(json.dumps(all_err, indent=1))
    return all_err


if __name__ == "__main__":
    main(sys.argv[1:])
