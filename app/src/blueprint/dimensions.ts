/**
 * Architectural dimension strings, as drafted on imperial blueprints, read exactly.
 *
 * A length is held as an integer count of ticks, 1/64 inch each, so the parts of a dimension chain sum
 * exactly and a chain that doesn't close is a real discrepancy, not floating-point noise (decision 14).
 * The model converts to meters only at the boundary.
 */

/** Ticks per inch: lengths are exact multiples of 1/64 inch. */
export const TICKS_PER_INCH = 64;
export const TICKS_PER_FOOT = 12 * TICKS_PER_INCH;
export const METERS_PER_INCH = 0.0254;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Fold the characters OCR and typesetting produce into plain ASCII: primes, curly quotes, dashes. */
export function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[′’‘´`]/g, "'")
    .replace(/[″“”]|''/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

// feet, then optional inches with an optional fraction; or inches alone; or a fraction alone
const FEET_INCHES =
  /^(\d+)\s*'(?:\s*-?\s*(?:(\d+)(?:\s+(\d+)\s*\/\s*(\d+))?|(\d+)\s*\/\s*(\d+))\s*"?)?$/;
const INCHES = /^(?:(\d+)(?:\s+(\d+)\s*\/\s*(\d+))?|(\d+)\s*\/\s*(\d+))\s*"$/;

function fractionTicks(numerator: string | undefined, denominator: string | undefined): ParseResult<number> {
  if (numerator === undefined || denominator === undefined) return { ok: true, value: 0 };
  const n = Number(numerator);
  const d = Number(denominator);
  if (d < 2 || d > TICKS_PER_INCH || (d & (d - 1)) !== 0) return { ok: false, error: `fraction /${d} is not a drafting fraction` };
  if (n <= 0 || n >= d) return { ok: false, error: `fraction ${n}/${d} is not a proper fraction` };
  return { ok: true, value: (n * TICKS_PER_INCH) / d };
}

/**
 * Parse one dimension, such as `14'`, `3'-0"`, `11'-5 3/8"`, `6'-0 1/4"`, `30"` or `5/8"`. The closing
 * inch mark may be missing after feet (`4'-6 5/8`), since OCR drops it often. Inches after feet must be
 * under 12.
 */
export function parseDimension(raw: string): ParseResult<number> {
  const text = normalize(raw);
  const fi = FEET_INCHES.exec(text);
  if (fi) {
    const [, feet = "0", inches, num, den, loneNum, loneDen] = fi;
    if (inches !== undefined && Number(inches) >= 12) return { ok: false, error: `${inches} inches after feet` };
    const fraction = fractionTicks(num ?? loneNum, den ?? loneDen);
    if (!fraction.ok) return fraction;
    return { ok: true, value: Number(feet) * TICKS_PER_FOOT + Number(inches ?? 0) * TICKS_PER_INCH + fraction.value };
  }
  const i = INCHES.exec(text);
  if (i) {
    const [, inches, num, den, loneNum, loneDen] = i;
    const fraction = fractionTicks(num ?? loneNum, den ?? loneDen);
    if (!fraction.ok) return fraction;
    return { ok: true, value: Number(inches ?? 0) * TICKS_PER_INCH + fraction.value };
  }
  return { ok: false, error: `not a dimension: ${JSON.stringify(raw)}` };
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** Write ticks the way a drafter would: `11'-5 3/8"`, `3'-0"`, and under a foot `7 1/2"`. */
export function formatDimension(ticks: number): string {
  const sign = ticks < 0 ? "-" : "";
  let rest = Math.abs(Math.round(ticks));
  const feet = Math.floor(rest / TICKS_PER_FOOT);
  rest -= feet * TICKS_PER_FOOT;
  const inches = Math.floor(rest / TICKS_PER_INCH);
  const fraction = rest - inches * TICKS_PER_INCH;
  const g = fraction ? gcd(fraction, TICKS_PER_INCH) : 1;
  const frac = fraction ? ` ${fraction / g}/${TICKS_PER_INCH / g}` : "";
  if (feet === 0) return `${sign}${inches}${frac}"`;
  return `${sign}${feet}'-${inches}${frac}"`;
}

export function ticksToMeters(ticks: number): number {
  return (ticks / TICKS_PER_INCH) * METERS_PER_INCH;
}

/** A size written as width by height, such as a door's `9'x8'` or `3'-0" x 6'-8"`. */
export function parseSize(raw: string): ParseResult<{ width: number; height: number }> {
  const parts = normalize(raw).split(/\s*[xX×]\s*/);
  if (parts.length !== 2) return { ok: false, error: `not a size: ${JSON.stringify(raw)}` };
  const width = parseDimension(parts[0] ?? "");
  const height = parseDimension(parts[1] ?? "");
  if (!width.ok) return width;
  if (!height.ok) return height;
  return { ok: true, value: { width: width.value, height: height.value } };
}

/** A drawing scale such as `1/4"=1'-0"`, as paper length per real length. */
export function parseScale(raw: string): ParseResult<number> {
  const [paper, real, ...extra] = normalize(raw).split(/\s*=\s*/);
  if (extra.length || paper === undefined || real === undefined) return { ok: false, error: `not a scale: ${JSON.stringify(raw)}` };
  const p = parseDimension(paper);
  const r = parseDimension(real);
  if (!p.ok) return p;
  if (!r.ok) return r;
  if (r.value === 0) return { ok: false, error: "scale with a zero real length" };
  return { ok: true, value: p.value / r.value };
}

export type OpeningKind = "window" | "door" | "patio door" | "bifold" | "garage door";

/** An opening label such as `30" WINDOW`, `72" PATIO DOOR` or `72" BI-FOLDING`: its width and kind. */
export function parseOpeningLabel(raw: string): ParseResult<{ width: number; kind: OpeningKind }> {
  const text = normalize(raw).toUpperCase();
  const match = /^(.*?")\s*(.+)$/.exec(text);
  if (!match) return { ok: false, error: `not an opening label: ${JSON.stringify(raw)}` };
  const [, size = "", label = ""] = match;
  const width = parseDimension(size);
  if (!width.ok) return width;
  const kind: OpeningKind | undefined = /PATIO/.test(label)
    ? "patio door"
    : /BI-?\s?FOLD/.test(label)
      ? "bifold"
      : /WINDOW/.test(label)
        ? "window"
        : /DOOR/.test(label)
          ? "door"
          : undefined;
  if (!kind) return { ok: false, error: `unknown opening: ${JSON.stringify(raw)}` };
  return { ok: true, value: { width: width.value, kind } };
}

/** How far a chain's parts miss its total, in ticks: zero when the chain closes. */
export function chainDiscrepancy(total: number, parts: readonly number[]): number {
  return parts.reduce((sum, part) => sum + part, 0) - total;
}
