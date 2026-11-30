import { describe, expect, it } from "vitest";
import {
  answerKey,
  type Extraction,
  type JournalEntry,
  type JournalHeader,
  parseJournal,
  reviewItems,
  sameOpening,
  sameWall,
  serializeJournal,
  standing,
  validateEntry,
} from "../src/review/sheetReview.ts";

const sheet = { name: "example-plan.jpg", sha256: "0".repeat(64), width: 400, height: 300 };
const header: JournalHeader = { type: "fort-sheet-review", v: 1, sheet };

// A made-up extraction: an L of two walls, a phantom, a window on the first wall and one in the phantom.
const extraction: Extraction = {
  nodes: [
    [20, 20],
    [220, 20],
    [220, 180],
    [100, 100],
    [140, 100],
  ],
  walls: [
    { a: 0, b: 1, t: 12 },
    { a: 1, b: 2, t: 12 },
    { a: 3, b: 4, t: 12 },
  ],
  openings: [
    { kind: "window", center: [120, 20], width: 60, wall: 0 },
    { kind: "window", center: [120, 100], width: 30, wall: 2 },
  ],
};

let seq = 0;
const base = (id: string) => ({ seq: ++seq, at: "2026-01-01T00:00:00Z", session: "s1", by: "owner" as const, id });
const wall = (id: string, a: [number, number], b: [number, number], verdict: "real" | "not real"): JournalEntry => ({
  ...base(id),
  op: "wall",
  a,
  b,
  t: 12,
  verdict,
});

describe("matching", () => {
  it("finds the same wall after a rerun moves its ends a little", () => {
    expect(sameWall([20, 20], [220, 20], 12, [22, 21], [219, 21], 11)).toBe(true);
  });

  it("does not match a parallel wall a thickness away, or a short piece of a long wall", () => {
    expect(sameWall([20, 20], [220, 20], 12, [20, 34], [220, 34], 12)).toBe(false);
    expect(sameWall([20, 20], [220, 20], 12, [20, 20], [80, 20], 12)).toBe(false);
  });

  it("matches openings as the eval does", () => {
    expect(sameOpening([120, 20], 60, [130, 21], 58)).toBe(true);
    expect(sameOpening([120, 20], 30, [140, 20], 30)).toBe(false);
  });
});

describe("journal", () => {
  it("keeps the latest entry per observation and drops retracted ones", () => {
    const entries: JournalEntry[] = [
      wall("w1", [20, 20], [220, 20], "not real"),
      wall("w1", [20, 20], [220, 20], "real"),
      wall("w2", [220, 20], [220, 180], "real"),
      { ...base("w2"), op: "retract" },
    ];
    const s = standing(entries);
    expect(s.map((o) => [o.id, o.verdict])).toEqual([["w1", "real"]]);
  });

  it("round-trips through its file and refuses a bad line", () => {
    const entries = [wall("w1", [20, 20], [220, 20], "real")];
    const text = serializeJournal(header, entries);
    expect(parseJournal(text)).toEqual({ header, entries });
    expect(() => parseJournal(text + '{"op":"wall"}\n')).toThrow(/line 3/);
    expect(validateEntry({ ...base("o"), op: "opening", center: [1, 2], width: 30, kind: "hatch", verdict: "real" })).toContain(
      "opening kind must be one of swing, bifold, window, slider, garage, cased",
    );
  });
});

describe("review", () => {
  const drops = [
    { kind: "wall" as const, index: 2, fixtureShare: [0.9, 0.8] as const },
    { kind: "opening" as const, index: 1, reason: "wall dropped" as const, wall: 2 },
  ];

  it("lists what the extractor found, with the vote's drops and the owner's verdicts", () => {
    const obs = standing([wall("w1", [21, 20], [219, 20], "real")]);
    const items = reviewItems(extraction, drops, obs);
    expect(items.map((i) => [i.kind, i.index, i.owner])).toEqual([
      ["wall", 0, "confirmed"],
      ["wall", 1, "unreviewed"],
      ["wall", 2, "unreviewed"],
      ["opening", 0, "unreviewed"],
      ["opening", 1, "unreviewed"],
    ]);
    const phantom = items[2];
    expect(phantom?.pipeline).toEqual({ by: "vote", dropped: true, fixtureShare: [0.9, 0.8], reason: "both faces mostly fixture" });
  });

  it("builds a complete answer key once every line has a verdict", () => {
    const entries: JournalEntry[] = [
      wall("w1", [20, 20], [220, 20], "real"),
      wall("w2", [220, 20], [220, 180], "real"),
      wall("w3", [100, 100], [140, 100], "not real"),
      { ...base("o1"), op: "opening", center: [120, 20], width: 60, kind: "window", verdict: "real" },
      { ...base("o2"), op: "opening", center: [120, 100], width: 30, kind: "window", verdict: "not real" },
      // missed by the extractor: a bifold closet on the second wall
      { ...base("o3"), op: "opening", center: [220, 120], width: 40, kind: "bifold", panels: 2, verdict: "real" },
    ];
    const key = answerKey(sheet, reviewItems(extraction, drops, standing(entries)));
    expect(key.complete).toBe(true);
    expect(key.truth.walls).toHaveLength(2);
    expect(key.truth.junctions).toEqual([[220, 20]]);
    expect(key.truth.openings).toEqual([
      { kind: "window", wall: 0, center: [120, 20], a: [90, 20], b: [150, 20] },
      { kind: "bifold", wall: 1, center: [220, 120], a: [220, 100], b: [220, 140], panels: 2 },
    ]);
  });

  it("finds T junctions as well as corners", () => {
    const entries: JournalEntry[] = [
      wall("t1", [20, 200], [220, 200], "real"),
      wall("t2", [120, 200], [120, 290], "real"),
    ];
    const key = answerKey(sheet, reviewItems({ nodes: [], walls: [], openings: [] }, [], standing(entries)));
    expect(key.truth.junctions).toEqual([[120, 200]]);
  });

  it("is incomplete while anything is unreviewed", () => {
    const key = answerKey(sheet, reviewItems(extraction, drops, []));
    expect(key.complete).toBe(false);
    expect(key.unreviewed).toBe(5);
  });

  it("takes the owner's kind over the extractor's", () => {
    const obs = standing([{ ...base("o1"), op: "opening", center: [121, 20], width: 60, kind: "slider", verdict: "real" }]);
    const opening = reviewItems(extraction, [], obs).find((i) => i.kind === "opening" && i.index === 0);
    expect(opening?.kind === "opening" && opening.drawn).toBe("slider");
  });
});
