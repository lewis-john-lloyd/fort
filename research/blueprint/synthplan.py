"""Synthetic blueprint photos with exact ground truth for text, walls, openings and dimensions.

Each plan is made up. A plan is laid out first, as geometry: an exterior outline (sometimes with a garage,
sometimes with a 45 degree corner), interior walls from a recursive split of the house into rooms, and
openings (windows, swing doors, bifolds, sliders, cased openings, garage doors). Then it is drawn the way
the owner's drawings are: walls as two thin face lines at their real thickness with clean L and T
junctions and end caps at jambs, windows as lines inside the wall, doors as gaps with a leaf and swing arc,
plus room names, sizes, notes, clutter, fixtures against the walls (tubs, toilets, vanities, counters with
sinks and burners, peninsulas, stairs, built-ins: the shapes most often mistaken for openings, drawn from
their own random stream so a seed's walls and openings do not change), and dimension chains whose parts sum
exactly in a plotter style
(Hershey fonts, arrowheads, extension lines). Finally the sheet is photographed badly: perspective, curl,
shadow, uneven light, blur, noise, JPEG.

Plan lengths are sixteenths of an inch, x right and y down, from the outline's top-left corner. Text ground
truth goes to gt.json (as before); geometry goes to walls.json, in photo pixels and in inches.

    python synthplan.py OUT_DIR [seed ...]

Version 1 of this generator (single-line walls) produced the held-out OCR results in decision 18; it is in
the history at commit b98fbcb.
"""

import json
import math
import os
import random
import sys
from dataclasses import dataclass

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
    v = int(round(v))
    f, r = divmod(v, FT)
    i, fr = divmod(r, S)
    if i == 0 and fr == 0:
        return f"{f}'"
    s = f"{f}'-{i}"
    if fr:
        s += " " + FRACTIONS[fr]
    return s + '"'


def fmt_in(v):
    """Sixteenths as inches only, as openings are labeled: 36"."""
    return f'{int(round(v / S))}"'


def rand_len(rng, lo_ft, hi_ft, precision):
    """A length in sixteenths between lo and hi feet, rounded to a drafting precision."""
    step = {"foot": FT, "inch": S, "half": S // 2, "quarter": S // 4, "sixteenth": 1}[precision]
    v = rng.randint(lo_ft * FT, hi_ft * FT)
    return max(step, (v // step) * step)


# --- plan geometry ---------------------------------------------------------------------------------------


@dataclass
class Wall:
    a: np.ndarray  # centerline ends, plan sixteenths
    b: np.ndarray
    t: float  # thickness, sixteenths
    kind: str  # "exterior" or "interior"

    @property
    def length(self):
        return float(np.linalg.norm(self.b - self.a))

    @property
    def u(self):
        return (self.b - self.a) / self.length

    @property
    def n(self):
        u = self.u
        return np.array([-u[1], u[0]])

    def at(self, s, across=0.0):
        """The point s along the centerline from a, and across along the normal."""
        return self.a + self.u * s + self.n * across


@dataclass
class Opening:
    wall: int
    kind: str  # window, swing, bifold, slider, cased, garage
    center: float  # along the wall from its a end, sixteenths
    width: float
    hinge: int = 0  # swing: 0 hinges at the a-side jamb, 1 at the b-side
    side: int = 1  # which face the door swings toward, along the wall's normal
    leaves: int = 0  # bifold: 2 for a single bifold, 4 for a double; 0 for other kinds
    style: str = ""  # window symbol style, for scoring by style


def inset(poly, d):
    """Offset a convex polygon (clockwise in y-down coordinates) inward by d."""
    pts = [np.asarray(p, float) for p in poly]
    lines = []
    for i in range(len(pts)):
        p, q = pts[i], pts[(i + 1) % len(pts)]
        e = (q - p) / np.linalg.norm(q - p)
        n = np.array([-e[1], e[0]])
        lines.append((p + n * d, e))
    out = []
    for i in range(len(lines)):
        (p1, e1), (p2, e2) = lines[i - 1], lines[i]
        # p1 + s e1 = p2 + r e2
        m = np.array([e1, -e2]).T
        s, _ = np.linalg.solve(m, p2 - p1)
        out.append(p1 + s * e1)
    return out


def clip_segment(a, b, poly):
    """Clip segment a-b to a convex polygon (clockwise in y-down coordinates); None if outside."""
    t0, t1 = 0.0, 1.0
    d = b - a
    for i in range(len(poly)):
        p, q = poly[i], poly[(i + 1) % len(poly)]
        e = q - p
        n = np.array([-e[1], e[0]])  # inward
        num = np.dot(n, a - p)
        den = np.dot(n, d)
        if abs(den) < 1e-12:
            if num < 0:
                return None
            continue
        t = -num / den
        if den > 0:
            t0 = max(t0, t)
        else:
            t1 = min(t1, t)
    if t1 - t0 <= 1e-9:
        return None
    return a + d * t0, a + d * t1


def on_wall(p, w, tol=1.0):
    """Distance along w if p lies on w's centerline (within tol), else None."""
    s = float(np.dot(p - w.a, w.u))
    off = abs(float(np.dot(p - w.a, w.n)))
    if off <= tol and -tol <= s <= w.length + tol:
        return s
    return None


class Plan:
    def __init__(self, rng, composite=None):
        self.rng = rng
        self.prec = rng.choice(["inch", "half", "quarter", "sixteenth"])
        self.W = rand_len(rng, 28, 46, self.prec)
        self.D = rand_len(rng, 22, 32, "inch")
        self.garage = rng.random() < 0.5
        self.GW = rand_len(rng, 20, 26, "inch") if self.garage else 0
        self.chamfer = rng.random() < 0.5
        self.C = rand_len(rng, 6, 10, "inch") if self.chamfer else 0
        self.te = rng.choice([5.5, 6.0, 6.5]) * S
        # an exterior drawn in two layers (a foundation wall with a framed wall on it): (total, outer layer)
        self.layer = None
        if composite:
            self.te, self.layer = composite
        self.ti = rng.choice([4.5, 4.75, 5.0]) * S
        self.xs1 = self.GW + self.W
        W1, D, C = self.xs1, self.D, self.C
        self.outer = [
            np.array(p, float)
            for p in ([(0, 0), (W1 - C, 0), (W1, C), (W1, D), (0, D)] if C else [(0, 0), (W1, 0), (W1, D), (0, D)])
        ]
        self.center = inset(self.outer, self.te / 2)
        self.inner = inset(self.outer, self.te)
        self.walls = []
        for i in range(len(self.center)):
            self.walls.append(Wall(self.center[i], self.center[(i + 1) % len(self.center)], self.te, "exterior"))
        self.n_ext = len(self.walls)
        self.rooms = []
        if self.garage:
            self.walls.append(
                Wall(np.array([self.GW, self.te / 2]), np.array([self.GW, D - self.te / 2]), self.te, "interior")
            )
            self.rooms.append(("GARAGE", (self.te / 2, self.te / 2, self.GW, D - self.te / 2)))
        x0 = self.GW if self.garage else self.te / 2
        self.split((x0, self.te / 2, W1 - self.te / 2, D - self.te / 2), 0)
        self.clip_walls()
        self.openings = []
        self.place_openings()

    def snap(self, v):
        return round(v / S) * S

    def split(self, rect, depth):
        rng = self.rng
        x0, y0, x1, y1 = rect
        w, h = x1 - x0, y1 - y0
        min_room = 7 * FT
        can_v, can_h = w >= 2 * min_room, h >= 2 * min_room
        closet_v, closet_h = w >= min_room + 4 * FT, h >= min_room + 4 * FT
        stop = not (can_v or can_h or closet_v or closet_h) or (depth >= 1 and rng.random() < 0.3) or depth >= 4
        if stop:
            self.rooms.append((None, rect))
            return
        vertical = (can_v or closet_v) and (not (can_h or closet_h) or rng.random() < (0.7 if w >= h else 0.3))
        lo, hi, can, closet = (x0, x1, can_v, closet_v) if vertical else (y0, y1, can_h, closet_h)
        if closet and (not can or rng.random() < 0.25):
            depth_c = rng.uniform(3, 5) * FT
            c = self.snap(lo + depth_c if rng.random() < 0.5 else hi - depth_c)
        else:
            c = self.snap(rng.uniform(lo + min_room, hi - min_room))
        if vertical:
            self.walls.append(Wall(np.array([c, y0]), np.array([c, y1]), self.ti, "interior"))
            self.split((x0, y0, c, y1), depth + 1)
            self.split((c, y0, x1, y1), depth + 1)
        else:
            self.walls.append(Wall(np.array([x0, c]), np.array([x1, c]), self.ti, "interior"))
            self.split((x0, y0, x1, c), depth + 1)
            self.split((x0, c, x1, y1), depth + 1)

    def clip_walls(self):
        kept = self.walls[: self.n_ext]
        for w in self.walls[self.n_ext :]:
            seg = clip_segment(w.a, w.b, self.center)
            if seg is None or np.linalg.norm(seg[1] - seg[0]) < 2 * FT:
                continue
            kept.append(Wall(seg[0], seg[1], w.t, w.kind))
        self.walls = kept

    def attachments(self, i):
        """Where other walls' ends meet wall i: (distance along i, the other wall's thickness)."""
        w = self.walls[i]
        out = []
        for j, o in enumerate(self.walls):
            if j == i:
                continue
            for p in (o.a, o.b):
                s = on_wall(p, w)
                if s is not None and 0.5 < s < w.length - 0.5:
                    out.append((s, o.t))
        return out

    def end_info(self, i):
        """For each end of wall i: the wall it meets (index) or None for a free end."""
        w = self.walls[i]
        res = []
        for p in (w.a, w.b):
            hit = None
            for j, o in enumerate(self.walls):
                if j != i and on_wall(p, o) is not None:
                    hit = j
                    break
            res.append(hit)
        return res

    def free_intervals(self, i, clearance=4 * S):
        w = self.walls[i]
        blocked = [(s - t / 2 - clearance, s + t / 2 + clearance) for s, t in self.attachments(i)]
        ends = self.end_info(i)
        for k, j in enumerate(ends):
            t = self.walls[j].t if j is not None else 0
            s = 0.0 if k == 0 else w.length
            m = t / 2 + clearance + (self.te / 2 if w.kind == "exterior" else 0)
            blocked.append((s - m, s + m))
        for o in self.openings:
            if o.wall == i:
                blocked.append((o.center - o.width / 2 - clearance, o.center + o.width / 2 + clearance))
        blocked.sort()
        free, cur = [], 0.0
        for lo, hi in blocked:
            if lo > cur:
                free.append((cur, lo))
            cur = max(cur, hi)
        if cur < w.length:
            free.append((cur, w.length))
        return free

    def add_opening(self, i, kind, width, **kw):
        fits = [(lo, hi) for lo, hi in self.free_intervals(i) if hi - lo >= width]
        if not fits:
            return False
        lo, hi = self.rng.choice(fits)
        c = self.rng.uniform(lo + width / 2, hi - width / 2)
        c = round(c / (S // 2)) * (S // 2)
        self.openings.append(Opening(i, kind, c, width, **kw))
        return True

    def place_openings(self):
        rng = self.rng
        for i in range(self.n_ext):
            w = self.walls[i]
            mid = (w.a + w.b) / 2
            in_garage = self.garage and mid[0] < self.GW
            is_front = abs(w.u[1]) < 1e-6 and mid[1] > self.D / 2
            if in_garage and is_front:
                avail = self.GW - self.te - self.te / 2
                if avail > 17 * FT and rng.random() < 0.5:
                    self.add_opening(i, "garage", 16 * FT)
                else:
                    for _ in range(2 if avail > 20 * FT else 1):
                        self.add_opening(i, "garage", 9 * FT)
                continue
            if is_front and not in_garage:
                self.add_opening(i, "swing", rng.choice([32, 36]) * S, hinge=rng.randint(0, 1), side=1)
            for _ in range(rng.choice([0, 1, 1, 2, 2, 3])):
                self.add_opening(i, "window", rng.choice([24, 30, 36, 40, 42, 48, 60, 72]) * S)
        for i in range(self.n_ext, len(self.walls)):
            for k in range(2 if self.walls[i].length > 14 * FT else 1):
                if rng.random() > (0.85 if k == 0 else 0.3):
                    continue
                r = rng.random()
                if r < 0.65:
                    self.add_opening(
                        i,
                        "swing",
                        rng.choice([24, 28, 30, 32, 36]) * S,
                        hinge=rng.randint(0, 1),
                        side=rng.choice([-1, 1]),
                    )
                elif r < 0.8:
                    self.add_opening(i, "bifold", rng.choice([36, 48, 60, 72]) * S, side=rng.choice([-1, 1]))
                elif r < 0.87:
                    self.add_opening(i, "slider", rng.choice([60, 72]) * S)
                else:
                    self.add_opening(i, "cased", rng.choice([30, 36, 48]) * S)


# --- drawing ---------------------------------------------------------------------------------------------


class Sheet:
    SS = 2  # supersampling for the wall mask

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
        self.lw = rng.choice([1, 1, 2])  # face line weight
        self.thick = 1  # lettering stroke weight; set from the style stream (make_plan)
        self.stretch = 1.0  # lettering width factor
        self.srng = None  # style stream: drafting styles that must not move anything else on the sheet
        self.ox = self.oy = 0.0

    def P(self, p):
        p = np.asarray(p, float)
        return np.array([self.ox + p[0] * self.k, self.oy + p[1] * self.k])

    def line(self, p, q, t=1):
        sh = 4
        a = np.round(np.asarray(p, float) * (1 << sh)).astype(int)
        b = np.round(np.asarray(q, float) * (1 << sh)).astype(int)
        cv2.line(self.img, tuple(a), tuple(b), 0, t, cv2.LINE_AA, sh)

    def arrow(self, tip, d):
        d = np.asarray(d, float) / np.linalg.norm(d)
        n = np.array([-d[1], d[0]])
        tip = np.asarray(tip, float)
        base = tip - 9 * d
        pts = np.array([tip, base + 3 * n, base - 3 * n], np.int32)
        cv2.fillConvexPoly(self.img, pts, 0, cv2.LINE_AA)

    def text_size(self, s):
        (w, h), b = cv2.getTextSize(s, self.font, self.scale, self.thick)
        return int(round(w * self.stretch)), h + b

    def text(self, s, center, angle_deg, kind, truth=None):
        """Draw text centered at center with its baseline at angle (degrees, image coords, y down)."""
        w, h = self.text_size(s)
        pad = 6
        w0 = int(round(w / self.stretch))
        canvas = np.full((h + 2 * pad, w0 + 2 * pad), 255, np.uint8)
        cv2.putText(canvas, s, (pad, pad + h - 3), self.font, self.scale, 0, self.thick, cv2.LINE_AA)
        if self.stretch != 1.0:
            canvas = cv2.resize(canvas, (w + 2 * pad, canvas.shape[0]), interpolation=cv2.INTER_AREA)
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
            pos = mid
        else:
            self.line(pa, pb)
            self.arrow(pa, -u)
            self.arrow(pb, u)
            pos = pb + u * (gap + 10)
        self.text(s, pos, ang, "dim", s)
        return pos

    def poly_mask(self, mask, pts, value):
        sh = 4
        q = np.round(np.array([self.P(p) for p in pts]) * self.SS * (1 << sh)).astype(np.int32)
        cv2.fillPoly(mask, [q], value, cv2.LINE_8, sh)


def wall_rect(w, s0, s1, half):
    return [w.at(s0, -half), w.at(s1, -half), w.at(s1, half), w.at(s0, half)]


def draw_walls(sh, plan):
    """Fill the walls into a supersampled mask, cut the door gaps, and draw the mask's outline as face lines."""
    m = np.zeros((sh.h * sh.SS, sh.w * sh.SS), np.uint8)
    sh.poly_mask(m, plan.outer, 1)
    sh.poly_mask(m, plan.inner, 0)
    inside = np.zeros_like(m)
    sh.poly_mask(inside, plan.outer, 1)
    extra = np.zeros_like(m)
    for i in range(plan.n_ext, len(plan.walls)):
        w = plan.walls[i]
        ext = []
        for j in plan.end_info(i):
            if j is None:
                ext.append(0.0)
            elif plan.walls[j].kind == "exterior":
                ext.append(plan.te)
            else:
                ext.append(plan.walls[j].t / 2)
        sh.poly_mask(extra, wall_rect(w, -ext[0], w.length + ext[1], w.t / 2), 1)
    m |= extra & inside
    for o in plan.openings:
        if o.kind == "window":
            continue
        w = plan.walls[o.wall]
        sh.poly_mask(m, wall_rect(w, o.center - o.width / 2, o.center + o.width / 2, w.t / 2 + 2 / sh.k), 0)
    contours, _ = cv2.findContours(m, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
    for c in contours:
        c = cv2.approxPolyDP(c, 0.8 * sh.SS, True).reshape(-1, 2).astype(float) / sh.SS
        q = np.round((c + 0.5 / sh.SS) * 16).astype(np.int32)
        cv2.polylines(sh.img, [q], True, 0, sh.lw, cv2.LINE_AA, 4)
    if plan.layer:
        # the line between the layers, inside the exterior band only (cut where the band is cut, at doors)
        line = np.full((sh.h, sh.w), 255, np.uint8)
        q = np.round(np.array([sh.P(v) for v in inset(plan.outer, plan.layer)]) * 16).astype(np.int32)
        cv2.polylines(line, [q], True, 0, sh.lw, cv2.LINE_AA, 4)
        band = cv2.resize(m, (sh.w, sh.h), interpolation=cv2.INTER_AREA) > 0
        sh.img = np.where(band, np.minimum(sh.img, line), sh.img)


def draw_openings(sh, plan):
    rng = sh.rng
    for o in plan.openings:
        w = plan.walls[o.wall]
        s0, s1 = o.center - o.width / 2, o.center + o.width / 2
        h = w.t / 2
        if o.kind == "window":
            for s in (s0, s1):
                sh.line(sh.P(w.at(s, -h)), sh.P(w.at(s, h)), sh.lw)
            offs = [0.0] if rng.random() < 0.5 else [-w.t / 6, w.t / 6]
            style = sh.srng.random() if sh.srng else 0.0
            o.style = "plain" if style < 0.4 else "sill" if style < 0.75 else "ticks"
            if style < 0.4:
                for a in offs:
                    sh.line(sh.P(w.at(s0, a)), sh.P(w.at(s1, a)))
            elif style < 0.75:
                # three glass lines and a sill projecting past the outside face, longer than the opening
                for a in (-w.t / 4, 0.0, w.t / 4):
                    sh.line(sh.P(w.at(s0, a)), sh.P(w.at(s1, a)))
                out = 1 if sh.srng.random() < 0.5 else -1
                ds = 2 * S
                sh.line(sh.P(w.at(s0 - ds, out * (h + ds))), sh.P(w.at(s1 + ds, out * (h + ds))), sh.lw)
                for e in (s0 - ds, s1 + ds):
                    sh.line(sh.P(w.at(e, out * h)), sh.P(w.at(e, out * (h + ds))))
            else:
                # glass lines with the jamb ticks run past both faces
                for a in offs:
                    sh.line(sh.P(w.at(s0, a)), sh.P(w.at(s1, a)))
                for e in (s0, s1):
                    sh.line(sh.P(w.at(e, -h - 2 * S)), sh.P(w.at(e, h + 2 * S)))
        elif o.kind == "swing":
            hs = s0 if o.hinge == 0 else s1
            other = s1 if o.hinge == 0 else s0
            hinge = w.at(hs, o.side * h)
            leaf_end = hinge + w.n * o.side * o.width
            sh.line(sh.P(hinge), sh.P(leaf_end), sh.lw)
            jamb = w.at(other, o.side * h)
            c = sh.P(hinge)
            r = o.width * sh.k
            a0 = math.degrees(math.atan2(*(sh.P(leaf_end) - c)[::-1]))
            a1 = math.degrees(math.atan2(*(sh.P(jamb) - c)[::-1]))
            if a1 - a0 > 180:
                a1 -= 360
            if a0 - a1 > 180:
                a1 += 360
            cv2.ellipse(
                sh.img,
                (int(round(c[0] * 16)), int(round(c[1] * 16))),
                (int(round(r * 16)), int(round(r * 16))),
                0,
                min(a0, a1),
                max(a0, a1),
                0,
                1,
                cv2.LINE_AA,
                4,
            )
        elif o.kind == "bifold":
            pairs = max(1, o.leaves // 2) if o.leaves else 2
            q = o.width / (2 * pairs)
            for k in range(pairs):
                base = s0 + k * 2 * q
                pts = [
                    w.at(base, o.side * h),
                    w.at(base + q, o.side * (h + o.width / 6)),
                    w.at(base + 2 * q, o.side * h),
                ]
                for p, r2 in zip(pts, pts[1:]):
                    sh.line(sh.P(p), sh.P(r2))
        elif o.kind == "slider":
            span = o.width * 0.55
            sh.line(sh.P(w.at(s0, -w.t / 6)), sh.P(w.at(s0 + span, -w.t / 6)))
            sh.line(sh.P(w.at(s1 - span, w.t / 6)), sh.P(w.at(s1, w.t / 6)))
        elif o.kind == "garage":
            p0, p1 = sh.P(w.at(s0)), sh.P(w.at(s1))
            L = np.linalg.norm(p1 - p0)
            u = (p1 - p0) / L
            x = 8.0
            while x + 12 < L:
                sh.line(p0 + u * x, p0 + u * (x + 12))
                x += 24


def clutter(sh, plan):
    """Fixtures, counters, stairs and words inside rooms, away from the walls."""
    rng = sh.rng
    for _, (x0, y0, x1, y1) in plan.rooms:
        pad = 1.5 * FT
        if x1 - x0 < 2 * pad + FT or y1 - y0 < 2 * pad + FT:
            continue
        for _ in range(rng.randint(0, 3)):
            kind = rng.random()
            if kind < 0.25:
                size = (2 * FT, 2 * FT)
            elif kind < 0.5:
                size = (24 * S, rng.uniform(36, 90) * S)
                if rng.random() < 0.5:
                    size = size[::-1]
            elif kind < 0.65:
                tread, n_treads = rng.uniform(10, 11) * S, rng.randint(5, 9)
                size = (36 * S, tread * n_treads)
            else:
                size = (3 * FT, 1 * FT)
            if x1 - x0 - 2 * pad < size[0] or y1 - y0 - 2 * pad < size[1]:
                continue
            cx, cy = rng.uniform(x0 + pad, x1 - pad - size[0]), rng.uniform(y0 + pad, y1 - pad - size[1])
            c = sh.P((cx, cy))
            if kind < 0.25:
                cv2.circle(sh.img, (int(c[0]), int(c[1])), rng.randint(8, 22), 0, 1, cv2.LINE_AA)
            elif kind < 0.5:
                w2, h2 = size[0] * sh.k, size[1] * sh.k
                cv2.rectangle(sh.img, (int(c[0]), int(c[1])), (int(c[0] + w2), int(c[1] + h2)), 0, 1, cv2.LINE_AA)
            elif kind < 0.65:
                width = size[0] * sh.k
                for k in range(n_treads):
                    yy = c[1] + k * tread * sh.k
                    sh.line((c[0], yy), (c[0] + width, yy))
                sh.text(rng.choice(["UP", "DOWN", "DN"]), (c[0] + width / 2, c[1] + 2 * tread * sh.k), 0, "word")
            else:
                word = rng.choice(["CLOSET", "PANTRY", "DESK", "REFRIG", "DW", "FURN", "WH", "HEARTH", "SINK"])
                sh.text(word, c, rng.choice([0, 0, 270]), "word")


def opening_keepout(plan, o, margin=4 * S):
    """Plan-space box an opening needs clear: its wall band, and where its door moves or people pass."""
    w = plan.walls[o.wall]
    h = w.t / 2
    reach = {"swing": o.width, "bifold": o.width / 6 + 3 * S, "window": 0.0}.get(o.kind, 36 * S)
    pts = [w.at(o.center + a * (o.width / 2 + margin), b * (h + reach)) for a in (-1, 1) for b in (-1, 1)]
    pts = np.array(pts)
    return (*pts.min(0), *pts.max(0))


def boxes_overlap(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def fixtures(sh, plan, rng):
    """Fixtures, counters, stairs and built-ins against room walls, where real drafters draw them.

    These are the shapes that look most like openings: a tub's rounded rim, a toilet bowl, a peninsula's
    round end, stair treads meeting a wall, a counter's front edge. Drawn from their own random stream so
    the rest of the plan is unchanged. Returns the plan-space boxes, for scoring false openings near them.
    """
    W1, D, te, ti = plan.xs1, plan.D, plan.te, plan.ti
    inner = np.array(plan.inner, np.float32)
    keep = [opening_keepout(plan, o) for o in plan.openings]
    placed = []

    def half(v, lo_edge, hi_edge):
        return te / 2 if abs(v - lo_edge) < 1 or abs(v - hi_edge) < 1 else ti / 2

    def P(p):
        return sh.P(p)

    def poly(pts, closed=True):
        q = [P(p) for p in pts]
        for a, b in zip(q, q[1:] + (q[:1] if closed else [])):
            sh.line(a, b)

    def rounded(o, u, v, L, Dp, r, n=6):
        """Rounded rectangle from corner o, L along u, Dp along v, corner radius r."""
        pts = []
        for cx, cy, a0 in ((L - r, r, -90), (L - r, Dp - r, 0), (r, Dp - r, 90), (r, r, 180)):
            for k in range(n + 1):
                a = math.radians(a0 + 90 * k / n)
                pts.append(o + u * (cx + r * math.cos(a)) + v * (cy + r * math.sin(a)))
        poly(pts)

    def ellipse(c, u, a, b, n=24, arc=(0, 360)):
        v = np.array([-u[1], u[0]])
        pts = [c + u * a * math.cos(math.radians(t)) + v * b * math.sin(math.radians(t))
               for t in np.linspace(arc[0], arc[1], n)]
        poly(pts, closed=arc == (0, 360))

    def word(text, p, along_u):
        ang = sh.reading_angle(along_u) if rng.random() < 0.7 else 0.0
        sh.text(text, P(p), ang, "word")

    for name, (x0, y0, x1, y1) in plan.rooms:
        if name == "GARAGE":
            continue
        hx0, hx1 = half(x0, te / 2, W1 - te / 2), half(x1, te / 2, W1 - te / 2)
        hy0, hy1 = half(y0, te / 2, D - te / 2), half(y1, te / 2, D - te / 2)
        rx0, rx1, ry0, ry1 = x0 + hx0, x1 - hx1, y0 + hy0, y1 - hy1
        if rx1 - rx0 < 4 * FT or ry1 - ry0 < 4 * FT:
            continue
        # the four inside faces as (start corner, along u, inward v, length)
        edges = [
            (np.array([rx0, ry0]), np.array([1.0, 0]), np.array([0, 1.0]), rx1 - rx0),
            (np.array([rx1, ry0]), np.array([0, 1.0]), np.array([-1.0, 0]), ry1 - ry0),
            (np.array([rx1, ry1]), np.array([-1.0, 0]), np.array([0, -1.0]), rx1 - rx0),
            (np.array([rx0, ry1]), np.array([0, -1.0]), np.array([1.0, 0]), ry1 - ry0),
        ]

        def spot(L, Dp, corner=False, tries=30):
            """A place for an L x Dp footprint against one face, clear of openings and other fixtures."""
            for _ in range(tries):
                o, u, v, el = edges[rng.randrange(4)]
                if el < L:
                    continue
                s0 = rng.choice([0.0, el - L]) if corner else round(rng.uniform(0, el - L) / S) * S
                p0 = o + u * s0
                pts = np.array([p0, p0 + u * L, p0 + u * L + v * Dp, p0 + v * Dp])
                box = (*pts.min(0), *pts.max(0))
                if any(boxes_overlap(box, k) for k in keep + placed):
                    continue
                if any(cv2.pointPolygonTest(inner, (float(x), float(y)), False) < 0 for x, y in pts):
                    continue
                placed.append(box)
                return p0, u, v
            return None

        theme = rng.random()
        if theme < 0.25:  # bath
            got = spot(60 * S, 30 * S, corner=True)
            if got:
                o, u, v = got
                poly([o, o + u * 60 * S, o + u * 60 * S + v * 30 * S, o + v * 30 * S])
                if rng.random() < 0.5:
                    rounded(o + u * 3 * S + v * 3 * S, u, v, 54 * S, 24 * S, 7 * S)
                else:
                    ellipse(o + u * 30 * S + v * 15 * S, u, 25 * S, 11 * S)
            got = spot(20 * S, 28 * S)
            if got:
                o, u, v = got
                poly([o, o + u * 20 * S, o + u * 20 * S + v * 8 * S, o + v * 8 * S])
                ellipse(o + u * 10 * S + v * 17 * S, v, 9.5 * S, 7 * S)
            L = rng.choice([30, 36, 48, 60, 72]) * S
            got = spot(L, 21 * S)
            if got:
                o, u, v = got
                poly([o, o + u * L, o + u * L + v * 21 * S, o + v * 21 * S])
                for k in range(1 if L < 60 * S else 2):
                    c = o + u * (L * (k + 1) / (2 if L < 60 * S else 3)) + v * 10 * S
                    ellipse(c, u, 8 * S, 6 * S)
        elif theme < 0.45:  # kitchen
            L = rng.uniform(6, 14) * FT
            got = spot(L, 25 * S, corner=True)
            if got:
                o, u, v = got
                sh.line(P(o + v * 25 * S), P(o + u * L + v * 25 * S))
                for e in (0.0, L):
                    sh.line(P(o + u * e), P(o + u * e + v * 25 * S))
                s1 = rng.uniform(0.1, 0.4) * L
                for k in range(2):
                    rounded(o + u * (s1 + k * 16 * S) + v * 4 * S, u, v, 14 * S, 16 * S, 2.5 * S, 3)
                sr = rng.uniform(0.55, 0.8) * L
                if sr + 30 * S < L:
                    poly([o + u * sr, o + u * (sr + 30 * S), o + u * (sr + 30 * S) + v * 25 * S, o + u * sr + v * 25 * S])
                    for a in (8, 22):
                        for b in (7, 18):
                            c = P(o + u * (sr + a * S) + v * b * S)
                            cv2.circle(sh.img, (int(c[0]), int(c[1])), max(2, int(3.5 * S * sh.k)), 0, 1, cv2.LINE_AA)
                if rng.random() < 0.5:
                    word(rng.choice(["DW", "DISH WASHER"]), o + u * (s1 + 40 * S) + v * 12 * S, u)
            if rng.random() < 0.6:  # peninsula with a round end, out from a wall
                Lp, wp = rng.uniform(4, 7) * FT, rng.choice([25, 30, 36]) * S
                got = spot(wp, Lp)
                if got:
                    o, u, v = got
                    r = wp / 2
                    sh.line(P(o), P(o + v * (Lp - r)))
                    sh.line(P(o + u * wp), P(o + u * wp + v * (Lp - r)))
                    ellipse(o + u * r + v * (Lp - r), v, r, r, 16, (-90, 90))
            if rng.random() < 0.5:
                got = spot(36 * S, 30 * S, corner=True)
                if got:
                    o, u, v = got
                    poly([o, o + u * 36 * S, o + u * 36 * S + v * 30 * S, o + v * 30 * S])
                    word("REFRIG", o + u * 18 * S + v * 15 * S, v)
        elif theme < 0.6:  # stair run along a wall, or wall to wall in a narrow room
            n, tread, width = rng.randint(6, 13), rng.uniform(10, 11) * S, rng.choice([36, 40, 42]) * S
            short = min(rx1 - rx0, ry1 - ry0)
            if short <= 54 * S and rng.random() < 0.8:
                width = short
            got = spot(n * tread, width)
            if got:
                o, u, v = got
                sh.line(P(o + v * width), P(o + u * n * tread + v * width))
                for k in range(n + 1):
                    sh.line(P(o + u * k * tread), P(o + u * k * tread + v * width))
                a, b = P(o + u * tread + v * width / 2), P(o + u * (n - 1) * tread + v * width / 2)
                sh.line(a, b)
                sh.arrow(b, b - a)
                word(rng.choice(["UP", "DN", "DOWN"]), o + u * n * tread / 2 + v * (width / 2 + 4 * S), u)
        elif theme < 0.8:  # built-ins
            for _ in range(rng.randint(1, 2)):
                kind = rng.choice(["DESK", "PANTRY", "BROOM CLOSET", "RAISED HEARTH", "SHELVES"])
                L = rng.uniform(3, 8) * FT
                Dp = 18 * S if kind == "RAISED HEARTH" else 24 * S
                got = spot(L, Dp)
                if got:
                    o, u, v = got
                    poly([o, o + u * L, o + u * L + v * Dp, o + v * Dp])
                    if kind != "RAISED HEARTH":
                        for k in range(1, rng.randint(1, 3)):
                            sh.line(P(o + u * L * k / 3), P(o + u * L * k / 3 + v * Dp))
                    word(kind, o + u * L / 2 + v * Dp / 2, u)
    return placed


def labels(sh, plan):
    rng = sh.rng
    names = ["BEDROOM", "KITCHEN", "LIVING", "DINING", "OFFICE", "DEN", "BATH", "FAMILY", "LAUNDRY"]
    rng.shuffle(names)
    for k, (name, (x0, y0, x1, y1)) in enumerate(plan.rooms):
        if x1 - x0 < 8 * FT or y1 - y0 < 8 * FT:
            continue
        name = name or names[k % len(names)]
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        sh.text(name, sh.P((cx, cy - 0.7 * FT)), 0, "word")
        rw = (x1 - x0 - plan.ti) // S * S
        rd = (y1 - y0 - plan.ti) // S * S
        sz = f"{fmt(rw)}x{fmt(rd)}"
        sh.text(sz, sh.P((cx, cy + 0.7 * FT)), 0, "size", sz)
    for o in plan.openings:
        w = plan.walls[o.wall]
        side = 1 if w.kind == "exterior" else (o.side or 1)
        if o.kind == "window":
            lbl = f"{fmt_in(o.width)} WINDOW"
            pos = sh.P(w.at(o.center, side * (w.t / 2 + 0.9 * FT)))
            sh.text(lbl, pos, sh.reading_angle(w.u), "opening", lbl)
        elif o.kind == "bifold":
            lbl = f"{fmt_in(o.width)} BI-FOLDING"
            pos = sh.P(w.at(o.center, -o.side * (w.t / 2 + 0.8 * FT)))
            sh.text(lbl, pos, sh.reading_angle(w.u), "opening", lbl)
        elif o.kind == "garage":
            lbl = f"{fmt(o.width)}x8' SOLID DOOR"
            sh.text(lbl, sh.P(w.at(o.center, -(w.t / 2 + 1.0 * FT))), 0, "size", f"{fmt(o.width)}x8'")
        elif o.kind == "swing" and w.kind == "interior":
            s = fmt(o.width)
            pos = sh.P(w.at(o.center, -o.side * (w.t / 2 + 0.6 * FT)))
            sh.text(s, pos, sh.reading_angle(w.u), "dim", s)
    inner = [i for i in range(plan.n_ext, len(plan.walls))]
    if inner and rng.random() < 0.6:
        w = plan.walls[rng.choice(inner)]
        tip = sh.P(w.at(w.length * 0.4, w.t / 2))
        lab = tip + np.array([90.0, 50.0])
        sh.line((lab[0] - 40, lab[1]), tip)
        sh.text("8' WALL", lab, 0, "note", "8' WALL")


def dimensions(sh, plan):
    """Exterior dimension chains to the outer faces, interior wall centers and window centers."""
    dims = []
    W1, D, C = plan.xs1, plan.D, plan.C

    def feature_points(wall_index, axis):
        """Interior wall centers and window centers along exterior wall wall_index, as coordinates on axis."""
        out = []
        for s, _t in plan.attachments(wall_index):
            out.append(("center", plan.walls[wall_index].at(s)[axis]))
        for o in plan.openings:
            if o.wall == wall_index and o.kind == "window":
                out.append(("window", plan.walls[wall_index].at(o.center)[axis]))
        return out

    def chain(rows, fixed, axis, side, start_off):
        off = start_off
        seen = set()
        for row in rows:
            row = sorted(set(round(v, 3) for v in row))
            key = tuple(row)
            if key in seen or len(row) < 2:
                continue
            seen.add(key)
            for a, b in zip(row, row[1:]):
                if b - a < 2 * FT:
                    continue
                pa = (a, fixed) if axis == 0 else (fixed, a)
                pb = (b, fixed) if axis == 0 else (fixed, b)
                odir = (0, side) if axis == 0 else (side, 0)
                pos = sh.dimension(sh.P(pa), sh.P(pb), odir, off, b - a)
                dims.append(
                    {
                        "value": float(b - a),
                        "text": fmt(b - a),
                        "a": list(map(float, pa)),
                        "b": list(map(float, pb)),
                        "label": [float(pos[0]), float(pos[1])],
                    }
                )
            off += 60

    walls = plan.walls
    top = next(i for i in range(plan.n_ext) if abs(walls[i].u[1]) < 1e-6 and walls[i].a[1] < D / 2)
    bottom = next(i for i in range(plan.n_ext) if abs(walls[i].u[1]) < 1e-6 and walls[i].a[1] > D / 2)
    left = next(i for i in range(plan.n_ext) if abs(walls[i].u[0]) < 1e-6 and walls[i].a[0] < W1 / 2)
    top_end = W1 - C
    f = feature_points(top, 0)
    centers = [x for k, x in f if k == "center"]
    rows = [
        [0, *[x for _, x in f], top_end],
        [0, *centers, top_end],
        [0, plan.GW, top_end] if plan.garage else [],
        [0, top_end],
    ]
    chain(rows, 0, 0, -1, 70)
    f = feature_points(left, 1)
    chain([[0, *[y for _, y in f], D], [0, D]], 0, 1, -1, 70)
    fb = [x for _, x in feature_points(bottom, 0)]
    doors = [walls[bottom].at(o.center)[0] for o in plan.openings if o.wall == bottom and o.kind == "swing"]
    x_start = plan.GW if plan.garage else 0
    chain([[x_start, *[x for x in fb + doors if x > x_start], W1]], D, 0, 1, 80)
    if C:
        a, b = sh.P((W1 - C, 0)), sh.P((W1, C))
        u = (b - a) / np.linalg.norm(b - a)
        n = np.array([u[1], -u[0]])
        diag = round(C * math.sqrt(2))
        pos = sh.dimension(a, b, n, 70, diag)
        dims.append(
            {
                "value": float(diag),
                "text": fmt(diag),
                "a": [float(W1 - C), 0.0],
                "b": [float(W1), float(C)],
                "label": [float(pos[0]), float(pos[1])],
            }
        )
    return dims


# roles of ink on a sheet: what drew it
ROLE_NONE, ROLE_WALL, ROLE_OPENING, ROLE_FIXTURE, ROLE_TEXT = range(5)


def make_plan(seed):
    rng = random.Random(seed)
    # two-layer exteriors come from their own stream, so plans without them are unchanged
    crng = random.Random(seed * 7 + 3)
    composite = None
    if crng.random() < 0.35:
        composite = (crng.choice([12.0, 12.5, 13.5]) * S, crng.choice([7.5, 8.0, 8.5]) * S)
    plan = Plan(rng, composite)
    total_ft = plan.xs1 / FT
    # fill most of the sheet, like a real plan at quarter-inch scale
    px_per_ft = min(rng.uniform(30, 42), 3300 / total_ft, 1900 / (plan.D / FT))
    sh = Sheet(rng, px_per_ft)
    sh.ox = (sh.w - plan.xs1 * sh.k) / 2
    sh.oy = (sh.h - plan.D * sh.k) / 2 + 60
    # drafting style (lettering weight and shape, window symbols) from its own stream, so a seed's layout,
    # labels and dimensions are drawn by the same main stream as before
    srng = random.Random(seed * 17 + 11)
    sh.srng = srng
    sh.font = srng.choice([cv2.FONT_HERSHEY_PLAIN, cv2.FONT_HERSHEY_SIMPLEX, cv2.FONT_HERSHEY_DUPLEX,
                           cv2.FONT_HERSHEY_COMPLEX, cv2.FONT_HERSHEY_TRIPLEX])
    sh.thick = srng.choice([1, 1, 2, 2, 3])
    sh.stretch = srng.uniform(0.85, 1.3)
    sh.scale = sh.cap / (cv2.getTextSize("8", sh.font, 1.0, sh.thick)[0][1])
    # each drawing step's new ink gets that step's role, for training a model to tell walls from the rest
    roles = np.zeros(sh.img.shape, np.uint8)
    prev = sh.img.copy()

    def mark(role):
        nonlocal prev
        roles[(prev.astype(np.int16) - sh.img.astype(np.int16)) > 30] = role
        prev = sh.img.copy()

    draw_walls(sh, plan)
    mark(ROLE_WALL)
    draw_openings(sh, plan)
    mark(ROLE_OPENING)
    clutter(sh, plan)
    frng = random.Random(seed * 13 + 5)
    for o in plan.openings:
        if o.kind == "bifold":
            o.leaves = 2 if o.width <= 36 * S or frng.random() < 0.25 else 4
    plan.fixture_boxes = fixtures(sh, plan, frng)
    mark(ROLE_FIXTURE)
    labels(sh, plan)
    dims = dimensions(sh, plan)
    mark(ROLE_TEXT)
    sh.roles = roles
    meta = {"seed": seed, "px_per_ft": px_per_ft, "aligned": sh.aligned, "precision": plan.prec, "total_ft": total_ft}
    return sh, plan, dims, meta


def photograph(sh, rng, roles=None):
    """Put the sheet in a bad photo; return the image, a function mapping sheet points into it, and the
    sheet's role map warped the same way (None when not asked for)."""
    H, Wd = 3072, 4080
    paper = np.array([215, 225, 232], np.float32)  # warm paper, BGR
    ink = np.array([150, 95, 60], np.float32) * rng.uniform(0.8, 1.15)  # faded blue ink, BGR
    a = (255 - sh.img.astype(np.float32)) / 255.0
    sheet = paper[None, None, :] * (1 - a[..., None]) + ink[None, None, :] * a[..., None]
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
    # curl: photo(x, y) = flat(x, y + c(x)), so a flat point (x, y') lands at y = y' - c(x)
    amp = rng.uniform(2, 9)
    yy, xx = np.mgrid[0:H, 0:Wd].astype(np.float32)
    mapy = yy + amp * np.sin(np.pi * xx / Wd) * (xx / Wd) ** 2
    photo = cv2.remap(photo, xx, mapy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    role_photo = None
    if roles is not None:
        role_photo = cv2.warpPerspective(roles, M, (Wd, H), flags=cv2.INTER_NEAREST)
        role_photo = cv2.remap(role_photo, xx, mapy, cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT)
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

    def to_photo(p):
        q = cv2.perspectiveTransform(np.float32([[p]]), M)[0, 0].astype(float)
        q[1] -= amp * math.sin(math.pi * q[0] / Wd) * (q[0] / Wd) ** 2
        return q

    return photo, to_photo, role_photo


def geometry_truth(sh, plan, dims, to_photo):
    """Walls, junctions, openings and dimensions in photo pixels, with plan lengths in inches."""
    ph = lambda p: [round(float(v), 2) for v in to_photo(sh.P(p))]  # noqa: E731
    inch = lambda p: [round(float(v) / S, 4) for v in p]  # noqa: E731
    walls = []
    for w in plan.walls:
        mid = w.at(w.length / 2)
        t_px = float(np.linalg.norm(to_photo(sh.P(mid + w.n * w.t / 2)) - to_photo(sh.P(mid - w.n * w.t / 2))))
        walls.append(
            {
                "kind": w.kind,
                "a": ph(w.a),
                "b": ph(w.b),
                "t_px": round(t_px, 2),
                "a_in": inch(w.a),
                "b_in": inch(w.b),
                "t_in": w.t / S,
                # two layers: the line between them, from the centerline toward the left of a to b (the
                # exterior's left is inside), in inches and in photo px
                "layer_in": (plan.layer - w.t / 2) / S if plan.layer and w.kind == "exterior" else None,
                "layer_px": round((plan.layer - w.t / 2) * t_px / w.t, 2)
                if plan.layer and w.kind == "exterior"
                else None,
            }
        )
    junctions = []
    for i, w in enumerate(plan.walls):
        for p, j in zip((w.a, w.b), plan.end_info(i)):
            if j is not None:
                junctions.append(ph(p))
    uniq = []
    for p in junctions:
        if all(math.dist(p, q) > 2 for q in uniq):
            uniq.append(p)
    openings = []
    for o in plan.openings:
        w = plan.walls[o.wall]
        openings.append(
            {
                "kind": o.kind,
                "wall": o.wall,
                "center": ph(w.at(o.center)),
                "a": ph(w.at(o.center - o.width / 2)),
                "b": ph(w.at(o.center + o.width / 2)),
                "width_in": o.width / S,
                "leaves": o.leaves or None,
                "style": o.style or None,
            }
        )
    dim_out = [
        {
            **d,
            "a": ph(d["a"]),
            "b": ph(d["b"]),
            "a_in": inch(d["a"]),
            "b_in": inch(d["b"]),
            "value_in": d["value"] / S,
            "label": [round(float(v), 2) for v in to_photo(np.array(d["label"]))],
        }
        for d in dims
    ]
    fixtures_px = []
    for x0, y0, x1, y1 in getattr(plan, "fixture_boxes", []):
        q = np.array([ph((x0, y0)), ph((x1, y0)), ph((x1, y1)), ph((x0, y1))])
        fixtures_px.append([round(float(v), 2) for v in (*q.min(0), *q.max(0))])
    return {"px_per_in_sheet": sh.k * S, "walls": walls, "junctions": uniq, "openings": openings, "dims": dim_out,
            "fixtures": fixtures_px}


def main(out, seeds, roles=False):
    os.makedirs(out, exist_ok=True)
    gt, geo = {}, {}
    for seed in seeds:
        sh, plan, dims, meta = make_plan(seed)
        photo, to_photo, role_photo = photograph(sh, random.Random(seed * 7919), sh.roles if roles else None)
        name = f"synth_{seed:03d}.jpg"
        cv2.imwrite(f"{out}/{name}", photo)
        if roles:
            cv2.imwrite(f"{out}/synth_{seed:03d}_roles.png", role_photo)
        labels_ = []
        for lab in sh.labels:
            p = to_photo(np.array([lab["x"], lab["y"]]))
            labels_.append({**lab, "x": float(p[0]), "y": float(p[1])})
        gt[name] = [lab for lab in labels_ if lab["kind"] in ("dim", "opening", "size", "note")]
        geo[name] = {**geometry_truth(sh, plan, dims, to_photo), "meta": meta}
        print(name, meta, len(gt[name]), "labels", len(plan.walls), "walls", len(plan.openings), "openings")
    with open(f"{out}/gt.json", "w") as f:
        json.dump(gt, f, indent=1)
    with open(f"{out}/walls.json", "w") as f:
        json.dump(geo, f, indent=1)


if __name__ == "__main__":
    args = sys.argv[1:]
    want_roles = "--roles" in args
    args = [a for a in args if a != "--roles"]
    main(args[0], [int(s) for s in args[1:]] or list(range(1, 9)), roles=want_roles)
