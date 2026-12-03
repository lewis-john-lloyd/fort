import { describe, expect, it } from "vitest";
import { assignOpenings, TYPICAL_HEIGHTS, wallPieces } from "../src/model3d/pieces.ts";

// A made-up plan at 2 px per inch: a 120 in wall along +x, 6 in thick, and a 60 in wall down from its end.
const ppi = 2;
const walls = [
  { a: [0, 0] as const, b: [240, 0] as const, t: 12 },
  { a: [240, 0] as const, b: [240, 120] as const, t: 12 },
];

describe("wall pieces", () => {
  it("extrudes a plain wall to the story height, past its ends by half its thickness", () => {
    const [p] = wallPieces([walls[0]!], [], ppi);
    expect(p).toMatchObject({ x: 60, z: 0, y0: 0, y1: TYPICAL_HEIGHTS.story, length: 126, thickness: 6, angle: 0, kind: "wall" });
  });

  it("cuts a door from the floor to its head", () => {
    const pieces = wallPieces([walls[0]!], [{ center: [120, 1], width: 72, kind: "swing" }], ppi);
    // left of the door, the header over it, right of the door
    expect(pieces.map((p) => [p.length, p.y0, p.y1])).toEqual([
      [45, 0, 97],
      [36, 80, 97],
      [45, 0, 97],
    ]);
  });

  it("leaves wall under and over a window, with glass between", () => {
    const pieces = wallPieces([walls[0]!], [{ center: [120, 0], width: 60, kind: "window" }], ppi);
    expect(pieces.filter((p) => p.kind === "wall").map((p) => [p.y0, p.y1])).toEqual([
      [0, 97],
      [0, 36],
      [80, 97],
      [0, 97],
    ]);
    const glass = pieces.find((p) => p.kind === "glass");
    expect(glass).toMatchObject({ y0: 36, y1: 80, length: 30, thickness: 2 });
  });

  it("puts an opening on the wall it sits in", () => {
    expect(assignOpenings(walls, [{ center: [241, 60], width: 20, kind: "window" }, { center: [500, 500], width: 20, kind: "swing" }])).toEqual([1, -1]);
  });

  it("refuses a reading without a scale", () => {
    expect(() => wallPieces(walls, [], 0)).toThrow(/scale/);
  });
});
