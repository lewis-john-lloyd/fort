import { describe, expect, it } from "vitest";
import { CURRENT_VERSION, heightAt, migrate } from "../src/model/project";
import example from "../../tests/fixtures/example-house/project.json";

// A deep copy each time, so a test can break it freely; typed loosely on purpose
const fixture = (): any => structuredClone(example);

function errors(doc: unknown): string[] {
  const loaded = migrate(doc);
  return loaded.ok ? [] : loaded.errors;
}

describe("project.json", () => {
  it("loads the made-up Example House", () => {
    const loaded = migrate(fixture());
    expect(loaded.ok && loaded.project.walls.length).toBe(4);
  });

  it("refuses a file that isn't a fort project, or one from a newer fort", () => {
    expect(errors({ schema: "something.else", version: 1 })).toEqual(["not a fort project"]);
    expect(errors({ ...fixture(), version: CURRENT_VERSION + 1 })[0]).toMatch(/newer fort/);
    expect(errors({ ...fixture(), version: 0 })[0]).toMatch(/unknown version/);
  });

  it("finds references that don't resolve", () => {
    const doc = fixture();
    doc.walls[0].to = "n-missing";
    doc.devices[0].circuit = "c-missing";
    expect(errors(doc)).toEqual(["wall w-south: unknown node n-missing", "device d-outlet-1: unknown circuit c-missing"]);
  });

  it("finds duplicate ids across collections", () => {
    const doc = fixture();
    doc.circuits[0].id = "w-south";
    expect(errors(doc)).toContain("circuits[0]: duplicate id w-south");
  });

  it("finds two breakers in one space", () => {
    const doc = fixture();
    doc.breakers[2].spaces = [5];
    expect(errors(doc)).toEqual(["breaker b-bedroom: space 5 is taken by breaker b-counter"]);
  });

  it("checks provenance, phase and numbers", () => {
    const doc = fixture();
    doc.walls[1].provenance.confidence = 1.5;
    doc.openings[0].phase = "imagined";
    doc.nodes[0].x = "far";
    doc.constraints[0].sigma = 0;
    expect(errors(doc)).toEqual([
      "node n-sw: not a finite number",
      "wall w-east: provenance needs a confidence from 0 to 1",
      "opening o-door: unknown phase",
      "constraint k-south: sigma must be positive",
    ]);
  });

  it("checks an opening's kind and panel count", () => {
    const doc = fixture();
    doc.openings[0].kind = "bifold";
    doc.openings[0].panels = 1;
    expect(errors(doc)).toEqual([]);
    doc.openings[0].panels = 2.5;
    doc.openings[1].kind = "porthole";
    expect(errors(doc)).toEqual([
      "opening o-door: panels must be a whole number from 1 to 8",
      "opening o-window: unknown kind",
    ]);
  });

  it("brings a version 1 project up to date: its walls are one layer", () => {
    const doc = fixture();
    doc.version = 1;
    doc.walls[2].thickness = 0.15;
    delete doc.walls[2].layers;
    const loaded = migrate(doc);
    expect(loaded.ok && loaded.project.version).toBe(CURRENT_VERSION);
    expect(loaded.ok && loaded.project.walls.every((w) => w.layers === undefined)).toBe(true);
  });

  it("checks wall layers", () => {
    const doc = fixture();
    const [inner, outer] = doc.walls[2].layers;
    inner.thickness = 0.12; // no longer adds up
    outer.parts[1].top = [{ along: 0, height: 0.5 }]; // under the concrete at the start
    doc.walls[3].layers = [{ thickness: 0.15, parts: [{ material: "steel" }, { material: "framed" }] }];
    expect(errors(doc)).toEqual([
      "wall w-north layer 1 part 1: top below the part under it",
      "wall w-north: layers add up to 0.320 m, not the wall's 0.3 m",
      "wall w-west layer 0 part 0: unknown material",
      "wall w-west layer 0 part 0: needs a top, with parts above it",
    ]);
    const order = fixture();
    order.walls[2].layers[1].parts[0].top[2].along = 3;
    order.walls[2].layers[1].parts[0].top[3].height = 3;
    expect(errors(order)).toEqual(["wall w-north layer 1 part 0 top: profile points out of order"]);
    const high = fixture();
    high.walls[2].layers[1].parts[0].top[0].height = 3;
    expect(errors(high)).toEqual(["wall w-north layer 1 part 0 top: height outside the wall"]);
  });
});

describe("heightAt", () => {
  const steps = [
    { along: 0, height: 1.2 },
    { along: 4, height: 1.2 },
    { along: 4, height: 0.6 },
    { along: 8, height: 0.4 },
  ];
  it("holds level beyond the ends, slopes between points and steps where two share a distance", () => {
    expect(heightAt(steps, -1)).toBe(1.2);
    expect(heightAt(steps, 2)).toBe(1.2);
    expect(heightAt(steps, 4)).toBe(1.2);
    expect(heightAt(steps, 4.000001)).toBeCloseTo(0.6, 5);
    expect(heightAt(steps, 6)).toBeCloseTo(0.5, 12);
    expect(heightAt(steps, 9)).toBe(0.4);
  });
});
