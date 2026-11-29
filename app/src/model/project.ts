/**
 * project.json, the building graph (docs/architecture.md). This is the contract every other part of the
 * app reads and writes, so it is versioned from the start: an old project always opens, migrated forward
 * by `migrate`, and nothing in `sources/` is ever rewritten.
 *
 * Lengths are meters, angles radians, times ISO 8601. Blueprint dimensions keep their exact text and
 * ticks alongside (decision 14).
 */

export const SCHEMA = "fort.project";
export const CURRENT_VERSION = 1;

export type Id = string;

/** Where an element's geometry came from, and how sure it is (decision 6). */
export interface Provenance {
  kind: "measured" | "photo" | "blueprint" | "inferred";
  /** The source it came from, when there is one. */
  source?: Id;
  /** 0 to 1. */
  confidence: number;
}

/** What a renovation does to an element. Only "existing" is used before renovation modeling. */
export type Phase = "existing" | "demolish" | "proposed";

interface Element {
  id: Id;
  provenance: Provenance;
  phase: Phase;
}

/** Something the owner supplied, kept as supplied under sources/. */
export interface Source {
  id: Id;
  kind: "blueprint" | "photo" | "tape" | "panel";
  /** Path inside the project folder, under sources/. Absent for typed-in tape readings. */
  path?: string;
  /** When it describes the house as of: a drawing's revision date, a photo's capture time (decision 15). */
  asOf?: string;
  label?: string;
}

export interface Site {
  /** Optional georeference of the site frame's origin. The frame itself is local, x east and y north. */
  origin?: { lat: number; lon: number };
  /** Rotation from the site frame to true north, radians. */
  northRotation: number;
}

export interface Structure {
  id: Id;
  name: string;
  kind: "house" | "garage" | "shed" | "deck" | "other";
}

/** An elevation slab, not a numbered floor (decision 10). */
export interface Level {
  id: Id;
  structure: Id;
  name: string;
  /** Finished floor elevation in the site frame. */
  elevation: number;
}

/** A point walls meet at, in the site frame's plan coordinates. */
export interface WallNode {
  id: Id;
  level: Id;
  x: number;
  y: number;
}

export interface Wall extends Element {
  level: Id;
  from: Id;
  to: Id;
  thickness: number;
  height: number;
  /** Bottom of the wall above the level's elevation; 0 for a full-height wall. */
  baseOffset: number;
}

export interface Opening extends Element {
  wall: Id;
  kind: "window" | "door" | "patio door" | "bifold" | "garage door" | "opening";
  /** Distance along the wall from its `from` node to the opening's center. */
  along: number;
  width: number;
  height: number;
  /** Bottom of the opening above the level's elevation. */
  sill: number;
}

/** Where a device is: on a wall face, or on a level's ceiling or floor (decision 5). */
export type Attachment =
  | { on: "wall"; wall: Id; face: "left" | "right"; along: number; height: number }
  | { on: "ceiling" | "floor"; level: Id; x: number; y: number };

export interface Device extends Element {
  kind: "outlet" | "switch" | "light" | "data" | "phone" | "coax" | "box" | "appliance";
  attach: Attachment;
  circuit?: Id;
  label?: string;
}

export interface Panel extends Element {
  /** A panel template id, such as a 40-space 200 A main panel. */
  template: string;
  attach: Attachment;
  label?: string;
}

export interface Breaker {
  id: Id;
  panel: Id;
  /** The spaces it occupies, 1-based, in the template's numbering. */
  spaces: number[];
  amps: number;
  kind: "standard" | "gfci" | "afci" | "dual" | "main";
  circuit?: Id;
}

export interface Circuit {
  id: Id;
  label: string;
}

/** A distance between two nodes, from a blueprint dimension or a tape reading (decisions 7, 14, 15). */
export interface DistanceConstraint {
  id: Id;
  kind: "distance";
  between: [Id, Id];
  meters: number;
  source: Id;
  /** The text as written on the drawing, and its exact length in 1/64 inch, for blueprint dimensions. */
  text?: string;
  ticks?: number;
  /** Standard deviation, meters. */
  sigma: number;
  /** Robust (heavy-tailed, switchable) for blueprint priors; tight for tape. */
  robust: boolean;
}

export type Constraint = DistanceConstraint;

export interface Project {
  schema: typeof SCHEMA;
  version: typeof CURRENT_VERSION;
  name: string;
  site: Site;
  sources: Source[];
  structures: Structure[];
  levels: Level[];
  nodes: WallNode[];
  walls: Wall[];
  openings: Opening[];
  devices: Device[];
  panels: Panel[];
  breakers: Breaker[];
  circuits: Circuit[];
  constraints: Constraint[];
}

/** A step from one version to the next. MIGRATIONS[n] turns version n into version n + 1. */
type Migration = (doc: Record<string, unknown>) => Record<string, unknown>;
const MIGRATIONS: Readonly<Record<number, Migration>> = {};

export type Loaded = { ok: true; project: Project } | { ok: false; errors: string[] };

/** Bring a parsed project.json up to the current version, then check it. */
export function migrate(raw: unknown): Loaded {
  if (!isObject(raw) || raw.schema !== SCHEMA) return { ok: false, errors: ["not a fort project"] };
  let doc: Record<string, unknown> = raw;
  let version = doc.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return { ok: false, errors: [`unknown version ${String(version)}`] };
  }
  if (version > CURRENT_VERSION) {
    return { ok: false, errors: [`made by a newer fort (version ${version}); this one reads up to ${CURRENT_VERSION}`] };
  }
  while (version < CURRENT_VERSION) {
    const step = MIGRATIONS[version];
    if (!step) return { ok: false, errors: [`no migration from version ${version}`] };
    doc = step(doc);
    version += 1;
    doc.version = version;
  }
  const errors = validate(doc);
  return errors.length ? { ok: false, errors } : { ok: true, project: doc as unknown as Project };
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

const COLLECTIONS = [
  "sources",
  "structures",
  "levels",
  "nodes",
  "walls",
  "openings",
  "devices",
  "panels",
  "breakers",
  "circuits",
  "constraints",
] as const;

/** Every problem with a current-version project: shape, unique ids, references that resolve, numbers in
 * range. Empty when it is sound. */
export function validate(doc: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (typeof doc.name !== "string") errors.push("name: missing");
  if (!isObject(doc.site) || typeof doc.site.northRotation !== "number") errors.push("site: missing northRotation");
  const ids = new Map<string, Set<string>>();
  const all = new Set<string>();
  for (const key of COLLECTIONS) {
    const list = doc[key];
    if (!Array.isArray(list)) {
      errors.push(`${key}: not a list`);
      ids.set(key, new Set());
      continue;
    }
    const set = new Set<string>();
    list.forEach((item, i) => {
      if (!isObject(item) || typeof item.id !== "string" || !item.id) {
        errors.push(`${key}[${i}]: missing id`);
        return;
      }
      if (all.has(item.id)) errors.push(`${key}[${i}]: duplicate id ${item.id}`);
      set.add(item.id);
      all.add(item.id);
    });
    ids.set(key, set);
  }
  if (errors.length) return errors;

  const has = (key: (typeof COLLECTIONS)[number], id: unknown) => typeof id === "string" && ids.get(key)!.has(id);
  const items = (key: (typeof COLLECTIONS)[number]) => doc[key] as Array<Record<string, unknown>>;
  const ref = (where: string, key: (typeof COLLECTIONS)[number], id: unknown, optional = false) => {
    if (optional && id === undefined) return;
    if (!has(key, id)) errors.push(`${where}: unknown ${key.replace(/s$/, "")} ${String(id)}`);
  };
  const finite = (where: string, ...values: unknown[]) => {
    if (values.some((v) => typeof v !== "number" || !Number.isFinite(v))) errors.push(`${where}: not a finite number`);
  };
  const element = (where: string, e: Record<string, unknown>) => {
    const p = e.provenance;
    if (!isObject(p) || typeof p.confidence !== "number" || p.confidence < 0 || p.confidence > 1) {
      errors.push(`${where}: provenance needs a confidence from 0 to 1`);
    } else {
      ref(`${where}.provenance`, "sources", p.source, true);
    }
    if (!["existing", "demolish", "proposed"].includes(e.phase as string)) errors.push(`${where}: unknown phase`);
  };
  const attachment = (where: string, a: unknown) => {
    if (!isObject(a)) return errors.push(`${where}: missing attachment`);
    if (a.on === "wall") {
      ref(where, "walls", a.wall);
      finite(where, a.along, a.height);
    } else if (a.on === "ceiling" || a.on === "floor") {
      ref(where, "levels", a.level);
      finite(where, a.x, a.y);
    } else errors.push(`${where}: unknown attachment`);
    return undefined;
  };

  items("levels").forEach((l) => (ref(`level ${l.id}`, "structures", l.structure), finite(`level ${l.id}`, l.elevation)));
  items("nodes").forEach((n) => (ref(`node ${n.id}`, "levels", n.level), finite(`node ${n.id}`, n.x, n.y)));
  items("walls").forEach((w) => {
    const where = `wall ${w.id}`;
    element(where, w);
    ref(where, "levels", w.level);
    ref(where, "nodes", w.from);
    ref(where, "nodes", w.to);
    if (w.from === w.to) errors.push(`${where}: starts and ends at the same node`);
    finite(where, w.thickness, w.height, w.baseOffset);
  });
  items("openings").forEach((o) => {
    element(`opening ${o.id}`, o);
    ref(`opening ${o.id}`, "walls", o.wall);
    finite(`opening ${o.id}`, o.along, o.width, o.height, o.sill);
  });
  items("devices").forEach((d) => {
    element(`device ${d.id}`, d);
    attachment(`device ${d.id}`, d.attach);
    ref(`device ${d.id}`, "circuits", d.circuit, true);
  });
  items("panels").forEach((p) => (element(`panel ${p.id}`, p), attachment(`panel ${p.id}`, p.attach)));
  const taken = new Map<string, string>();
  items("breakers").forEach((b) => {
    ref(`breaker ${b.id}`, "panels", b.panel);
    ref(`breaker ${b.id}`, "circuits", b.circuit, true);
    if (!Array.isArray(b.spaces) || b.spaces.length === 0) return errors.push(`breaker ${b.id}: no spaces`);
    for (const space of b.spaces) {
      const key = `${String(b.panel)}#${String(space)}`;
      const other = taken.get(key);
      if (other) errors.push(`breaker ${b.id}: space ${String(space)} is taken by breaker ${other}`);
      taken.set(key, String(b.id));
    }
    return undefined;
  });
  items("constraints").forEach((c) => {
    const where = `constraint ${c.id}`;
    const between = c.between;
    if (!Array.isArray(between) || between.length !== 2) errors.push(`${where}: needs two nodes`);
    else between.forEach((n) => ref(where, "nodes", n));
    ref(where, "sources", c.source);
    finite(where, c.meters, c.sigma);
    if (typeof c.sigma === "number" && c.sigma <= 0) errors.push(`${where}: sigma must be positive`);
  });
  return errors;
}
