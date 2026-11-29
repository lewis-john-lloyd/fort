"""Location-aware scoring of blueprint text extraction against hand-labeled ground truth.

A label is a canonical key (what it says) plus where it is. A prediction matches a label when the keys are
equal and the centers are within RADIUS pixels; each label and prediction matches at most once.
"""

import json
import re
from math import gcd, hypot

RADIUS = 130
TICKS = 64


def dim_ticks(text):
    """Strict parse of a clean dimension string into 1/64 inch ticks, or None."""
    t = text.strip()
    m = re.fullmatch(r"(\d+)'(?:-(\d+)(?: (\d+)/(\d+))?\")?", t)
    if m:
        f, i, n, d = m.groups()
        return (int(f) * 12 + int(i or 0)) * TICKS + (int(n) * TICKS // int(d) if n else 0)
    m = re.fullmatch(r"(\d+)(?: (\d+)/(\d+))?\"", t)
    if m:
        i, n, d = m.groups()
        return int(i) * TICKS + (int(n) * TICKS // int(d) if n else 0)
    return None


def fmt(ticks):
    f, r = divmod(ticks, 12 * TICKS)
    i, fr = divmod(r, TICKS)
    g = gcd(fr, TICKS) if fr else 1
    return f"{f}'-{i}" + (f" {fr // g}/{TICKS // g}" if fr else "") + '"'


def opening_kind(label):
    u = label.upper()
    if "PATIO" in u:
        return "patio door"
    if re.search(r"BI-?\s?FOLD", u):
        return "bifold"
    if "WINDOW" in u:
        return "window"
    if "DOOR" in u:
        return "door"
    return None


def key_for_label(item):
    """Canonical key for a ground-truth label."""
    text, kind = item["text"], item["kind"]
    if kind in ("dim", "note"):
        return f"dim:{dim_ticks(text.split(' WALL')[0])}"
    if kind == "size":
        w, h = text.split("x")
        return f"size:{dim_ticks(w)}x{dim_ticks(h)}"
    if kind == "opening":
        m = re.match(r'(\d+)"\s*(.*)', text)
        return f"opening:{int(m.group(1)) * TICKS}:{opening_kind(m.group(2))}"
    raise ValueError(kind)


def score(gt_items, preds):
    """preds: list of {"key", "x", "y"}. Returns (recall, precision, misses, false positives)."""
    labels = [(key_for_label(g), g) for g in gt_items]
    used = set()
    misses = []
    for key, g in labels:
        best, best_d = None, RADIUS
        for j, p in enumerate(preds):
            if j in used or p["key"] != key:
                continue
            d = hypot(p["x"] - g["x"], p["y"] - g["y"])
            if d <= best_d:
                best, best_d = j, d
        if best is None:
            misses.append(g)
        else:
            used.add(best)
    false_pos = [p for j, p in enumerate(preds) if j not in used]
    recall = 1 - len(misses) / len(labels)
    precision = (len(preds) - len(false_pos)) / len(preds) if preds else 1.0
    return recall, precision, misses, false_pos


def load_gt(path):
    return json.load(open(path))


def report(name, results):
    """results: {image: (recall, precision, misses, fps)}"""
    total_r = sum(r for r, *_ in results.values()) / len(results)
    total_p = sum(p for _, p, *_ in results.values()) / len(results)
    print(f"== {name}: recall {total_r:.1%}, precision {total_p:.1%}")
    for img, (r, p, misses, fps) in results.items():
        print(f"  {img}: recall {r:.1%} ({len(misses)} missed), precision {p:.1%} ({len(fps)} false)")
    return total_r, total_p
