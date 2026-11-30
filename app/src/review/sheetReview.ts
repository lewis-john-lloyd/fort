/**
 * Reviewing what was read from a plan sheet (decision 24): the owner says, line by line, which extracted
 * walls and openings are real, fixes their kind, and adds what was missed. The result is an answer key in
 * the eval's truth format, so a reviewed real sheet scores the extractor the way synthetic sheets do.
 *
 * Every verdict is an observation in an append-only journal, never an edit of the extractor's output. An
 * observation stores the line or opening it is about by its geometry on the sheet, not by the extractor's
 * index, so it still applies after the pipeline is rerun and renumbers everything. Undoing is another
 * entry (a retraction), so the journal also answers who said what, and when.
 */
import type { Point, VoteDrop } from "../blueprint/rolevote.ts";

/** Opening symbols as drawn on a sheet, the extractor's and the eval's vocabulary. */
export const DRAWN_KINDS = ["swing", "bifold", "window", "slider", "garage", "cased"] as const;
export type DrawnKind = (typeof DRAWN_KINDS)[number];

export const DRAWN_KIND_LABELS: Record<DrawnKind, string> = {
  swing: "Swing door",
  bifold: "Bifold door",
  window: "Window",
  slider: "Slider",
  garage: "Garage door",
  cased: "Cased opening",
};

/** The extractor's output for one sheet, as far as review needs it. */
export interface Extraction {
  nodes: readonly Point[];
  walls: readonly { a: number; b: number; t: number }[];
  openings: readonly { kind: string; center: Point; width: number; wall: number }[];
}

export interface SheetId {
  name: string;
  /** SHA-256 of the image file, so a journal is never applied to a different sheet. */
  sha256: string;
  width: number;
  height: number;
}

export interface JournalHeader {
  type: "fort-sheet-review";
  v: 1;
  sheet: SheetId;
}

interface EntryBase {
  seq: number;
  /** ISO time. */
  at: string;
  /** One sitting of review; readings in a session may share a bias (decision 24). */
  session: string;
  by: "owner";
  /** The observation; a later entry with the same id supersedes an earlier one. */
  id: string;
  note?: string;
}

export type Verdict = "real" | "not real";

export type JournalEntry =
  | (EntryBase & { op: "wall"; a: Point; b: Point; t: number; verdict: Verdict })
  | (EntryBase & { op: "opening"; center: Point; width: number; kind: DrawnKind; panels?: number; verdict: Verdict })
  | (EntryBase & { op: "retract" });

export type Observation = Extract<JournalEntry, { op: "wall" | "opening" }>;

/** The owner's standing observations: the latest entry per id, minus retracted ones. */
export function standing(entries: readonly JournalEntry[]): Observation[] {
  const latest = new Map<string, JournalEntry>();
  for (const e of [...entries].sort((x, y) => x.seq - y.seq)) latest.set(e.id, e);
  return [...latest.values()].filter((e): e is Observation => e.op !== "retract");
}

// ---- matching an observation to whatever the pipeline extracted this time

const ANGLE = (6 * Math.PI) / 180;

function sub(p: Point, q: Point): [number, number] {
  return [p[0] - q[0], p[1] - q[1]];
}

/** True when two wall centerlines describe the same wall: parallel, on one line, overlapping over most of each. */
export function sameWall(a1: Point, b1: Point, t1: number, a2: Point, b2: Point, t2: number): boolean {
  const d1 = sub(b1, a1);
  const d2 = sub(b2, a2);
  const L1 = Math.hypot(...d1);
  const L2 = Math.hypot(...d2);
  if (L1 < 1e-6 || L2 < 1e-6) return false;
  const cos = Math.abs(d1[0] * d2[0] + d1[1] * d2[1]) / (L1 * L2);
  if (cos < Math.cos(ANGLE)) return false;
  // offsets and overlap measured along the longer line
  const [pa, pb, pL, qa, qb, qL] = L1 >= L2 ? [a1, b1, L1, a2, b2, L2] : [a2, b2, L2, a1, b1, L1];
  const u = [(pb[0] - pa[0]) / pL, (pb[1] - pa[1]) / pL];
  const tol = Math.max(3, 0.35 * Math.max(t1, t2));
  const along = (p: Point) => (p[0] - pa[0]) * (u[0] as number) + (p[1] - pa[1]) * (u[1] as number);
  const off = (p: Point) => Math.abs((p[0] - pa[0]) * (u[1] as number) - (p[1] - pa[1]) * (u[0] as number));
  const mid: Point = [(qa[0] + qb[0]) / 2, (qa[1] + qb[1]) / 2];
  if (off(mid) > tol) return false;
  const lo = Math.max(0, Math.min(along(qa), along(qb)));
  const hi = Math.min(pL, Math.max(along(qa), along(qb)));
  // most of both lines: a piece of a wall is not the wall
  return hi - lo >= 0.7 * qL && hi - lo >= 0.7 * pL;
}

/** True when two openings are the same: centers within max(12 px, 0.3 of the width), as the eval matches. */
export function sameOpening(c1: Point, w1: number, c2: Point, w2: number): boolean {
  return Math.hypot(...sub(c1, c2)) <= Math.max(12, 0.3 * Math.max(w1, w2));
}

// ---- the review list

export type PipelineState =
  | { by: "extractor" }
  | { by: "vote"; dropped: true; fixtureShare: readonly number[]; reason: string };

export type OwnerState = "unreviewed" | "confirmed" | "rejected" | "added";

export interface WallItem {
  kind: "wall";
  /** Index in the extraction, or -1 for a wall the owner added. */
  index: number;
  a: Point;
  b: Point;
  t: number;
  pipeline: PipelineState | null;
  owner: OwnerState;
  observation?: Observation;
}

export interface OpeningItem {
  kind: "opening";
  index: number;
  center: Point;
  width: number;
  drawn: string;
  /** The extracted wall it sits on, if any. */
  wall: number;
  panels?: number;
  pipeline: PipelineState | null;
  owner: OwnerState;
  observation?: Observation;
}

export type ReviewItem = WallItem | OpeningItem;

/** What the pipeline would show, set against what the owner has said. */
export function reviewItems(x: Extraction, dropped: readonly VoteDrop[], observations: readonly Observation[]): ReviewItem[] {
  const wallDrops = new Map<number, VoteDrop>();
  const openingDrops = new Map<number, VoteDrop>();
  for (const d of dropped) (d.kind === "wall" ? wallDrops : openingDrops).set(d.index, d);
  const used = new Set<Observation>();
  const items: ReviewItem[] = [];

  x.walls.forEach((w, index) => {
    const a = x.nodes[w.a] as Point;
    const b = x.nodes[w.b] as Point;
    const obs = observations.find((o) => o.op === "wall" && !used.has(o) && sameWall(o.a, o.b, o.t, a, b, w.t));
    if (obs) used.add(obs);
    const d = wallDrops.get(index);
    items.push({
      kind: "wall",
      index,
      a,
      b,
      t: w.t,
      pipeline: d?.kind === "wall" ? { by: "vote", dropped: true, fixtureShare: d.fixtureShare, reason: "both faces mostly fixture" } : { by: "extractor" },
      owner: !obs ? "unreviewed" : obs.verdict === "real" ? "confirmed" : "rejected",
      ...(obs ? { observation: obs } : {}),
    });
  });

  x.openings.forEach((o, index) => {
    const obs = observations.find((q) => q.op === "opening" && !used.has(q) && sameOpening(q.center, q.width, o.center, o.width));
    if (obs) used.add(obs);
    const d = openingDrops.get(index);
    const pipeline: PipelineState =
      d?.kind === "opening"
        ? d.reason === "wall dropped"
          ? { by: "vote", dropped: true, fixtureShare: [], reason: "its wall was dropped" }
          : { by: "vote", dropped: true, fixtureShare: [d.fixtureShare], reason: "its wall band is mostly fixture" }
        : { by: "extractor" };
    const owned = obs?.op === "opening" ? obs : undefined;
    items.push({
      kind: "opening",
      index,
      center: owned?.center ?? o.center,
      width: owned?.width ?? o.width,
      drawn: owned?.kind ?? o.kind,
      wall: o.wall,
      ...(owned?.panels !== undefined ? { panels: owned.panels } : {}),
      pipeline,
      owner: !obs ? "unreviewed" : obs.verdict === "real" ? "confirmed" : "rejected",
      ...(obs ? { observation: obs } : {}),
    });
  });

  // what the owner added that the pipeline did not find
  for (const o of observations) {
    if (used.has(o) || o.verdict !== "real") continue;
    if (o.op === "wall") {
      items.push({ kind: "wall", index: -1, a: o.a, b: o.b, t: o.t, pipeline: null, owner: "added", observation: o });
    } else {
      items.push({
        kind: "opening",
        index: -1,
        center: o.center,
        width: o.width,
        drawn: o.kind,
        wall: -1,
        ...(o.panels !== undefined ? { panels: o.panels } : {}),
        pipeline: null,
        owner: "added",
        observation: o,
      });
    }
  }
  return items;
}

/** What the pipeline currently shows for an item, before the owner has a say. */
export function shownByPipeline(item: ReviewItem): boolean {
  return item.pipeline !== null && item.pipeline.by === "extractor";
}

/** Real by the owner's word, or shown by the pipeline and not yet reviewed. */
export function isReal(item: ReviewItem): boolean {
  if (item.owner === "confirmed" || item.owner === "added") return true;
  if (item.owner === "rejected") return false;
  return shownByPipeline(item);
}

// ---- the answer key

export interface Truth {
  walls: { kind: "wall"; a: Point; b: Point; t_px: number; layer_px: null }[];
  junctions: Point[];
  openings: { kind: string; wall: number; center: Point; a: Point; b: Point; panels?: number }[];
}

export interface AnswerKey {
  sheet: SheetId;
  /** Every extracted wall and opening has the owner's verdict. Only a complete key is an eval case. */
  complete: boolean;
  unreviewed: number;
  truth: Truth;
}

const JUNCTION = 8;

/** The owner's real walls and openings, in the eval's truth format. */
export function answerKey(sheet: SheetId, items: readonly ReviewItem[]): AnswerKey {
  const walls = items.filter((i): i is WallItem => i.kind === "wall" && (i.owner === "confirmed" || i.owner === "added"));
  const truthWalls = walls.map((w) => ({ kind: "wall" as const, a: w.a, b: w.b, t_px: w.t, layer_px: null }));

  // a junction is a wall end that meets another real wall: its end (an L) or its length (a T)
  const near = (p: Point, a: Point, b: Point) => {
    const d = sub(b, a);
    const L2 = d[0] * d[0] + d[1] * d[1] || 1;
    const s = Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / L2));
    return Math.hypot(p[0] - a[0] - s * d[0], p[1] - a[1] - s * d[1]) <= JUNCTION;
  };
  const junctions: Point[] = [];
  walls.forEach((w, i) => {
    for (const p of [w.a, w.b]) {
      if (!walls.some((v, j) => j !== i && near(p, v.a, v.b))) continue;
      if (junctions.some((q) => Math.hypot(...sub(p, q)) <= JUNCTION)) continue;
      junctions.push(p);
    }
  });

  const openings: Truth["openings"] = [];
  for (const o of items) {
    if (o.kind !== "opening" || !(o.owner === "confirmed" || o.owner === "added")) continue;
    // the real wall nearest the opening's center carries it
    let best = -1;
    let bestOff = Infinity;
    walls.forEach((w, k) => {
      const d = sub(w.b, w.a);
      const L = Math.hypot(...d);
      const r = sub(o.center, w.a);
      const s = (r[0] * d[0] + r[1] * d[1]) / (L * L);
      if (s < 0 || s > 1) return;
      const off = Math.abs(r[0] * d[1] - r[1] * d[0]) / L;
      if (off < bestOff) {
        bestOff = off;
        best = k;
      }
    });
    const w = walls[best];
    const L = w ? Math.hypot(...sub(w.b, w.a)) : 1;
    const u = w ? [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L] : [1, 0];
    const h = o.width / 2;
    openings.push({
      kind: o.drawn,
      wall: best,
      center: o.center,
      a: [o.center[0] - (u[0] as number) * h, o.center[1] - (u[1] as number) * h],
      b: [o.center[0] + (u[0] as number) * h, o.center[1] + (u[1] as number) * h],
      ...(o.panels !== undefined ? { panels: o.panels } : {}),
    });
  }

  const unreviewed = items.filter((i) => i.owner === "unreviewed").length;
  return { sheet, complete: unreviewed === 0, unreviewed, truth: { walls: truthWalls, junctions, openings } };
}

// ---- the journal file: a header line, then one entry per line

export function serializeJournal(header: JournalHeader, entries: readonly JournalEntry[]): string {
  return [header, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n";
}

const isPoint = (p: unknown): p is Point =>
  Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number" && Number.isFinite(v));

/** Every problem with one entry, or none. */
export function validateEntry(e: unknown): string[] {
  if (typeof e !== "object" || e === null) return ["entry is not an object"];
  const r = e as Record<string, unknown>;
  const errors: string[] = [];
  if (!Number.isInteger(r.seq)) errors.push("seq must be a whole number");
  if (typeof r.at !== "string" || Number.isNaN(Date.parse(r.at))) errors.push("at must be a time");
  if (typeof r.session !== "string" || !r.session) errors.push("session is required");
  if (r.by !== "owner") errors.push("by must be owner");
  if (typeof r.id !== "string" || !r.id) errors.push("id is required");
  const verdict = () => {
    if (r.verdict !== "real" && r.verdict !== "not real") errors.push("verdict must be real or not real");
  };
  if (r.op === "wall") {
    if (!isPoint(r.a) || !isPoint(r.b)) errors.push("a wall needs points a and b");
    if (!(typeof r.t === "number" && r.t > 0)) errors.push("a wall needs a positive thickness");
    verdict();
  } else if (r.op === "opening") {
    if (!isPoint(r.center)) errors.push("an opening needs a center");
    if (!(typeof r.width === "number" && r.width > 0)) errors.push("an opening needs a positive width");
    if (!(DRAWN_KINDS as readonly unknown[]).includes(r.kind)) errors.push(`opening kind must be one of ${DRAWN_KINDS.join(", ")}`);
    if (r.panels !== undefined && !(Number.isInteger(r.panels) && (r.panels as number) >= 1 && (r.panels as number) <= 8)) {
      errors.push("panels must be a whole number from 1 to 8");
    }
    verdict();
  } else if (r.op !== "retract") {
    errors.push("op must be wall, opening or retract");
  }
  return errors;
}

export function parseJournal(text: string): { header: JournalHeader; entries: JournalEntry[] } {
  const lines = text.split("\n").filter((l) => l.trim());
  if (!lines.length) throw new Error("the journal is empty");
  const header = JSON.parse(lines[0] as string) as JournalHeader;
  if (header.type !== "fort-sheet-review" || header.v !== 1) throw new Error("not a fort sheet review journal");
  const entries = lines.slice(1).map((l, i) => {
    const e: unknown = JSON.parse(l);
    const errors = validateEntry(e);
    if (errors.length) throw new Error(`journal line ${i + 2}: ${errors.join("; ")}`);
    return e as JournalEntry;
  });
  return { header, entries };
}
