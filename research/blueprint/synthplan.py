"""Synthetic blueprint photos with exact, location-aware ground truth.

Each plan is made up: an exterior outline (sometimes a garage, sometimes a 45 degree corner), interior walls,
rooms, windows, doors, garage doors, wall-height notes, and dimension chains whose parts sum exactly, drawn
in a plotter style (Hershey stroke fonts, arrowheads, extension lines, text centered in its gap). Then the sheet
is photographed badly: perspective, curl, shadow, uneven light, blur, noise, JPEG.

Lengths are kept in sixteenths of an inch so chains sum exactly."""

import json
import math
import random
import sys

import cv2
import numpy as np

S = 16  # sixteenths per inch
FT = 12 * S
FRACTIONS = {
    1: "1/16",
    2: "1/8",
    3: "3/16",
    4: "1/4",
    5: "5/16",
    6: "3/8",
    7: "7/16",
    8: "1/2",
    9: "9/16",
    10: "5/8",
    11: "11/16",
    12: "3/4",
    13: "13/16",
    14: "7/8",
    15: "15/16",
}


def fmt(v):
    """Sixteenths of an inch as a drafter writes them."""
    f, r = divmod(v, FT)
    i, fr = divmod(r, S)
    if i == 0 and fr == 0:
        return f"{f}'"
    s = f"{f}'-{i}"
    if fr:
        s += " " + FRACTIONS[fr]
    return s + '"'


def rand_len(rng, lo_ft, hi_ft, precision):
    """A length in sixteenths between lo and hi feet, rounded to a drafting precision."""
    step = {"foot": FT, "inch": S, "half": S // 2, "quarter": S // 4, "sixteenth": 1}[precision]
    v = rng.randint(lo_ft * FT, hi_ft * FT)
    return max(step, (v // step) * step)


class Sheet:
    def __init__(self, rng, px_per_ft):
        self.rng = rng
        self.k = px_per_ft / FT  # pixels per sixteenth
        self.w, self.h = 3960, 2640
        self.img = np.full((self.h, self.w), 255, np.uint8)
        self.labels = []
        self.font = rng.choice([cv2.FONT_HERSHEY_PLAIN, cv2.FONT_HERSHEY_SIMPLEX])
        self.cap = rng.uniform(11, 15)  # cap height in px
        self.scale = self.cap / (cv2.getTextSize("8", self.font, 1.0, 1)[0][1])
        self.aligned = rng.random() < 0.7  # vertical text rotated (aligned) vs always horizontal (unidirectional)

    def P(self, x, y, ox, oy):
        return (ox + x * self.k, oy + y * self.k)

    def line(self, p, q, t=1):
        cv2.line(
            self.img, (int(round(p[0])), int(round(p[1]))), (int(round(q[0])), int(round(q[1]))), 0, t, cv2.LINE_AA
        )

    def arrow(self, tip, d):
        d = np.asarray(d, float) / np.linalg.norm(d)
        n = np.array([-d[1], d[0]])
        tip = np.asarray(tip, float)
        base = tip - 9 * d
        pts = np.array([tip, base + 3 * n, base - 3 * n], np.int32)
        cv2.fillConvexPoly(self.img, pts, 0, cv2.LINE_AA)

    def text_size(self, s):
        (w, h), b = cv2.getTextSize(s, self.font, self.scale, 1)
        return w, h + b

    def text(self, s, center, angle_deg, kind, truth=None):
        """Draw text centered at center with its baseline at angle (degrees, image coords, y down)."""
        w, h = self.text_size(s)
        pad = 6
        canvas = np.full((h + 2 * pad, w + 2 * pad), 255, np.uint8)
        cv2.putText(canvas, s, (pad, pad + h - 3), self.font, self.scale, 0, 1, cv2.LINE_AA)
        cx, cy = canvas.shape[1] / 2, canvas.shape[0] / 2
        m = cv2.getRotationMatrix2D((cx, cy), -angle_deg, 1.0)
        m[0, 2] += center[0] - cx
        m[1, 2] += center[1] - cy
        warped = cv2.warpAffine(canvas, m, (self.w, self.h), borderValue=255)
        self.img = np.minimum(self.img, warped)
        if truth is not None:
            self.labels.append({"text": truth, "kind": kind, "x": float(center[0]), "y": float(center[1])})

    def reading_angle(self, d):
        """The baseline angle for text along direction d, by the convention: read from the bottom or right."""
        ang = math.degrees(math.atan2(d[1], d[0]))
        ang = (ang + 360) % 360
        if 90 < ang <= 270:
            ang = (ang + 180) % 360
        if abs(ang - 90) < 1:  # straight down reads from the left: flip to straight up
            ang = 270
        if not self.aligned and (45 < ang < 135 or 225 < ang < 315):
            return 0.0
        return ang

    def dimension(self, a, b, offset_dir, offset_px, value):
        """A dimension from a to b (sheet px), drawn offset_px out along offset_dir, with extension lines."""
        a, b = np.asarray(a, float), np.asarray(b, float)
        n = np.asarray(offset_dir, float) / np.linalg.norm(offset_dir)
        pa, pb = a + n * offset_px, b + n * offset_px
        # extension lines from 6 px off the object to 6 px past the dimension line
        self.line(a + n * 6, pa + n * 6)
        self.line(b + n * 6, pb + n * 6)
        d = pb - pa
        L = np.linalg.norm(d)
        u = d / L
        s = fmt(value)
        ang = self.reading_angle(u)
        tw, th = self.text_size(s)
        along = tw if abs(math.cos(math.radians(ang) - math.atan2(u[1], u[0]))) > 0.5 else th
        gap = along / 2 + 6
        mid = (pa + pb) / 2
        if L / 2 - gap > 12:
            self.line(pa, mid - u * gap)
            self.line(mid + u * gap, pb)
            self.arrow(pa, -u)
            self.arrow(pb, u)
            self.text(s, mid, ang, "dim", s)
        else:
            # too short for the text inside: arrows inside, text outside the far end
            self.line(pa, pb)
            self.arrow(pa, -u)
            self.arrow(pb, u)
            self.text(s, pb + u * (gap + 10), ang, "dim", s)


def make_plan(seed):
    rng = random.Random(seed)
    prec = rng.choice(["inch", "half", "quarter", "sixteenth"])
    W = rand_len(rng, 30, 46, prec)
    D = rand_len(rng, 22, 30, "inch")
    garage = rng.random() < 0.5
    GW = rand_len(rng, 20, 26, "inch") if garage else 0
    chamfer = rng.random() < 0.5
    C = rand_len(rng, 6, 10, "inch") if chamfer else 0
    total_ft = (W + GW) / FT
    # fill most of the sheet, like a real plan at quarter-inch scale
    px_per_ft = min(rng.uniform(30, 42), 3300 / total_ft, 1900 / (D / FT))
    sh = Sheet(rng, px_per_ft)
    ox = (sh.w - (W + GW) * sh.k) / 2
    oy = (sh.h - D * sh.k) / 2 + 60
    P = lambda x, y: sh.P(x, y, ox, oy)  # noqa: E731
    t = 2
    # outline: garage then house; the house's top-right corner may be cut at 45 degrees
    xs1 = GW + W
    pts = [(0, 0), (xs1 - C, 0), (xs1, C), (xs1, D), (0, D)] if chamfer else [(0, 0), (xs1, 0), (xs1, D), (0, D)]
    poly = np.array([P(*p) for p in pts], np.int32)
    cv2.polylines(sh.img, [poly], True, 0, t, cv2.LINE_AA)
    if garage:
        sh.line(P(GW, 0), P(GW, D), t)
        sh.text("GARAGE", P(GW / 2, D / 2 - 1.5 * FT), 0, "word")
        sh.text(
            f"{fmt((GW // FT) * FT)}x{fmt((D // FT) * FT)}",
            P(GW / 2, D / 2),
            0,
            "size",
            f"{fmt((GW // FT) * FT)}x{fmt((D // FT) * FT)}",
        )
        n_doors = rng.choice([1, 2])
        for k in range(n_doors):
            cx = GW * (k + 1) / (n_doors + 1)
            sh.text("9'x8' SOLID DOOR", P(cx, D + 1.2 * FT), 0, "size", "9'x8'")
    # interior walls splitting the house into bays
    n_bays = rng.choice([2, 3, 4])
    cuts = sorted(rng.sample(range(1, 100), n_bays - 1))
    bay_x = [GW] + [GW + (W - C) * c // 100 // S * S for c in cuts] + [xs1 - C if chamfer else xs1]
    for x in bay_x[1:-1]:
        sh.line(P(x, 0), P(x, D * 0.65), 1)
    names = ["BEDROOM", "KITCHEN", "LIVING", "DINING", "OFFICE", "DEN", "BATH", "FAMILY"]
    rng.shuffle(names)
    for k in range(n_bays):
        a, b = bay_x[k], bay_x[k + 1]
        cx = (a + b) / 2
        if b - a > 9 * FT:
            sh.text(names[k], P(cx, D * 0.3), 0, "word")
            rw, rd = ((b - a) // S) * S, int(D * 0.65) // S * S
            sz = f"{fmt(rw)}x{fmt(rd)}"
            sh.text(sz, P(cx, D * 0.3 + 1.4 * FT), 0, "size", sz)
    # clutter: fixtures, counters, stairs and words near where labels go
    for k in range(n_bays):
        a, b = bay_x[k], bay_x[k + 1]
        for _ in range(rng.randint(1, 4)):
            cx = rng.uniform(a + FT, b - FT)
            cy = rng.uniform(1.5 * FT, D - 1.5 * FT)
            c = P(cx, cy)
            kind = rng.random()
            if kind < 0.3:
                cv2.circle(sh.img, (int(c[0]), int(c[1])), rng.randint(8, 22), 0, 1, cv2.LINE_AA)
            elif kind < 0.55:
                w2, h2 = rng.randint(20, 90), rng.randint(15, 50)
                cv2.rectangle(sh.img, (int(c[0]), int(c[1])), (int(c[0]) + w2, int(c[1]) + h2), 0, 1, cv2.LINE_AA)
            elif kind < 0.75:
                for s_i in range(rng.randint(6, 12)):
                    yy = int(c[1]) + s_i * 9
                    cv2.line(sh.img, (int(c[0]), yy), (int(c[0]) + 80, yy), 0, 1, cv2.LINE_AA)
                sh.text(rng.choice(["UP", "DOWN", "DN"]), (c[0] + 40, c[1] + 50), 0, "word")
            else:
                sh.text(
                    rng.choice(["CLOSET", "PANTRY", "DESK", "REFRIG", "DW", "FURN", "WH", "HEARTH", "SINK"]),
                    c,
                    rng.choice([0, 0, 270]),
                    "word",
                )
    # windows on the top wall, one per bay at most
    win_centers = []
    for k in range(n_bays):
        a, b = bay_x[k], bay_x[k + 1]
        width_in = rng.choice([30, 36, 40, 42, 48, 60, 72])
        wl = width_in * S
        if b - a > wl + 4 * FT and rng.random() < 0.8:
            c = rng.randint(a + wl // 2 + FT, b - wl // 2 - FT) // (S // 2) * (S // 2)
            win_centers.append(c)
            p1, p2 = P(c - wl / 2, 0), P(c + wl / 2, 0)
            cv2.rectangle(sh.img, (int(p1[0]), int(p1[1]) - 3), (int(p2[0]), int(p2[1]) + 3), 255, -1)
            sh.line((p1[0], p1[1] - 3), (p2[0], p2[1] - 3))
            sh.line((p1[0], p1[1] + 3), (p2[0], p2[1] + 3))
            lbl = f'{width_in}" WINDOW'
            sh.text(lbl, P(c, 0.9 * FT), 0, "opening", lbl)
    # doors in the interior walls, labelled with their width beside the swing
    for x in bay_x[1:-1]:
        if rng.random() < 0.8:
            dw = rng.choice([24, 28, 30, 32, 36]) * S
            y0 = int(D * 0.65) - dw - FT
            p1, p2 = P(x, y0), P(x, y0 + dw)
            cv2.line(sh.img, (int(p1[0]), int(p1[1])), (int(p2[0]), int(p2[1])), 255, 3)
            r = int(dw * sh.k)
            cv2.ellipse(sh.img, (int(p2[0]), int(p2[1])), (r, r), 0, 180, 270, 0, 1, cv2.LINE_AA)
            s = fmt(dw)
            ang = 270.0 if sh.aligned else 0.0
            sh.text(s, (p1[0] + 16, (p1[1] + p2[1]) / 2), ang, "dim", s)
    # a wall-height note
    if rng.random() < 0.6 and len(bay_x) > 2:
        x = bay_x[1]
        tip = P(x, D * 0.5)
        lab = (tip[0] + 90, tip[1] + 50)
        sh.line((lab[0] - 40, lab[1]), tip)
        sh.text("8' WALL", lab, 0, "note", "8' WALL")
    # top chains: fine (bays split at window centers), bays, house, overall
    rows = []
    fine = sorted(set(bay_x + win_centers))
    rows.append(fine)
    rows.append(bay_x)
    if garage:
        rows.append([0, GW, bay_x[-1]])
        rows.append([0, bay_x[-1]])
    else:
        rows.append([bay_x[0], bay_x[-1]])
    seen = set()
    off = 70
    for row in rows:
        key = tuple(row)
        if key in seen:
            continue
        seen.add(key)
        for a, b in zip(row, row[1:]):
            if b - a < 2 * FT:
                continue
            sh.dimension(P(a, 0), P(b, 0), (0, -1), off, b - a)
        off += 60
    # left side: overall depth, and split if the garage wall is shorter (here: one split near the middle)
    split = (D // 2) // S * S
    sh.dimension(P(0, 0), P(0, split), (-1, 0), 70, split)
    sh.dimension(P(0, split), P(0, D), (-1, 0), 70, D - split)
    sh.dimension(P(0, 0), P(0, D), (-1, 0), 130, D)
    # bottom: house width again, split where an exterior door is
    door_w = rng.choice([30, 32, 36]) * S
    dx = rng.randint(bay_x[0] + 3 * FT, bay_x[-1] - 3 * FT - door_w) // S * S
    pa, pb = P(dx, D), P(dx + door_w, D)
    cv2.line(sh.img, (int(pa[0]), int(pa[1])), (int(pb[0]), int(pb[1])), 255, 4)
    sh.text(fmt(door_w), ((pa[0] + pb[0]) / 2, pa[1] - 18), 0, "dim", fmt(door_w))
    sh.dimension(P(bay_x[0], D), P(dx, D), (0, 1), 80, dx - bay_x[0])
    sh.dimension(P(dx, D), P(xs1, D), (0, 1), 80, xs1 - dx)
    # the 45 degree corner: its length along the cut, and a window in it
    if chamfer:
        a, b = np.array(P(xs1 - C, 0)), np.array(P(xs1, C))
        u = (b - a) / np.linalg.norm(b - a)
        n = np.array([u[1], -u[0]])
        diag = int(round(C * math.sqrt(2))) // S * S
        sh.dimension(a, b, n, 70, diag)
        lbl = f'{rng.choice([30, 36])}" WINDOW'
        sh.text(lbl, (a + b) / 2 - n * 22, sh.reading_angle(u), "opening", lbl)
    return sh, {"seed": seed, "px_per_ft": px_per_ft, "aligned": sh.aligned, "precision": prec, "total_ft": total_ft}


def photograph(sh, rng):
    """Put the sheet in a bad photo; return the image and the ground truth mapped into it."""
    H, Wd = 3072, 4080
    paper = np.array([215, 225, 232], np.float32)  # warm paper, BGR
    ink = np.array([150, 95, 60], np.float32) * rng.uniform(0.8, 1.15)  # faded blue ink, BGR
    a = (255 - sh.img.astype(np.float32)) / 255.0
    sheet = paper[None, None, :] * (1 - a[..., None]) + ink[None, None, :] * a[..., None]
    # perspective: sheet corners perturbed in the photo
    src = np.float32([[0, 0], [sh.w, 0], [sh.w, sh.h], [0, sh.h]])
    margin_x, margin_y = (Wd - sh.w) / 2, (H - sh.h) / 2
    j = lambda s: rng.uniform(-s, s)  # noqa: E731
    k = rng.uniform(40, 140)
    dst = np.float32(
        [
            [margin_x + j(k), margin_y + j(k)],
            [Wd - margin_x + j(k), margin_y + j(k)],
            [Wd - margin_x + j(k), H - margin_y + j(k)],
            [margin_x + j(k), H - margin_y + j(k)],
        ]
    )
    M = cv2.getPerspectiveTransform(src, dst)
    table = np.full((H, Wd, 3), (70, 100, 140), np.float32)
    photo = cv2.warpPerspective(sheet, M, (Wd, H), dst=table, borderMode=cv2.BORDER_TRANSPARENT)
    # curl: a smooth vertical displacement, larger near one edge (a few pixels)
    amp = rng.uniform(2, 9)
    yy, xx = np.mgrid[0:H, 0:Wd].astype(np.float32)
    mapy = yy + amp * np.sin(np.pi * xx / Wd) * (xx / Wd) ** 2
    photo = cv2.remap(photo, xx, mapy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    # light: a gradient and maybe a soft shadow
    gx = np.linspace(rng.uniform(0.85, 1.0), rng.uniform(0.85, 1.05), Wd, dtype=np.float32)
    light = np.tile(gx, (H, 1))
    if rng.random() < 0.7:
        mask = np.zeros((H, Wd), np.float32)
        cx, cy = rng.randint(0, Wd), rng.randint(H // 2, H)
        cv2.ellipse(
            mask, (cx, cy), (rng.randint(500, 1400), rng.randint(400, 1100)), rng.uniform(0, 180), 0, 360, 1.0, -1
        )
        mask = cv2.GaussianBlur(mask, (0, 0), 120)
        light *= 1 - rng.uniform(0.25, 0.55) * mask
    photo *= light[..., None]
    photo = cv2.GaussianBlur(photo, (0, 0), rng.uniform(0.5, 1.4))
    photo += np.random.default_rng(rng.randint(0, 2**31)).normal(0, rng.uniform(2, 5), photo.shape).astype(np.float32)
    photo = np.clip(photo, 0, 255).astype(np.uint8)
    ok, buf = cv2.imencode(".jpg", photo, [cv2.IMWRITE_JPEG_QUALITY, rng.randint(70, 92)])
    photo = cv2.imdecode(buf, cv2.IMREAD_COLOR)
    labels = []
    for lab in sh.labels:
        p = cv2.perspectiveTransform(np.float32([[[lab["x"], lab["y"]]]]), M)[0, 0]
        labels.append({**lab, "x": float(p[0]), "y": float(p[1])})
    return photo, labels


if __name__ == "__main__":
    out = sys.argv[1]
    seeds = [int(s) for s in sys.argv[2:]] or list(range(1, 9))
    gt = {}
    import os

    os.makedirs(out, exist_ok=True)
    for seed in seeds:
        sh, meta = make_plan(seed)
        photo, labels = photograph(sh, random.Random(seed * 7919))
        name = f"synth_{seed:03d}.jpg"
        cv2.imwrite(f"{out}/{name}", photo)
        gt[name] = [lab for lab in labels if lab["kind"] in ("dim", "opening", "size", "note")]
        print(name, meta, len(gt[name]), "labels")
    json.dump(gt, open(f"{out}/gt.json", "w"), indent=1)
