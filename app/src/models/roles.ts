/**
 * The model-agnostic side of the boundary (decision 20): what each role takes and returns, and the
 * inference backend underneath. Nothing here names a model. Adapters translate one model family's
 * conventions to these types; the pipeline only sees these types.
 *
 * Outputs stay close to the model's evidence rather than its final answer. A recognizer returns per-frame
 * character probabilities, not a string, so grammar-constrained decoding and voting work the same for
 * any CTC recognizer. A detector returns scored shapes, so thresholds are the pipeline's choice.
 */
import type { ModelManifest, ModelRole } from "./manifest.ts";

/** An 8-bit image, row-major, channels interleaved, in RGB order (or one gray channel). */
export interface Image {
  width: number;
  height: number;
  channels: 1 | 3;
  data: Uint8ClampedArray;
}

export interface Tensor {
  dims: readonly number[];
  data: Float32Array;
}

/** Runs a verified model file. ONNX Runtime Web on WebGPU is the first; WASM is its fallback. */
export interface InferenceBackend {
  readonly name: string;
  createSession(bytes: Uint8Array, manifest: ModelManifest): Promise<InferenceSession>;
}

export interface InferenceSession {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(feeds: Readonly<Record<string, Tensor>>): Promise<Record<string, Tensor>>;
  dispose(): Promise<void>;
}

/** A quadrilateral in image pixels, corners clockwise from the text's top-left. */
export type Quad = readonly [readonly [number, number], readonly [number, number], readonly [number, number], readonly [number, number]];

export interface TextRegion {
  quad: Quad;
  score: number;
}

/** Per-frame probabilities over `charset`, with `blank` the CTC blank's index. */
export interface CharProbabilities {
  charset: readonly string[];
  blank: number;
  frames: number;
  probs: Float32Array; // frames x charset.length, row-major
}

/** Drawing symbols in the app's own vocabulary; an adapter maps its model's labels onto these. */
export type SymbolClass = "door-swing" | "door-bifold" | "door-slider" | "door-pocket" | "window" | "stair" | "fixture";

export interface SymbolDetection {
  label: SymbolClass;
  /** x, y, width, height in image pixels. */
  box: readonly [number, number, number, number];
  score: number;
}

interface RoleModel {
  readonly manifest: ModelManifest;
  dispose(): Promise<void>;
}

export interface TextDetector extends RoleModel {
  detect(image: Image): Promise<TextRegion[]>;
}

export interface TextRecognizer extends RoleModel {
  /** Crops are upright text lines; the adapter resizes them to the model's input. */
  recognize(crops: readonly Image[]): Promise<CharProbabilities[]>;
}

export interface SymbolDetector extends RoleModel {
  detect(image: Image): Promise<SymbolDetection[]>;
}

/** What drew each ink pixel of a plan (decision 27). Index 0 is paper. */
export const INK_ROLES = ["none", "wall", "opening", "fixture", "text"] as const;
export type InkRole = (typeof INK_ROLES)[number];

/**
 * Per-pixel ink and role, at the model's own resolution: a model pixel covers 1/scale image pixels.
 * Ink is in [0, 1]; a role is an index into INK_ROLES and means nothing where there is no ink.
 */
export interface InkRoles {
  width: number;
  height: number;
  scale: number;
  ink: Float32Array;
  roles: Uint8Array;
}

export interface InkRoleLabeler extends RoleModel {
  /** A plan photo, gray or color, at full size. */
  label(image: Image): Promise<InkRoles>;
}

/** Which interface each role is served through. Roles without one yet map to never. */
export interface RoleInterfaces {
  "text-detector": TextDetector;
  "text-recognizer": TextRecognizer;
  "symbol-detector": SymbolDetector;
  "ink-role": InkRoleLabeler;
  "feature-matcher": never;
  depth: never;
}

/** One per model family: checks its options and wraps a session in the role's interface. */
export interface Adapter<R extends ModelRole = ModelRole> {
  readonly family: string;
  readonly role: R;
  validateOptions(manifest: ModelManifest): string[];
  create(session: InferenceSession, manifest: ModelManifest): Promise<RoleInterfaces[R]>;
}
