/**
 * What the app knows about a third-party model, kept apart from the code that uses it (decision 20).
 *
 * A manifest names the model's role, the adapter family that knows its input and output conventions, the
 * exact file (by SHA-256), where that file comes from and under what license, and how to prepare its
 * input. The pipeline asks for a role, never a model, so swapping one model for another is a new
 * manifest plus, if its family is new, one adapter; the eval decides which one is the default.
 *
 * Model files are never in the repo (the guards refuse .onnx). They are fetched from `source`, checked
 * against `sha256`, and served from the app's own origin. A model trained here (on made-up plans) comes
 * from the owner's own dev folder in Drive, named by its path there, never by a Drive id; in place of a
 * license it names the repo script that trains it.
 */

/** The jobs a model can do. The pipeline depends on these, not on any model. */
export const ROLES = ["text-detector", "text-recognizer", "symbol-detector", "ink-role", "feature-matcher", "depth"] as const;
export type ModelRole = (typeof ROLES)[number];

export type ModelSource =
  | { kind: "url"; url: string }
  | { kind: "pypi-wheel"; package: string; version: string; path: string }
  /** A file under the owner's dev folder in Drive, e.g. "models/roleseg-unet-2.onnx". */
  | { kind: "owner-drive"; path: string };

/** A third-party model's license, or, for a model trained here, the repo script that trains it. */
export type ModelLicense = { spdx: string; url: string } | { trainedBy: string };

/** How an image becomes the model's input tensor: value = (pixel * scale - mean) / std, per channel. */
export interface InputSpec {
  layout: "NCHW" | "NHWC";
  channels: "rgb" | "bgr" | "gray";
  /** A fixed size, or "dynamic"; a dynamic side may need to be a multiple of `multipleOf`. */
  height: number | "dynamic";
  width: number | "dynamic";
  multipleOf?: number;
  scale: number;
  mean: readonly number[];
  std: readonly number[];
}

export interface ModelManifest {
  /** Stable id, used in settings and eval reports, e.g. "ppocr-v6-small-rec". */
  id: string;
  role: ModelRole;
  /** The adapter that knows this model's conventions, e.g. "ppocr-ctc". */
  family: string;
  version: string;
  sha256: string;
  source: ModelSource;
  license: ModelLicense;
  input: InputSpec;
  /** Family-specific settings, checked by that family's adapter (a charset file, thresholds, labels). */
  options?: Record<string, unknown>;
}

const ID = /^[a-z0-9][a-z0-9.-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** Every problem with a manifest, or none. Family options are the adapter's to check. */
export function validateManifest(m: unknown): string[] {
  const errors: string[] = [];
  if (typeof m !== "object" || m === null) return ["manifest is not an object"];
  const r = m as Record<string, unknown>;
  const str = (k: string) => typeof r[k] === "string" && (r[k] as string).length > 0;
  if (!str("id") || !ID.test(r.id as string)) errors.push("id must be lowercase letters, digits, dots, dashes");
  if (!ROLES.includes(r.role as ModelRole)) errors.push(`role must be one of ${ROLES.join(", ")}`);
  if (!str("family")) errors.push("family is required");
  if (!str("version")) errors.push("version is required");
  if (typeof r.sha256 !== "string" || !SHA256.test(r.sha256)) errors.push("sha256 must be 64 lowercase hex");
  errors.push(...validateSource(r.source));
  errors.push(...validateLicense(r.license, (r.source as Record<string, unknown> | undefined)?.kind));
  errors.push(...validateInput(r.input));
  if (r.options !== undefined && (typeof r.options !== "object" || r.options === null)) {
    errors.push("options must be an object");
  }
  return errors;
}

function validateSource(s: unknown): string[] {
  const src = s as Record<string, unknown> | undefined;
  if (!src) return ["source is required"];
  if (src.kind === "url") {
    return typeof src.url === "string" && src.url.startsWith("https://") ? [] : ["source url must be https"];
  }
  if (src.kind === "pypi-wheel") {
    return ["package", "version", "path"].every((k) => typeof src[k] === "string" && src[k] !== "")
      ? []
      : ["a pypi-wheel source needs package, version and path"];
  }
  if (src.kind === "owner-drive") {
    return typeof src.path === "string" && REL_PATH.test(src.path) && !src.path.split("/").includes("..")
      ? []
      : ["an owner-drive source needs a relative path of letters, digits, dots, dashes, underscores and slashes"];
  }
  return ["source kind must be url, pypi-wheel or owner-drive"];
}

const REL_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

function validateLicense(l: unknown, sourceKind: unknown): string[] {
  const lic = l as Record<string, unknown> | undefined;
  if (lic && "trainedBy" in lic) {
    if (sourceKind !== "owner-drive") return ["only a model from the owner's drive can be trained here"];
    return typeof lic.trainedBy === "string" && REL_PATH.test(lic.trainedBy) ? [] : ["trainedBy must be a repo path"];
  }
  if (!lic || typeof lic.spdx !== "string" || typeof lic.url !== "string" || !lic.url.startsWith("https://")) {
    return ["license needs an spdx id and an https url"];
  }
  return [];
}

function validateInput(i: unknown): string[] {
  const input = i as Record<string, unknown> | undefined;
  if (!input) return ["input is required"];
  const errors: string[] = [];
  if (input.layout !== "NCHW" && input.layout !== "NHWC") errors.push("input layout must be NCHW or NHWC");
  const n = input.channels === "gray" ? 1 : input.channels === "rgb" || input.channels === "bgr" ? 3 : 0;
  if (!n) errors.push("input channels must be rgb, bgr or gray");
  for (const side of ["height", "width"]) {
    const v = input[side];
    if (v !== "dynamic" && !(Number.isInteger(v) && (v as number) > 0)) {
      errors.push(`input ${side} must be a positive integer or "dynamic"`);
    }
  }
  if (input.multipleOf !== undefined && !(Number.isInteger(input.multipleOf) && (input.multipleOf as number) > 0)) {
    errors.push("input multipleOf must be a positive integer");
  }
  if (!(typeof input.scale === "number" && input.scale > 0)) errors.push("input scale must be positive");
  for (const k of ["mean", "std"]) {
    const v = input[k];
    if (!Array.isArray(v) || (n && v.length !== n) || !v.every((x) => typeof x === "number" && Number.isFinite(x))) {
      errors.push(`input ${k} needs one finite number per channel`);
    }
  }
  if (Array.isArray(input.std) && input.std.some((x) => x === 0)) errors.push("input std must not be zero");
  return errors;
}

/** Lowercase hex SHA-256 of a model file, to check it before a session is ever created from it. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyModelBytes(bytes: Uint8Array, manifest: ModelManifest): Promise<void> {
  const actual = await sha256Hex(bytes);
  if (actual !== manifest.sha256) {
    throw new Error(`${manifest.id}: file hash ${actual} does not match the manifest`);
  }
}
