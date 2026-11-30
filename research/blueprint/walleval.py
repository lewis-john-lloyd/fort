"""Score extracted walls, junctions and openings against synthetic ground truth (synthplan's walls.json).

Predictions are the wall extractor's JSON: `nodes` as [x, y] photo pixels, `walls` as {a, b, t} with a and b
node indices and t the thickness in pixels, and `openings` as {kind, center, width}.

- Wall recall: the share of ground-truth centerline length (sampled every 2 px) that lies on a predicted
  wall: direction within 6 degrees, offset within max(3 px, 0.35 thickness), inside the wall's extent.
  Openings are part of their wall, so a wall must be bridged across its doors to be covered.
- Wall precision: the same, the other way.
- Thickness: median absolute error over covered samples, and the share within 1.5 px.
- Junctions: ground-truth points where walls meet, found by a predicted node joining two or more walls
  within 8 px.
- Openings: matched by center within max(12 px, 0.3 width); kinds are reported for matched pairs.

    python walleval.py walls.json PRED_DIR [image ...]

where PRED_DIR holds one NAME.json per image NAME.jpg.
"""

import json
import math
import os
import sys
from collections import Counter

import numpy as np

STEP = 2.0
ANGLE = math.radians(6)


def segments(walls):
    a = np.array([w[0] for w in walls], float).reshape(-1, 2)
    b = np.array([w[1] for w in walls], float).reshape(-1, 2)
    t = np.array([w[2] for w in walls], float)
    return a, b, t


def samples(a, b, t):
    pts, dirs, thick, owner = [], [], [], []
    for i in range(len(a)):
        d = b[i] - a[i]
        L = float(np.hypot(*d))
        if L < 1e-6:
            continue
        n = max(2, int(L / STEP) + 1)
        s = np.linspace(0, 1, n)[:, None]
        pts.append(a[i] + s * d)
        dirs.append(np.repeat((d / L)[None], n, 0))
        thick.append(np.full(n, t[i]))
        owner.append(np.full(n, i))
    if not pts:
        return np.zeros((0, 2)), np.zeros((0, 2)), np.zeros(0), np.zeros(0, int)
    return np.concatenate(pts), np.concatenate(dirs), np.concatenate(thick), np.concatenate(owner)


def cover(pts, dirs, tol, a, b, t):
    """For each sample: the index of a covering segment (or -1) and that segment's thickness."""
    hit = np.full(len(pts), -1)
    if len(a) == 0 or len(pts) == 0:
        return hit, np.zeros(len(pts))
    d = b - a
    L = np.hypot(d[:, 0], d[:, 1])
    u = d / np.maximum(L, 1e-9)[:, None]
    rel = pts[:, None, :] - a[None, :, :]
    along = np.einsum("pkj,kj->pk", rel, u)
    off = np.abs(rel[:, :, 0] * u[None, :, 1] - rel[:, :, 1] * u[None, :, 0])
    cosang = np.abs(dirs @ u.T)
    ok = (
        (cosang >= math.cos(ANGLE))
        & (off <= tol[:, None])
        & (along >= -tol[:, None])
        & (along <= L[None, :] + tol[:, None])
    )
    score = np.where(ok, off, np.inf)
    best = np.argmin(score, axis=1)
    found = np.isfinite(score[np.arange(len(pts)), best])
    hit[found] = best[found]
    return hit, np.where(found, t[best], 0.0)


def score_image(gt, pred):
    ga, gb, gt_t = segments([(w["a"], w["b"], w["t_px"]) for w in gt["walls"]])
    nodes = np.array(pred.get("nodes", []), float).reshape(-1, 2)
    pw = pred.get("walls", [])
    pa = nodes[[w["a"] for w in pw]] if pw else np.zeros((0, 2))
    pb = nodes[[w["b"] for w in pw]] if pw else np.zeros((0, 2))
    pt = np.array([w["t"] for w in pw], float)

    gp, gd, gth, gown = samples(ga, gb, gt_t)
    hit, t_pred = cover(gp, gd, np.maximum(3.0, 0.35 * gth), pa, pb, pt)
    # two-layer walls: is the line between the layers where it should be (within 2.5 px)?
    layer_ok = layer_n = 0
    for k in np.nonzero([gt["walls"][int(o)].get("layer_px") is not None for o in gown])[0]:
        layer_n += 1
        if hit[k] < 0:
            continue
        g = gt["walls"][int(gown[k])]
        n_g = np.array([-gd[k][1], gd[k][0]])
        target = gp[k] + n_g * g["layer_px"]
        w = pw[int(hit[k])]
        d = pb[int(hit[k])] - pa[int(hit[k])]
        u = d / np.hypot(*d)
        n_p = np.array([-u[1], u[0]])
        foot = pa[int(hit[k])] + u * np.dot(gp[k] - pa[int(hit[k])], u)
        if w.get("layer") is not None and np.hypot(*(foot + n_p * w["layer"] - target)) <= 2.5:
            layer_ok += 1
    recall = float((hit >= 0).mean()) if len(gp) else 1.0
    terr = np.abs(t_pred[hit >= 0] - gth[hit >= 0])

    pp, pd, pth, _ = samples(pa, pb, pt)
    phit, _ = cover(pp, pd, np.maximum(3.0, 0.35 * pth), ga, gb, gt_t)
    precision = float((phit >= 0).mean()) if len(pp) else 1.0

    degree = Counter([w["a"] for w in pw] + [w["b"] for w in pw])
    jn = np.array([nodes[i] for i, k in degree.items() if k >= 2], float).reshape(-1, 2)
    gj = np.array(gt["junctions"], float).reshape(-1, 2)
    j_found = sum(1 for p in gj if len(jn) and np.min(np.hypot(*(jn - p).T)) <= 8)
    j_true = sum(1 for p in jn if len(gj) and np.min(np.hypot(*(gj - p).T)) <= 8)

    go = gt["openings"]
    po = pred.get("openings", [])
    used, matched, kinds = set(), 0, Counter()
    styles_total, styles_found = Counter(), Counter()
    for o in go:
        width = math.dist(o["a"], o["b"])
        best, bd = None, max(12.0, 0.3 * width)
        for k, q in enumerate(po):
            if k in used:
                continue
            dd = math.dist(o["center"], q["center"])
            if dd <= bd:
                best, bd = k, dd
        if o.get("style"):
            styles_total[o["style"]] += 1
        if best is not None:
            used.add(best)
            matched += 1
            kinds[(o["kind"], po[best]["kind"])] += 1
            if o.get("style"):
                styles_found[o["style"]] += 1
    # false openings, split by whether they sit on a drawn fixture (tub, counter, stair, built-in)
    fx = gt.get("fixtures", [])
    pad = 10.0
    false_fixture = Counter()
    false_other = Counter()
    for k, q in enumerate(po):
        if k in used:
            continue
        x, y = q["center"]
        near = any(b[0] - pad <= x <= b[2] + pad and b[1] - pad <= y <= b[3] + pad for b in fx)
        (false_fixture if near else false_other)[q["kind"]] += 1
    return {
        "wall_recall": recall,
        "wall_precision": precision,
        "gt_len": float(len(gp) * STEP),
        "pred_len": float(len(pp) * STEP),
        "t_mae": float(np.median(terr)) if len(terr) else None,
        "t_within_1_5": float((terr <= 1.5).mean()) if len(terr) else None,
        "junctions": (j_found, len(gj), j_true, len(jn)),
        "openings": (matched, len(go), len(po)),
        "kinds": kinds,
        "layers": (layer_ok, layer_n),
        "false_fixture": false_fixture,
        "styles_total": styles_total,
        "styles_found": styles_found,
        "false_other": false_other,
    }


def summarize(results):
    gl = sum(r["gt_len"] for r in results.values())
    pl = sum(r["pred_len"] for r in results.values())
    rec = sum(r["wall_recall"] * r["gt_len"] for r in results.values()) / max(gl, 1)
    prec = sum(r["wall_precision"] * r["pred_len"] for r in results.values()) / max(pl, 1)
    jf = sum(r["junctions"][0] for r in results.values())
    jg = sum(r["junctions"][1] for r in results.values())
    jt = sum(r["junctions"][2] for r in results.values())
    jp = sum(r["junctions"][3] for r in results.values())
    om = sum(r["openings"][0] for r in results.values())
    og = sum(r["openings"][1] for r in results.values())
    op = sum(r["openings"][2] for r in results.values())
    kinds = sum((r["kinds"] for r in results.values()), Counter())
    right = sum(v for (g, p), v in kinds.items() if g == p)
    ffx = sum((r["false_fixture"] for r in results.values()), Counter())
    stt = sum((r["styles_total"] for r in results.values()), Counter())
    stf = sum((r["styles_found"] for r in results.values()), Counter())
    fot = sum((r["false_other"] for r in results.values()), Counter())
    lo = sum(r["layers"][0] for r in results.values())
    ln = sum(r["layers"][1] for r in results.values())
    t = [r["t_within_1_5"] for r in results.values() if r["t_within_1_5"] is not None]
    return {
        "wall_recall": rec,
        "wall_precision": prec,
        "thickness_within_1_5px": float(np.mean(t)) if t else None,
        "junction_recall": jf / max(jg, 1),
        "junction_precision": jt / max(jp, 1),
        "opening_recall": om / max(og, 1),
        "opening_precision": om / max(op, 1),
        "opening_kind_accuracy": right / max(om, 1),
        "two_layer_walls_layer_found": lo / ln if ln else None,
        "kind_confusion": {f"{g}->{p}": v for (g, p), v in sorted(kinds.items()) if g != p},
        "false_openings_on_fixtures": dict(sorted(ffx.items())),
        "false_openings_elsewhere": dict(sorted(fot.items())),
        "window_recall_by_style": {k: round(stf[k] / stt[k], 3) for k in sorted(stt)},
    }


def main(gt_path, pred_dir, names):
    gt_all = json.load(open(gt_path))
    names = names or sorted(gt_all)
    results = {}
    for name in names:
        path = os.path.join(pred_dir, os.path.splitext(name)[0] + ".json")
        pred = json.load(open(path)) if os.path.exists(path) else {}
        results[name] = score_image(gt_all[name], pred)
        r = results[name]
        print(
            f"{name}: walls R {r['wall_recall']:.3f} P {r['wall_precision']:.3f}  t<=1.5 {r['t_within_1_5'] or 0:.2f}"
            f"  junctions {r['junctions'][0]}/{r['junctions'][1]} (pred {r['junctions'][2]}/{r['junctions'][3]})"
            f"  openings {r['openings'][0]}/{r['openings'][1]} (pred {r['openings'][2]})"
        )
    s = summarize(results)
    print(json.dumps(s, indent=1))
    return s


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3:])
