import { describe, expect, it } from "vitest";
import { CURRENT_VERSION, migrate } from "../src/model/project";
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
});
