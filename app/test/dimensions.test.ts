import { describe, expect, it } from "vitest";
import {
  TICKS_PER_FOOT,
  TICKS_PER_INCH,
  chainDiscrepancy,
  formatDimension,
  parseDimension,
  parseOpeningLabel,
  parseScale,
  parseSize,
  ticksToMeters,
} from "../src/blueprint/dimensions";

// Made-up values only (CLAUDE.md): none of these come from a real drawing.
const ft = (f: number, i = 0, num = 0, den = 1) => f * TICKS_PER_FOOT + i * TICKS_PER_INCH + (num * TICKS_PER_INCH) / den;

function value(text: string): number {
  const result = parseDimension(text);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe("parseDimension", () => {
  it.each([
    ["14'", ft(14)],
    ["3'-0\"", ft(3)],
    ["11'-5 3/8\"", ft(11, 5, 3, 8)],
    ["23'-7 7/16\"", ft(23, 7, 7, 16)],
    ["30\"", ft(0, 30)],
    ["5/8\"", ft(0, 0, 5, 8)],
    ["7 1/2\"", ft(0, 7, 1, 2)],
    ["8'-0 3/4\"", ft(8, 0, 3, 4)],
    ["6'-1/2\"", ft(6, 0, 1, 2)],
  ])("reads %s", (text, ticks) => {
    expect(value(text)).toBe(ticks);
  });

  it("accepts the marks OCR and typesetting produce: primes, curly quotes, en dashes, a dropped inch mark", () => {
    const expected = ft(11, 5, 3, 8);
    expect(value("11′–5 3/8″")).toBe(expected);
    expect(value("11’-5 3/8”")).toBe(expected);
    expect(value("11'-5 3/8")).toBe(expected);
    expect(value("11' 5 3/8\"")).toBe(expected);
    expect(value("11'-5 3 / 8\"")).toBe(expected);
  });

  it.each([
    ["12 inches after feet", "4'-12\""],
    ["a non-drafting fraction", "4'-6 1/3\""],
    ["an improper fraction", "4'-6 9/8\""],
    ["no units", "46"],
    ["words", "CLOSET"],
  ])("refuses %s", (_, text) => {
    expect(parseDimension(text).ok).toBe(false);
  });
});

describe("formatDimension", () => {
  it("writes lengths the way a drafter does, reducing fractions", () => {
    expect(formatDimension(ft(11, 5, 3, 8))).toBe("11'-5 3/8\"");
    expect(formatDimension(ft(3))).toBe("3'-0\"");
    expect(formatDimension(ft(0, 7, 1, 2))).toBe("7 1/2\"");
    expect(formatDimension(ft(2, 6, 8, 16))).toBe("2'-6 1/2\"");
  });

  it("round-trips through the parser", () => {
    for (const ticks of [ft(23, 7, 7, 16), ft(0, 0, 1, 64), ft(40), ft(1, 11, 63, 64)]) {
      expect(value(formatDimension(ticks))).toBe(ticks);
    }
  });
});

describe("chains", () => {
  it("close exactly when the parts sum to the total", () => {
    expect(chainDiscrepancy(ft(16), [ft(11, 5, 3, 8), ft(4, 6, 5, 8)])).toBe(0);
  });

  it("report a misread as the exact amount the chain misses by", () => {
    // OCR read 4'-6 5/8" as 4'-8 5/8": the chain is 2" long
    expect(chainDiscrepancy(ft(16), [ft(11, 5, 3, 8), ft(4, 8, 5, 8)])).toBe(ft(0, 2));
  });
});

describe("sizes, scales and opening labels", () => {
  it("reads a door size", () => {
    expect(parseSize("10'x7'")).toEqual({ ok: true, value: { width: ft(10), height: ft(7) } });
    expect(parseSize("3'-0\" X 6'-8\"")).toEqual({ ok: true, value: { width: ft(3), height: ft(6, 8) } });
  });

  it("reads a drawing scale as paper length per real length", () => {
    expect(parseScale("1/4\"=1'-0\"")).toEqual({ ok: true, value: 1 / 48 });
    expect(parseScale("1/8\" = 1'-0\"")).toEqual({ ok: true, value: 1 / 96 });
  });

  it.each([
    ["36\" WINDOW", ft(0, 36), "window"],
    ["96\" PATIO DOOR", ft(0, 96), "patio door"],
    ["30\" BI-FOLDING", ft(0, 30), "bifold"],
    ["24\" BIFOLD", ft(0, 24), "bifold"],
    ["2'-10\" DOOR", ft(2, 10), "door"],
  ])("reads the opening label %s", (text, width, kind) => {
    expect(parseOpeningLabel(text)).toEqual({ ok: true, value: { width, kind } });
  });

  it("converts to meters at the boundary", () => {
    expect(ticksToMeters(ft(0, 1))).toBeCloseTo(0.0254, 12);
    expect(ticksToMeters(ft(10))).toBeCloseTo(3.048, 12);
  });
});
