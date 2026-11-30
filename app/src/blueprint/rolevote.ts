/**
 * Drops extracted walls and openings whose ink the role model calls fixture (decisions 27 and 28).
 *
 * The geometric extractor (decision 21) reads any two parallel lines a wall's thickness apart as a wall,
 * so a tub's edge, a toilet tank or a stair stringer beside a real wall becomes a short phantom wall, often
 * with a false window or door inside it. The role model labels each ink pixel; here every extracted line
 * is put to a vote over the pixels along it. A vote over a whole line tolerates the scattered pixel errors
 * that made erasing ink before extraction break real walls.
 *
 * - A wall goes only when each face, separately, is mostly fixture: a real wall with stairs or a counter
 *   against one side still has a wall face on the other. Text never counts as fixture, because
 *   lettering written in an opening (a garage door's size) sits on the wall line.
 * - An opening goes with its wall, or when nearly all the ink inside its wall band, between the faces, is
 *   fixture. Labels and swings outside the band do not vote.
 *
 * Every drop is returned with its shares, so the owner can see what was removed and why (decision 24).
 * Mirrors research/blueprint/rolevote.py, which the eval runs.
 */
import { INK_ROLES, type InkRoles } from "../models/roles.ts";

export type Point = readonly [number, number];

/** The extractor's output, as far as the vote needs it; other fields pass through untouched. */
export interface PlanLines<W extends LineWall = LineWall, O extends LineOpening = LineOpening> {
  nodes: readonly Point[];
  walls: readonly W[];
  openings: readonly O[];
}

export interface LineWall {
  a: number;
  b: number;
  /** Thickness, image pixels. */
  t: number;
}

export interface LineOpening {
  wall: number;
  center: Point;
  /** Image pixels. */
  width?: number;
}

export interface VoteSettings {
  /** A face is fixture when more than this share of its voting ink is fixture. */
  wallShare: number;
  /** An opening is fixture when more than this share of the ink in its band is fixture. */
  openingShare: number;
  /** Fewest voting samples for a face, or an opening, to be judged at all. */
  minFaceVotes: number;
  minOpeningVotes: number;
  /** Below this, a model pixel is paper. */
  inkThreshold: number;
}

export const DEFAULT_VOTE: VoteSettings = {
  wallShare: 0.5,
  openingShare: 0.8,
  minFaceVotes: 5,
  minOpeningVotes: 10,
  inkThreshold: 0.2,
};

export type VoteDrop =
  | { kind: "wall"; index: number; fixtureShare: readonly [number, number] }
  | { kind: "opening"; index: number; reason: "wall dropped"; wall: number }
  | { kind: "opening"; index: number; reason: "fixture in band"; fixtureShare: number };

export interface VoteResult<W extends LineWall, O extends LineOpening> {
  plan: PlanLines<W, O>;
  /** Indices refer to the plan before the vote. */
  dropped: VoteDrop[];
}

const FIXTURE = INK_ROLES.indexOf("fixture");

/** Round half to even, as the research code's round() does, so both pick the same pixel. */
function roundEven(v: number): number {
  const r = Math.round(v);
  return Math.abs(v - Math.trunc(v)) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/** Role counts over the inked model pixel nearest each sample (the most inked of its 3 by 3 block). */
function count(map: InkRoles, pts: Iterable<Point>, inkThreshold: number): number[] {
  const c = new Array<number>(INK_ROLES.length).fill(0);
  for (const [x, y] of pts) {
    const u = roundEven(x * map.scale);
    const v = roundEven(y * map.scale);
    let best = -1;
    let bestInk = 0;
    for (let dv = -1; dv <= 1; dv++) {
      for (let du = -1; du <= 1; du++) {
        const uu = u + du;
        const vv = v + dv;
        if (uu < 0 || vv < 0 || uu >= map.width || vv >= map.height) continue;
        const ink = map.ink[vv * map.width + uu] as number;
        if (ink > inkThreshold && (best < 0 || ink > bestInk)) {
          best = vv * map.width + uu;
          bestInk = ink;
        }
      }
    }
    if (best >= 0) c[map.roles[best] as number] = (c[map.roles[best] as number] as number) + 1;
  }
  return c;
}

/** Share of fixture among inked samples, and their number. */
function fixtureShare(c: readonly number[]): { share: number; votes: number } {
  let votes = 0;
  for (let r = 1; r < c.length; r++) votes += c[r] as number;
  return { share: votes ? (c[FIXTURE] as number) / votes : 0, votes };
}

function frame(nodes: readonly Point[], w: LineWall) {
  const [ax, ay] = nodes[w.a] as Point;
  const [bx, by] = nodes[w.b] as Point;
  const L = Math.hypot(bx - ax, by - ay);
  const ux = (bx - ax) / Math.max(L, 1e-9);
  const uy = (by - ay) / Math.max(L, 1e-9);
  return { ax, ay, L, ux, uy, nx: -uy, ny: ux };
}

export function roleVote<W extends LineWall, O extends LineOpening>(
  plan: PlanLines<W, O>,
  map: InkRoles,
  settings: VoteSettings = DEFAULT_VOTE,
): VoteResult<W, O> {
  const dropped: VoteDrop[] = [];
  const remap = new Map<number, number>();
  const walls: W[] = [];
  plan.walls.forEach((w, i) => {
    const f = frame(plan.nodes, w);
    const shares: number[] = [];
    let fixture = true;
    for (const side of [-1, 1]) {
      const off = (side * w.t) / 2;
      const pts: Point[] = [];
      for (let s = 0; s < f.L; s += 2) pts.push([f.ax + f.ux * s + f.nx * off, f.ay + f.uy * s + f.ny * off]);
      const { share, votes } = fixtureShare(count(map, pts, settings.inkThreshold));
      shares.push(share);
      if (!(votes >= settings.minFaceVotes && share > settings.wallShare)) fixture = false;
    }
    if (fixture) {
      dropped.push({ kind: "wall", index: i, fixtureShare: [shares[0] as number, shares[1] as number] });
    } else {
      remap.set(i, walls.length);
      walls.push(w);
    }
  });

  const openings: O[] = [];
  plan.openings.forEach((o, i) => {
    const to = remap.get(o.wall);
    if (to === undefined) {
      dropped.push({ kind: "opening", index: i, reason: "wall dropped", wall: o.wall });
      return;
    }
    const w = walls[to] as W;
    const f = frame(plan.nodes, w);
    const r = Math.max((o.width ?? 20) / 2, 6);
    const pts: Point[] = [];
    for (let s = -r; s < r + 1; s += 2) {
      for (let j = 0; j < 4; j++) {
        const k = -0.3 * w.t + (0.6 * w.t * j) / 3;
        pts.push([o.center[0] + f.ux * s + f.nx * k, o.center[1] + f.uy * s + f.ny * k]);
      }
    }
    const { share, votes } = fixtureShare(count(map, pts, settings.inkThreshold));
    if (votes >= settings.minOpeningVotes && share > settings.openingShare) {
      dropped.push({ kind: "opening", index: i, reason: "fixture in band", fixtureShare: share });
      return;
    }
    openings.push({ ...o, wall: to });
  });

  return { plan: { ...plan, walls, openings }, dropped };
}
