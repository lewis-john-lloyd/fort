/**
 * Walls as solid boxes for the first 3D view: each wall is extruded from its centerline to a story height,
 * with its openings cut out (a door from the floor to its head, a window between its sill and head).
 *
 * Heights are typical values until the house model has measured ones (decision 26 puts them above the
 * structural floor); the view says so. Units are inches, from the reader's pixels per inch.
 */
import type { Point } from "../blueprint/rolevote.ts";

export interface PlanWall {
  a: Point;
  b: Point;
  /** Thickness, image pixels. */
  t: number;
}

export interface PlanOpening {
  center: Point;
  /** Image pixels. */
  width: number;
  /** As drawn: swing, bifold, window, slider, garage, cased. */
  kind: string;
}

export interface Heights {
  /** Floor to ceiling. */
  story: number;
  doorHead: number;
  garageHead: number;
  windowSill: number;
  windowHead: number;
}

/** Typical heights, inches: an 8 ft 1 in story, 6 ft 8 in doors and window heads, 3 ft sills, 7 ft garage doors. */
export const TYPICAL_HEIGHTS: Heights = { story: 97, doorHead: 80, garageHead: 84, windowSill: 36, windowHead: 80 };

/** A box in plan inches: x and z on the floor (z is the sheet's down), y up. */
export interface Piece {
  /** Center on the floor plane, inches. */
  x: number;
  z: number;
  /** Bottom and top, inches above the floor. */
  y0: number;
  y1: number;
  length: number;
  thickness: number;
  /** Rotation about the vertical axis, radians, from the sheet's +x toward its +z. */
  angle: number;
  kind: "wall" | "glass";
}

/** Where along a wall an opening sits, in pixels from its start, or null when it is not on this wall. */
function along(w: PlanWall, c: Point): { s: number; off: number; L: number } | null {
  const dx = w.b[0] - w.a[0];
  const dy = w.b[1] - w.a[1];
  const L = Math.hypot(dx, dy);
  if (L < 1e-6) return null;
  const s = ((c[0] - w.a[0]) * dx + (c[1] - w.a[1]) * dy) / L;
  if (s < 0 || s > L) return null;
  return { s, off: Math.abs((c[0] - w.a[0]) * dy - (c[1] - w.a[1]) * dx) / L, L };
}

/** The wall each opening sits on: the nearest whose length it falls within, within a wall's thickness. */
export function assignOpenings(walls: readonly PlanWall[], openings: readonly PlanOpening[]): number[] {
  return openings.map((o) => {
    let best = -1;
    let bestOff = Infinity;
    walls.forEach((w, i) => {
      const p = along(w, o.center);
      if (p && p.off <= Math.max(w.t, 6) && p.off < bestOff) {
        bestOff = p.off;
        best = i;
      }
    });
    return best;
  });
}

function spans(kind: string, h: Heights): { sill: number; head: number } {
  if (kind === "window") return { sill: h.windowSill, head: h.windowHead };
  if (kind === "garage") return { sill: 0, head: h.garageHead };
  return { sill: 0, head: h.doorHead };
}

export function wallPieces(
  walls: readonly PlanWall[],
  openings: readonly PlanOpening[],
  pxPerInch: number,
  h: Heights = TYPICAL_HEIGHTS,
): Piece[] {
  if (!(pxPerInch > 0)) throw new Error("the reading has no scale (pixels per inch)");
  const k = 1 / pxPerInch;
  const owner = assignOpenings(walls, openings);
  const pieces: Piece[] = [];
  walls.forEach((w, i) => {
    const dx = w.b[0] - w.a[0];
    const dy = w.b[1] - w.a[1];
    const L = Math.hypot(dx, dy);
    if (L < 1e-6) return;
    const ux = dx / L;
    const uy = dy / L;
    const angle = Math.atan2(dy, dx);
    const box = (s0: number, s1: number, y0: number, y1: number, kind: Piece["kind"] = "wall", thick = w.t) => {
      if (s1 - s0 < 1e-6 || y1 - y0 < 1e-6) return;
      const sm = (s0 + s1) / 2;
      pieces.push({
        x: (w.a[0] + ux * sm) * k,
        z: (w.a[1] + uy * sm) * k,
        y0,
        y1,
        length: (s1 - s0) * k,
        thickness: thick * k,
        angle,
        kind,
      });
    };
    // this wall's openings as intervals along it, merged where they overlap
    const cuts = openings
      .map((o, j) => ({ o, j }))
      .filter(({ j }) => owner[j] === i)
      .map(({ o }) => {
        const p = along(w, o.center) as { s: number };
        return { s0: Math.max(0, p.s - o.width / 2), s1: Math.min(L, p.s + o.width / 2), ...spans(o.kind, h), glass: o.kind === "window" };
      })
      .sort((p, q) => p.s0 - q.s0);
    // solid wall runs past each end by half its thickness, so corners close
    let s = -w.t / 2;
    for (const c of cuts) {
      if (c.s0 > s) box(s, c.s0, 0, h.story);
      const from = Math.max(s, c.s0);
      if (c.s1 > from) {
        box(from, c.s1, 0, c.sill);
        box(from, c.s1, c.head, h.story);
        if (c.glass) box(from, c.s1, c.sill, c.head, "glass", Math.min(w.t, 2 * pxPerInch));
      }
      s = Math.max(s, c.s1);
    }
    box(s, L + w.t / 2, 0, h.story);
  });
  return pieces;
}
