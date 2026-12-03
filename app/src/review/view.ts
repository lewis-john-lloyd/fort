/**
 * The sheet review screen (decision 24). The owner opens a plan photo and what the pipeline read from it,
 * then says for each wall and opening whether it is real, fixes kinds, and adds what was missed. Every
 * action appends to the journal; nothing the pipeline produced is edited. Files stay on this machine.
 *
 * Keys: y real, n not real, j / k next / previous unreviewed, w add a wall, o add an opening, u undo,
 * Escape cancel. Drag to pan, wheel to zoom.
 *
 * The page never writes HTML from data: every node is built with createElement and filled with
 * textContent (docs/safety.md).
 */
import type { Point, VoteDrop } from "../blueprint/rolevote.ts";
import type { ModelView } from "../model3d/view3d.ts";
import { TYPICAL_HEIGHTS, wallPieces } from "../model3d/pieces.ts";
import { sha256Hex } from "../models/manifest.ts";
import { readSheet } from "../native/reader.ts";
import {
  answerKey,
  DRAWN_KIND_LABELS,
  DRAWN_KINDS,
  type DrawnKind,
  type Extraction,
  isReal,
  type JournalEntry,
  type JournalHeader,
  type Observation,
  parseJournal,
  type ReviewItem,
  reviewItems,
  serializeJournal,
  type SheetId,
  standing,
} from "./sheetReview.ts";

const SVG = "http://www.w3.org/2000/svg";

/** An entry before the journal stamps it; Omit over each member of the union, not the union. */
type NewEntry = JournalEntry extends infer E ? (E extends JournalEntry ? Omit<E, "seq" | "at" | "session" | "by"> : never) : never;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

function download(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el("a", { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

interface State {
  sheet?: SheetId;
  imageUrl?: string;
  extraction?: Extraction;
  dropped: VoteDrop[];
  entries: JournalEntry[];
  session: string;
  selected: number;
  mode: "select" | "add-wall" | "add-opening";
  pending: Point[];
  newKind: DrawnKind;
  newThickness: number;
  items: ReviewItem[];
  /** The reading's scale, for the 3D view. */
  pxPerInch: number;
  model?: ModelView;
}

export function mountReview(root: HTMLElement): void {
  const st: State = {
    dropped: [],
    entries: [],
    session: crypto.randomUUID(),
    selected: -1,
    mode: "select",
    pending: [],
    newKind: "window",
    newThickness: 10,
    items: [],
    pxPerInch: 0,
  };

  // ---- layout
  const canvas = svg("svg", { class: "review-canvas", tabindex: 0 });
  const imageNode = svg("image", { x: 0, y: 0 });
  const layer = svg("g");
  const pendingLayer = svg("g");
  canvas.append(imageNode, layer, pendingLayer);

  const sheetInput = el("input", { type: "file", accept: "image/*" });
  const extractionInput = el("input", { type: "file", accept: ".json,application/json" });
  const modelPane = el("div", { className: "review-model" });
  const modelButton = el("button", { type: "button", textContent: "View in 3D" });
  modelButton.addEventListener("click", () => void toggleModel());
  const voteInput = el("input", { type: "file", accept: ".json,application/json" });
  const journalInput = el("input", { type: "file", accept: ".jsonl,.json,text/plain" });
  const message = el("p", { className: "review-message" });
  const progress = el("p", { className: "review-progress" });
  const detail = el("section", { className: "review-detail" });
  const kindSelect = el("select");
  for (const k of DRAWN_KINDS) kindSelect.append(el("option", { value: k, textContent: DRAWN_KIND_LABELS[k] }));
  const thickness = el("input", { type: "number", min: "1", step: "0.5", value: "10" });

  const button = (label: string, key: string, action: () => void) => {
    const b = el("button", { type: "button", textContent: label, title: `Key: ${key}` });
    b.addEventListener("click", () => {
      action();
      canvas.focus();
    });
    return b;
  };

  const panel = el(
    "aside",
    { className: "review-panel" },
    el("h1", { textContent: "Review a plan sheet" }),
    el(
      "p",
      { className: "review-help" },
      "Say whether each line the app read is real. Your answers are kept as your own observations, so running the reader again never undoes them. Files stay on this computer.",
    ),
    el("label", {}, "Sheet photo (read when opened) ", sheetInput),
    el("label", {}, "A saved reading instead (optional) ", extractionInput),
    el("label", {}, "Role vote (optional) ", voteInput),
    el("label", {}, "Earlier review (optional) ", journalInput),
    message,
    progress,
    el("div", { className: "review-actions" }, modelButton),
    el(
      "div",
      { className: "review-actions" },
      button("Real", "y", () => verdict("real")),
      button("Not real", "n", () => verdict("not real")),
      button("Previous", "k", () => step(-1)),
      button("Next unreviewed", "j", () => step(1)),
      button("Undo", "u", undo),
    ),
    el(
      "div",
      { className: "review-actions" },
      button("Add wall", "w", () => setMode("add-wall")),
      button("Add opening", "o", () => setMode("add-opening")),
    ),
    el("label", {}, "Kind for openings ", kindSelect),
    el("label", {}, "Thickness for new walls, px ", thickness),
    detail,
    el(
      "div",
      { className: "review-actions" },
      button("Save review", "-", saveJournal),
      button("Download answer key", "-", saveKey),
    ),
    el(
      "ul",
      { className: "review-legend" },
      el("li", { className: "unreviewed", textContent: "Not reviewed yet" }),
      el("li", { className: "confirmed", textContent: "Real (your word)" }),
      el("li", { className: "rejected", textContent: "Not real (your word)" }),
      el("li", { className: "dropped", textContent: "Dropped by the role vote" }),
      el("li", { className: "added", textContent: "Added by you" }),
    ),
  );
  const layout = el("div", { className: "review" }, canvas, modelPane, panel);
  root.replaceChildren(layout);

  // ---- loading

  const say = (text: string) => {
    message.textContent = text;
  };

  async function readJson(input: HTMLInputElement): Promise<unknown> {
    const f = input.files?.[0];
    return f ? JSON.parse(await f.text()) : undefined;
  }

  sheetInput.addEventListener("change", async () => {
    const f = sheetInput.files?.[0];
    if (!f) return;
    const bytes = new Uint8Array(await f.arrayBuffer());
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.src = url;
    await img.decode();
    if (st.imageUrl) URL.revokeObjectURL(st.imageUrl);
    st.imageUrl = url;
    st.sheet = { name: f.name, sha256: await sha256Hex(bytes), width: img.naturalWidth, height: img.naturalHeight };
    imageNode.setAttribute("href", url);
    imageNode.setAttribute("width", String(img.naturalWidth));
    imageNode.setAttribute("height", String(img.naturalHeight));
    view = { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
    applyView();
    st.entries = restore(st.sheet.sha256);
    const earlier = st.entries.length ? ` Picked up ${st.entries.length} earlier answers for this sheet on this computer.` : "";
    refresh();
    if (st.extraction) return say(earlier.trim());
    say(`Reading the sheet; a large photo takes several seconds.${earlier}`);
    try {
      const { reading, seconds } = await readSheet(f);
      setExtraction(reading);
      say(`Read ${reading.walls.length} walls and ${reading.openings.length} openings in ${seconds.toFixed(1)} s.${earlier}`);
    } catch (e) {
      say(`The sheet could not be read: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  function setExtraction(x: Extraction & { px_per_inch?: number }): void {
    if (!Array.isArray(x?.nodes) || !Array.isArray(x?.walls) || !Array.isArray(x?.openings)) throw new Error("no nodes, walls and openings");
    st.extraction = x;
    st.pxPerInch = typeof x.px_per_inch === "number" ? x.px_per_inch : 0;
    const ts = x.walls.map((w) => w.t).sort((a, b) => a - b);
    if (ts.length) thickness.value = String(Math.round((ts[ts.length >> 1] as number) * 2) / 2);
    st.newThickness = Number(thickness.value);
    st.selected = -1;
    refresh();
    // start on the whole drawing; j steps to the first line to review
    if (x.nodes.length) frame(x.nodes, 200);
  }

  /** Swap the sheet for a 3D model of what is real so far, and back. */
  async function toggleModel(): Promise<void> {
    if (st.model) {
      st.model.dispose();
      delete st.model;
      layout.classList.remove("show-model");
      modelButton.textContent = "View in 3D";
      canvas.focus();
      return;
    }
    if (!st.extraction) return say("Open a sheet first.");
    const real = st.items.filter(isReal);
    try {
      const pieces = wallPieces(
        real.flatMap((i) => (i.kind === "wall" ? [{ a: i.a, b: i.b, t: i.t }] : [])),
        real.flatMap((i) => (i.kind === "opening" ? [{ center: i.center, width: i.width, kind: i.drawn }] : [])),
        st.pxPerInch,
      );
      layout.classList.add("show-model");
      modelButton.textContent = "Back to the sheet";
      const { mountModelView } = await import("../model3d/view3d.ts");
      // if WebGPU gives out, draw again with WebGL 2 rather than leave a blank pane
      const mount = async (forceWebGL?: boolean): Promise<void> => {
        st.model = await mountModelView(modelPane, pieces, {
          forceWebGL,
          onLost: () => {
            if (forceWebGL) return say("The GPU stopped responding; the 3D view closed.");
            // give the GPU process a moment to come back before asking it for WebGL
            setTimeout(() => {
              mount(true).then(
                () => say("WebGPU stopped responding here, so the 3D view is drawn with WebGL 2 instead."),
                (e: unknown) => say(`The 3D view could not open: ${e instanceof Error ? e.message : String(e)}`),
              );
            }, 1000);
          },
        });
      };
      await mount(location.search.includes("webgl") ? true : undefined);
      const h = TYPICAL_HEIGHTS;
      say(
        `Showing what you marked real and what you have not reviewed yet. Heights are typical, not measured: ` +
          `${Math.floor(h.story / 12)} ft ${h.story % 12} in ceilings, ${Math.floor(h.doorHead / 12)} ft ${h.doorHead % 12} in doors, ` +
          `${h.windowSill / 12} ft sills. Drag to turn, wheel to zoom, right-drag to slide.`,
      );
    } catch (e) {
      layout.classList.remove("show-model");
      modelButton.textContent = "View in 3D";
      say(`The 3D view could not open: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  extractionInput.addEventListener("change", async () => {
    try {
      setExtraction((await readJson(extractionInput)) as Extraction);
    } catch (e) {
      say(`That file is not the extractor's output: ${String(e)}`);
    }
  });

  voteInput.addEventListener("change", async () => {
    try {
      const v = (await readJson(voteInput)) as { dropped?: VoteDrop[] };
      if (!Array.isArray(v?.dropped)) throw new Error("no dropped list");
      st.dropped = v.dropped;
      refresh();
    } catch (e) {
      say(`That file is not a role vote: ${String(e)}`);
    }
  });

  journalInput.addEventListener("change", async () => {
    const f = journalInput.files?.[0];
    if (!f) return;
    try {
      const { header, entries } = parseJournal(await f.text());
      if (st.sheet && header.sheet.sha256 !== st.sheet.sha256) {
        say(`That review is for ${header.sheet.name}, a different photo. It was not loaded.`);
        return;
      }
      // merge: entries already here stay, the file's are added after them in their own order
      const have = new Set(st.entries.map((e) => JSON.stringify({ ...e, seq: 0 })));
      let seq = Math.max(0, ...st.entries.map((e) => e.seq));
      for (const e of entries) {
        if (!have.has(JSON.stringify({ ...e, seq: 0 }))) st.entries.push({ ...e, seq: ++seq });
      }
      say(`Loaded ${entries.length} answers.`);
      persist();
      refresh();
    } catch (e) {
      say(`That review could not be read: ${String(e)}`);
    }
  });

  // ---- the journal

  const storageKey = (sha: string) => `fort.review.${sha}`;

  function restore(sha: string): JournalEntry[] {
    try {
      const text = localStorage.getItem(storageKey(sha));
      return text ? parseJournal(text).entries : [];
    } catch {
      return [];
    }
  }

  function persist(): void {
    if (!st.sheet) return;
    try {
      localStorage.setItem(storageKey(st.sheet.sha256), serializeJournal(header(), st.entries));
    } catch {
      // storage can be full or blocked; the Save button still works
    }
  }

  const header = (): JournalHeader => ({ type: "fort-sheet-review", v: 1, sheet: st.sheet as SheetId });

  function append(e: NewEntry): void {
    const seq = Math.max(0, ...st.entries.map((x) => x.seq)) + 1;
    st.entries.push({ ...e, seq, at: new Date().toISOString(), session: st.session, by: "owner" } as JournalEntry);
    persist();
    refresh();
  }

  function observe(item: ReviewItem, verdict: "real" | "not real", kind?: DrawnKind, panels?: number): void {
    const id = item.observation?.id ?? crypto.randomUUID();
    if (item.kind === "wall") {
      append({ op: "wall", id, a: item.a, b: item.b, t: item.t, verdict });
    } else {
      const k = kind ?? ((DRAWN_KINDS as readonly string[]).includes(item.drawn) ? (item.drawn as DrawnKind) : st.newKind);
      const p = panels ?? item.panels;
      append({ op: "opening", id, center: item.center, width: item.width, kind: k, ...(p !== undefined ? { panels: p } : {}), verdict });
    }
  }

  function verdict(v: "real" | "not real"): void {
    const item = st.items[st.selected];
    if (!item) return step(1);
    observe(item, v);
    step(1);
  }

  /** Undo this sitting's last answer: put back what stood before it, or retract it. Append-only. */
  function undo(): void {
    const mine = st.entries.filter((e) => e.session === st.session && e.op !== "retract");
    const last = mine[mine.length - 1];
    if (!last) return;
    const before = st.entries.filter((e) => e.id === last.id && e.seq < last.seq);
    const prior = before[before.length - 1];
    if (prior && prior.op !== "retract") {
      const { seq: _s, at: _a, session: _x, by: _b, ...rest } = prior;
      append(rest);
    } else {
      append({ op: "retract", id: last.id });
    }
    say("Undone.");
  }

  function saveJournal(): void {
    if (!st.sheet) return say("Open the sheet photo first.");
    download(`${st.sheet.name.replace(/\.[^.]+$/, "")}.review.jsonl`, serializeJournal(header(), st.entries), "application/jsonl");
  }

  function saveKey(): void {
    if (!st.sheet || !st.extraction) return say("Open the sheet photo and what was read first.");
    const key = answerKey(st.sheet, st.items);
    if (!key.complete) say(`${key.unreviewed} lines are not reviewed yet; the key is marked incomplete and is not an eval case until they are.`);
    const out = { [st.sheet.name]: { ...key.truth, fixtures: [], review: { complete: key.complete, unreviewed: key.unreviewed, sheet: key.sheet } } };
    download(`${st.sheet.name.replace(/\.[^.]+$/, "")}.truth.json`, JSON.stringify(out, null, 1), "application/json");
  }

  // ---- selection and adding

  function step(dir: 1 | -1): void {
    const n = st.items.length;
    if (!n) return;
    for (let k = 1; k <= n; k++) {
      const i = (((st.selected < 0 ? (dir > 0 ? -1 : 0) : st.selected) + dir * k) % n + n) % n;
      if (dir < 0 || st.items[i]?.owner === "unreviewed") {
        select(i);
        return;
      }
    }
    say("Everything has your answer. Download the answer key when you are ready.");
  }

  function select(i: number): void {
    st.selected = i;
    const item = st.items[i];
    if (item?.kind === "opening" && (DRAWN_KINDS as readonly string[]).includes(item.drawn)) kindSelect.value = item.drawn;
    refresh();
    if (!item) return;
    // frame the item with room around it, so its neighbors show what it is
    const pts: Point[] = item.kind === "wall" ? [item.a, item.b] : [item.center];
    const span = item.kind === "wall" ? Math.hypot(item.b[0] - item.a[0], item.b[1] - item.a[1]) : item.width;
    frame(pts, Math.max(span * 2.5, 400));
  }

  function setMode(m: State["mode"]): void {
    st.mode = st.mode === m ? "select" : m;
    st.pending = [];
    say(st.mode === "add-wall" ? "Click the wall's two ends, on its centerline." : st.mode === "add-opening" ? "Click the opening's two jambs." : "");
    refresh();
  }

  kindSelect.addEventListener("change", () => {
    st.newKind = kindSelect.value as DrawnKind;
    const item = st.items[st.selected];
    // changing a selected opening's kind is a correction, recorded as the owner's word
    if (item?.kind === "opening" && st.mode === "select") observe(item, "real", st.newKind);
  });
  thickness.addEventListener("change", () => {
    st.newThickness = Math.max(1, Number(thickness.value) || 10);
  });

  function addPoint(p: Point): void {
    st.pending.push(p);
    if (st.pending.length < 2) return refresh();
    const [a, b] = st.pending as [Point, Point];
    if (st.mode === "add-wall") {
      append({ op: "wall", id: crypto.randomUUID(), a, b, t: st.newThickness, verdict: "real" });
    } else {
      const center: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      append({ op: "opening", id: crypto.randomUUID(), center, width: Math.hypot(b[0] - a[0], b[1] - a[1]), kind: st.newKind, verdict: "real" });
    }
    st.pending = [];
    st.mode = "select";
    say("Added.");
    refresh();
  }

  // ---- drawing

  function refresh(): void {
    st.items = st.extraction ? reviewItems(st.extraction, st.dropped, standing(st.entries)) : [];
    if (st.selected >= st.items.length) st.selected = -1;
    draw();
    describe();
    const left = st.items.filter((i) => i.owner === "unreviewed").length;
    progress.textContent = st.items.length ? `${st.items.length - left} of ${st.items.length} answered; ${left} to go.` : "";
  }

  function stateClass(item: ReviewItem): string {
    if (item.owner !== "unreviewed") return item.owner;
    return item.pipeline?.by === "vote" ? "dropped" : "unreviewed";
  }

  /** The direction of the extracted wall an opening sits on, or of the nearest one for an added opening. */
  function wallDirection(item: Extract<ReviewItem, { kind: "opening" }>): readonly [number, number] {
    const x = st.extraction;
    if (!x) return [1, 0];
    let best = x.walls[item.wall];
    if (!best) {
      let bestOff = Infinity;
      for (const w of x.walls) {
        const a = x.nodes[w.a] as Point;
        const b = x.nodes[w.b] as Point;
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const s = ((item.center[0] - a[0]) * (b[0] - a[0]) + (item.center[1] - a[1]) * (b[1] - a[1])) / (L * L);
        const off = Math.abs((item.center[0] - a[0]) * (b[1] - a[1]) - (item.center[1] - a[1]) * (b[0] - a[0])) / L;
        if (s >= 0 && s <= 1 && off < bestOff) {
          bestOff = off;
          best = w;
        }
      }
    }
    if (!best) return [1, 0];
    const a = x.nodes[best.a] as Point;
    const b = x.nodes[best.b] as Point;
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  }

  function draw(): void {
    const walls: SVGElement[] = [];
    const openings: SVGElement[] = [];
    st.items.forEach((item, i) => {
      let a: Point;
      let b: Point;
      let width: number;
      if (item.kind === "wall") {
        [a, b, width] = [item.a, item.b, Math.max(item.t, 2)];
      } else {
        const u = wallDirection(item);
        const h = item.width / 2;
        a = [item.center[0] - u[0] * h, item.center[1] - u[1] * h];
        b = [item.center[0] + u[0] * h, item.center[1] + u[1] * h];
        width = Math.max((st.extraction?.walls[item.wall]?.t ?? st.newThickness) * 1.4, 4);
      }
      const cls = `${item.kind} ${stateClass(item)}${i === st.selected ? " selected" : ""}`;
      const line = svg("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: cls, "stroke-width": width });
      const hit = svg("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: "hit", "stroke-width": Math.max(width, 14) });
      hit.addEventListener("click", (ev) => {
        if (st.mode !== "select") return;
        ev.stopPropagation();
        select(i);
      });
      const group = item.kind === "wall" ? walls : openings;
      if (i === st.selected) group.push(svg("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: "halo", "stroke-width": width + 10 }));
      group.push(line, hit);
    });
    // openings above walls, so they can be picked
    layer.replaceChildren(...walls, ...openings);
    pendingLayer.replaceChildren(...st.pending.map(([x, y]) => svg("circle", { cx: x, cy: y, r: 5, class: "pending" })));
    canvas.classList.toggle("adding", st.mode !== "select");
  }

  function describe(): void {
    const item = st.items[st.selected];
    if (!item) {
      detail.replaceChildren(el("p", { textContent: st.items.length ? "Nothing selected. Press j for the next unreviewed line." : "" }));
      return;
    }
    const what =
      item.kind === "wall"
        ? `Wall, ${Math.round(Math.hypot(item.b[0] - item.a[0], item.b[1] - item.a[1]))} px long, ${item.t.toFixed(1)} px thick`
        : `${DRAWN_KIND_LABELS[item.drawn as DrawnKind] ?? item.drawn}, ${Math.round(item.width)} px wide${item.panels ? `, ${item.panels} leaves` : ""}`;
    const evidence: string[] = [];
    if (item.pipeline === null) evidence.push("Added by you; the reader did not find it.");
    else {
      evidence.push(
        item.kind === "wall"
          ? "Found by the wall reader: two parallel lines a wall's thickness apart."
          : `Found by the wall reader as a ${(DRAWN_KIND_LABELS[item.drawn as DrawnKind] ?? item.drawn).toLowerCase()}.`,
      );
      if (item.pipeline.by === "vote") {
        const shares = item.pipeline.fixtureShare.length ? ` (${item.pipeline.fixtureShare.map(pct).join(" and ")} fixture ink)` : "";
        evidence.push(`Dropped by the role vote: ${item.pipeline.reason}${shares}.`);
      }
    }
    const history = item.observation ? st.entries.filter((e) => e.id === item.observation?.id) : [];
    const panels = el("input", { type: "number", min: "1", max: "8", step: "1", value: item.kind === "opening" && item.panels ? String(item.panels) : "" });
    panels.addEventListener("change", () => {
      const n = Number(panels.value);
      if (item.kind === "opening" && Number.isInteger(n) && n >= 1 && n <= 8) observe(item, "real", undefined, n);
    });
    detail.replaceChildren(
      el("h2", { textContent: what }),
      el("ul", {}, ...evidence.map((t) => el("li", { textContent: t }))),
      ...(item.kind === "opening" ? [el("label", {}, "Leaves (panels) ", panels)] : []),
      el("p", { textContent: item.owner === "unreviewed" ? "Your answer: none yet." : `Your answer: ${answerText(item.observation)}.` }),
      ...(history.length > 1
        ? [el("details", {}, el("summary", { textContent: "History" }), el("ol", {}, ...history.map((e) => el("li", { textContent: historyText(e) }))))]
        : []),
    );
  }

  const answerText = (o?: Observation) => (o ? `${o.verdict}${o.op === "opening" ? `, ${DRAWN_KIND_LABELS[o.kind]}` : ""}` : "none");
  const historyText = (e: JournalEntry) =>
    `${new Date(e.at).toLocaleString()}: ${e.op === "retract" ? "taken back" : answerText(e as Observation)}`;

  // ---- pan and zoom

  let view = { x: 0, y: 0, w: 1000, h: 1000 };
  function applyView(): void {
    canvas.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
  }
  function toSheet(ev: MouseEvent): Point {
    const m = canvas.getScreenCTM()?.inverse();
    if (!m) return [0, 0];
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m);
    return [p.x, p.y];
  }
  /** Fit points in view, with at least `minSpan` sheet pixels across, at the canvas's aspect. */
  function frame(pts: readonly Point[], minSpan: number): void {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const aspect = canvas.clientHeight / Math.max(1, canvas.clientWidth) || 1;
    let w = Math.max(Math.max(...xs) - Math.min(...xs), minSpan);
    let h = Math.max(Math.max(...ys) - Math.min(...ys), minSpan * aspect);
    if (h / w > aspect) w = h / aspect;
    else h = w * aspect;
    view = { x: cx - w / 2, y: cy - h / 2, w, h };
    applyView();
  }
  canvas.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      const [px, py] = toSheet(ev);
      const f = Math.exp(ev.deltaY * 0.0015);
      view = { x: px - (px - view.x) * f, y: py - (py - view.y) * f, w: view.w * f, h: view.h * f };
      applyView();
    },
    { passive: false },
  );
  let drag: { x: number; y: number; vx: number; vy: number; moved: boolean } | null = null;
  canvas.addEventListener("pointerdown", (ev) => {
    drag = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y, moved: false };
  });
  canvas.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    const dx = ev.clientX - drag.x;
    const dy = ev.clientY - drag.y;
    if (Math.hypot(dx, dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    const scale = view.w / canvas.clientWidth;
    view.x = drag.vx - dx * scale;
    view.y = drag.vy - dy * scale;
    applyView();
  });
  canvas.addEventListener("pointerup", (ev) => {
    const wasDrag = drag?.moved;
    drag = null;
    if (!wasDrag && st.mode !== "select") addPoint(toSheet(ev));
  });

  canvas.addEventListener("keydown", (ev) => {
    const keys: Record<string, () => void> = {
      y: () => verdict("real"),
      n: () => verdict("not real"),
      j: () => step(1),
      k: () => step(-1),
      w: () => setMode("add-wall"),
      o: () => setMode("add-opening"),
      u: undo,
      Escape: () => setMode("select"),
    };
    const f = keys[ev.key];
    if (f) {
      ev.preventDefault();
      f();
    }
  });

  refresh();
}
