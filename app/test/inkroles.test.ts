import { describe, expect, it } from "vitest";
import { roleVote } from "../src/blueprint/rolevote.ts";
import { argmaxRoles, inkImage, unetRolesAdapter } from "../src/models/adapters/unetRoles.ts";
import { type ModelManifest, validateManifest } from "../src/models/manifest.ts";
import unet from "../src/models/manifests/roleseg-unet-2.json";
import { ModelRegistry } from "../src/models/registry.ts";
import { INK_ROLES, type Image, type InferenceSession, type InkRoles, type Tensor } from "../src/models/roles.ts";

const manifest = unet as unknown as ModelManifest;
const opts = { scale: 0.5, paperWindow: 15, paperSigma: 5, gain: 3 };

/** A gray page with an optional shade gradient and dark rectangles. */
function page(w: number, h: number, dark: readonly [number, number, number, number][], shade = 0): Image {
  const data = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = 230 - (shade * x) / w;
  for (const [x0, y0, x1, y1] of dark) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data[y * w + x] = 40;
  return { width: w, height: h, channels: 1, data };
}

const FIX = INK_ROLES.indexOf("fixture");
const WALL = INK_ROLES.indexOf("wall");
const TEXT = INK_ROLES.indexOf("text");

/** A made-up role map at half scale: ink 1 and the given role inside each rectangle (model pixels). */
function map(w: number, h: number, marks: readonly [number, number, number, number, number][]): InkRoles {
  const ink = new Float32Array(w * h);
  const roles = new Uint8Array(w * h);
  for (const [x0, y0, x1, y1, r] of marks) {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        ink[y * w + x] = 1;
        roles[y * w + x] = r;
      }
    }
  }
  return { width: w, height: h, scale: 0.5, ink, roles };
}

describe("ink-role manifest", () => {
  it("is valid and accepted by its adapter", () => {
    expect(validateManifest(manifest)).toEqual([]);
    const registry = new ModelRegistry();
    registry.addAdapter(unetRolesAdapter);
    expect(() => registry.addManifest(manifest)).not.toThrow();
    expect(registry.select("ink-role").id).toBe("roleseg-unet-2");
  });

  it("allows a trained-here license only for a model from the owner's drive", () => {
    const fromUrl = { ...manifest, source: { kind: "url", url: "https://example.com/m.onnx" } };
    expect(validateManifest(fromUrl)).toContain("only a model from the owner's drive can be trained here");
  });

  it("refuses a drive path that climbs out of the folder", () => {
    const bad = { ...manifest, source: { kind: "owner-drive", path: "models/../secrets.txt" } };
    expect(validateManifest(bad).some((e) => e.startsWith("an owner-drive source"))).toBe(true);
  });

  it("names wrong options", () => {
    const bad = { ...manifest, options: { ...manifest.options, scale: 0.4, classes: ["wall"] } };
    const errors = unetRolesAdapter.validateOptions(bad);
    expect(errors.some((e) => e.includes("scale"))).toBe(true);
    expect(errors.some((e) => e.includes("classes"))).toBe(true);
  });
});

describe("ink", () => {
  it("is near zero on blank paper under a shadow that is gradual next to the paper window", () => {
    const { ink, width, height } = inkImage(page(400, 60, [], 40), opts);
    expect([width, height]).toEqual([200, 30]);
    expect(Math.max(...ink)).toBeLessThan(0.05);
  });

  it("is full on a drawn line and empty beside it", () => {
    const { ink, width } = inkImage(page(80, 60, [[10, 30, 70, 34]]), opts);
    expect(ink[16 * width + 20]).toBe(1);
    expect(ink[5 * width + 20]).toBeLessThan(0.05);
  });

  it("drops a trailing odd row and column", () => {
    const { width, height } = inkImage(page(81, 61, []), opts);
    expect([width, height]).toEqual([40, 30]);
  });
});

describe("ink-role labeler", () => {
  it("pads to the network's multiple, then crops the most likely role", async () => {
    let seen: Tensor | undefined;
    const session: InferenceSession = {
      inputNames: ["ink"],
      outputNames: ["roles"],
      run: async (feeds) => {
        seen = feeds.ink as Tensor;
        const [, , h, w] = seen.dims as [number, number, number, number];
        const logits = new Float32Array(INK_ROLES.length * h * w);
        // wall everywhere, fixture in the left half
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) logits[(x < w / 2 ? FIX : WALL) * h * w + y * w + x] = 1;
        }
        return { roles: { dims: [1, INK_ROLES.length, h, w], data: logits } };
      },
      dispose: async () => {},
    };
    const labeler = await unetRolesAdapter.create(session, manifest);
    const out = await labeler.label(page(60, 44, [[4, 4, 56, 8]]));
    expect(seen?.dims).toEqual([1, 1, 24, 32]);
    expect([out.width, out.height, out.roles.length]).toEqual([30, 22, 660]);
    expect(out.roles[0]).toBe(FIX);
    expect(out.roles[29]).toBe(WALL);
  });

  it("refuses logits of the wrong shape", async () => {
    const session: InferenceSession = {
      inputNames: ["ink"],
      outputNames: ["roles"],
      run: async () => ({ roles: { dims: [1, 3, 8, 8], data: new Float32Array(192) } }),
      dispose: async () => {},
    };
    const labeler = await unetRolesAdapter.create(session, manifest);
    await expect(labeler.label(page(16, 16, []))).rejects.toThrow(/expected logits/);
  });

  it("breaks ties toward the lower role", () => {
    expect([...argmaxRoles(new Float32Array(5), 5, 1, 1, 1, 1)]).toEqual([0]);
  });
});

describe("role vote", () => {
  // Image pixels; the map is half size. A 20 px thick wall from (20, 40) to (180, 40), faces at y 30 and 50.
  const nodes = [[20, 40], [180, 40], [20, 120], [180, 120]] as const;
  const wall = { a: 0, b: 1, t: 20 };
  const other = { a: 2, b: 3, t: 20 };
  const plan = { nodes, walls: [wall, other], openings: [{ wall: 1, center: [100, 120] as const, width: 30 }] };
  // faces of wall 0 at model rows 15 and 25, of wall 1 at rows 55 and 65
  const faces = (r0: number, r1: number, top: number, bottom: number): [number, number, number, number, number][] => [
    [10, r0, 90, r0 + 1, top],
    [10, r1, 90, r1 + 1, bottom],
  ];

  it("drops a wall only when both faces are fixture, with the drop's reasons", () => {
    const m = map(100, 80, [...faces(15, 25, FIX, FIX), ...faces(55, 65, WALL, WALL)]);
    const { plan: out, dropped } = roleVote(plan, m);
    expect(out.walls).toEqual([other]);
    expect(out.openings[0]?.wall).toBe(0);
    expect(dropped).toEqual([{ kind: "wall", index: 0, fixtureShare: [1, 1] }]);
  });

  it("keeps a real wall with a fixture against one face", () => {
    const m = map(100, 80, [...faces(15, 25, FIX, WALL), ...faces(55, 65, WALL, WALL)]);
    expect(roleVote(plan, m).plan.walls).toHaveLength(2);
  });

  it("never counts lettering as fixture", () => {
    const m = map(100, 80, [...faces(15, 25, TEXT, TEXT), ...faces(55, 65, WALL, WALL)]);
    expect(roleVote(plan, m).dropped).toEqual([]);
  });

  it("drops an opening with its wall, or when its band is fixture", () => {
    const withWall = roleVote(plan, map(100, 80, [...faces(15, 25, WALL, WALL), ...faces(55, 65, FIX, FIX)]));
    expect(withWall.dropped.map((d) => d.kind)).toEqual(["wall", "opening"]);
    expect(withWall.dropped[1]).toEqual({ kind: "opening", index: 0, reason: "wall dropped", wall: 1 });

    const inBand = roleVote(plan, map(100, 80, [...faces(15, 25, WALL, WALL), ...faces(55, 65, WALL, WALL), [40, 58, 60, 63, FIX]]));
    expect(inBand.plan.openings).toEqual([]);
    expect(inBand.dropped).toEqual([{ kind: "opening", index: 0, reason: "fixture in band", fixtureShare: 1 }]);
  });

  it("judges nothing on too little ink", () => {
    const m = map(100, 80, [[10, 15, 11, 16, FIX], [10, 25, 11, 26, FIX]]);
    expect(roleVote(plan, m).dropped).toEqual([]);
  });
});
