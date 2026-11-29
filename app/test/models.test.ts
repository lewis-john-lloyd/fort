import { describe, expect, it } from "vitest";
import det from "../src/models/manifests/ppocr-v6-small-det.json";
import rec from "../src/models/manifests/ppocr-v6-small-rec.json";
import { type ModelManifest, sha256Hex, validateManifest, verifyModelBytes } from "../src/models/manifest.ts";
import { toTensor } from "../src/models/preprocess.ts";
import { ModelRegistry } from "../src/models/registry.ts";
import type { Adapter, InferenceBackend, InferenceSession, TextRecognizer } from "../src/models/roles.ts";

const shipped = [det, rec] as unknown as ModelManifest[];

const bytes = (s: string) => new TextEncoder().encode(s);

async function fakeManifest(id: string, family: string, content: string): Promise<ModelManifest> {
  return {
    ...(rec as unknown as ModelManifest),
    id,
    family,
    sha256: await sha256Hex(bytes(content)),
  };
}

const session: InferenceSession = {
  inputNames: ["x"],
  outputNames: ["y"],
  run: async () => ({}),
  dispose: async () => {},
};

const backend: InferenceBackend = { name: "fake", createSession: async () => session };

// A recognizer family that reports which manifest it was built from, so tests see which model was picked.
function recognizerAdapter(family: string): Adapter<"text-recognizer"> {
  return {
    family,
    role: "text-recognizer",
    validateOptions: (m) => (typeof m.options?.blank === "number" ? [] : ["blank index required"]),
    create: async (_s, manifest): Promise<TextRecognizer> => ({
      manifest,
      recognize: async () => [],
      dispose: async () => {},
    }),
  };
}

describe("manifests", () => {
  it("accepts the shipped manifests", () => {
    for (const m of shipped) expect(validateManifest(m), m.id).toEqual([]);
  });

  it("names what is wrong", () => {
    const bad = { ...rec, id: "Bad Id", sha256: "abc", input: { ...rec.input, mean: [0.5] } };
    const errors = validateManifest(bad);
    expect(errors.some((e) => e.startsWith("id"))).toBe(true);
    expect(errors.some((e) => e.startsWith("sha256"))).toBe(true);
    expect(errors.some((e) => e.includes("mean"))).toBe(true);
  });

  it("refuses a model file whose hash does not match", async () => {
    const m = await fakeManifest("a", "ctc-a", "model a");
    await expect(verifyModelBytes(bytes("model a"), m)).resolves.toBeUndefined();
    await expect(verifyModelBytes(bytes("tampered"), m)).rejects.toThrow("does not match");
  });
});

describe("registry", () => {
  it("swaps models for a role without the caller changing", async () => {
    const registry = new ModelRegistry();
    registry.addAdapter(recognizerAdapter("ctc-a"));
    registry.addAdapter(recognizerAdapter("ctc-b"));
    registry.addManifest(await fakeManifest("model-a", "ctc-a", "a"));
    registry.addManifest(await fakeManifest("model-b", "ctc-b", "b"), { isDefault: true });
    const files: Record<string, string> = { "model-a": "a", "model-b": "b" };
    const fetchModel = async (m: ModelManifest) => bytes(files[m.id] as string);

    expect((await registry.load("text-recognizer", backend, fetchModel)).manifest.id).toBe("model-b");
    expect((await registry.load("text-recognizer", backend, fetchModel, "model-a")).manifest.id).toBe("model-a");
    expect(registry.candidates("text-recognizer").map((m) => m.id)).toEqual(["model-a", "model-b"]);
  });

  it("refuses a manifest no adapter can serve", async () => {
    const registry = new ModelRegistry();
    await expect(fakeManifest("x", "unknown", "x").then((m) => registry.addManifest(m))).rejects.toThrow(
      "no adapter",
    );
    registry.addAdapter(recognizerAdapter("ctc-a"));
    const m = await fakeManifest("y", "ctc-a", "y");
    expect(() => registry.addManifest({ ...m, options: {} })).toThrow("blank index required");
    expect(() => registry.addManifest({ ...m, role: "text-detector" })).toThrow("serves text-recognizer");
  });

  it("never opens a session on a file that fails its hash", async () => {
    const registry = new ModelRegistry();
    registry.addAdapter(recognizerAdapter("ctc-a"));
    registry.addManifest(await fakeManifest("a", "ctc-a", "a"));
    let opened = false;
    const watching: InferenceBackend = { name: "w", createSession: async () => ((opened = true), session) };
    await expect(registry.load("text-recognizer", watching, async () => bytes("swapped"))).rejects.toThrow();
    expect(opened).toBe(false);
  });
});

describe("toTensor", () => {
  // two pixels: pure red, pure blue
  const image = { width: 2, height: 1, channels: 3 as const, data: new Uint8ClampedArray([255, 0, 0, 0, 0, 255]) };

  it("follows the spec's channel order, layout and normalization", () => {
    const t = toTensor(image, { ...rec.input, height: 1 } as ModelManifest["input"]);
    expect(t.dims).toEqual([1, 3, 1, 2]);
    // BGR planes, (v/255 - 0.5)/0.5: B plane is [-1, 1], G [-1, -1], R [1, -1]
    expect(Array.from(t.data).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([-1, 1, -1, -1, 1, -1]);

    const nhwc = toTensor(image, { layout: "NHWC", channels: "rgb", height: 1, width: 2, scale: 1, mean: [0, 0, 0], std: [1, 1, 1] });
    expect(nhwc.dims).toEqual([1, 1, 2, 3]);
    expect(Array.from(nhwc.data)).toEqual([255, 0, 0, 0, 0, 255]);
  });

  it("refuses an image at the wrong size", () => {
    expect(() => toTensor(image, det.input as ModelManifest["input"])).toThrow("multiple of 32");
  });
});
