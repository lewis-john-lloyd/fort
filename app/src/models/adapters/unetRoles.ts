/**
 * The "fort-unet-roles" family: the ink-role U-Net trained by research/blueprint/roleseg.py (decision 27).
 *
 * The model does not see pixels. It sees ink: how much darker each pixel is than the paper around it,
 * at a reduced size, so shadows and paper tone drop out before the network. This file computes that ink
 * exactly as roleseg.ink_image does (OpenCV's area resize, a square max filter for the paper, a Gaussian
 * blur, a gain), pads it to the network's multiple, and takes the most likely role per pixel.
 */
import type { ModelManifest } from "../manifest.ts";
import { type Adapter, type Image, INK_ROLES, type InkRoleLabeler, type InkRoles, type InferenceSession } from "../roles.ts";

export interface InkOptions {
  /** Model pixels per image pixel: 1/k for a whole k. */
  scale: number;
  /** Side of the square whose brightest pixel is the paper. */
  paperWindow: number;
  /** Gaussian sigma smoothing the paper estimate, in model pixels. */
  paperSigma: number;
  /** Ink = gain * (paper - gray) / paper, clipped to [0, 1]. */
  gain: number;
}

export const FAMILY = "fort-unet-roles";

export function inkOptions(m: ModelManifest): InkOptions {
  const o = m.options ?? {};
  return {
    scale: o.scale as number,
    paperWindow: o.paperWindow as number,
    paperSigma: o.paperSigma as number,
    gain: o.gain as number,
  };
}

function validateOptions(m: ModelManifest): string[] {
  const errors: string[] = [];
  const o = inkOptions(m);
  const k = 1 / o.scale;
  if (!(typeof o.scale === "number" && o.scale > 0 && o.scale <= 1 && Math.abs(k - Math.round(k)) < 1e-9)) {
    errors.push("options.scale must be 1/k for a whole k");
  }
  if (!(Number.isInteger(o.paperWindow) && o.paperWindow > 0 && o.paperWindow % 2 === 1)) {
    errors.push("options.paperWindow must be an odd whole number");
  }
  if (!(typeof o.paperSigma === "number" && o.paperSigma > 0)) errors.push("options.paperSigma must be positive");
  if (!(typeof o.gain === "number" && o.gain > 0)) errors.push("options.gain must be positive");
  const classes = m.options?.classes;
  if (!Array.isArray(classes) || classes.join() !== INK_ROLES.join()) {
    errors.push(`options.classes must be ${INK_ROLES.join(", ")}, in that order`);
  }
  if (m.input.channels !== "gray" || m.input.layout !== "NCHW") errors.push("input must be one gray channel, NCHW");
  if (!m.input.multipleOf) errors.push("input.multipleOf is required (the network's total pooling)");
  return errors;
}

/** Gray levels 0 to 255 as floats, BT.601 for color. */
function gray(image: Image): Float32Array {
  const n = image.width * image.height;
  const out = new Float32Array(n);
  const d = image.data;
  if (image.channels === 1) {
    for (let i = 0; i < n; i++) out[i] = d[i] as number;
  } else {
    for (let i = 0; i < n; i++) {
      // OpenCV's fixed-point RGB to gray, so a color photo gives the same levels as cv2.imread(..., GRAYSCALE)
      out[i] = ((d[3 * i] as number) * 4899 + (d[3 * i + 1] as number) * 9617 + (d[3 * i + 2] as number) * 1868 + 8192) >> 14;
    }
  }
  return out;
}

/**
 * Shrink by a whole factor k with OpenCV's area resize on 8-bit input: the mean of each k by k block,
 * rounded. A trailing partial row or column of blocks is dropped.
 */
function shrink(g: Float32Array, width: number, height: number, k: number): { data: Float32Array; width: number; height: number } {
  const w = Math.floor(width / k);
  const h = Math.floor(height / k);
  const out = new Float32Array(w * h);
  const area = k * k;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = 0; dy < k; dy++) {
        const row = (y * k + dy) * width + x * k;
        for (let dx = 0; dx < k; dx++) sum += g[row + dx] as number;
      }
      out[y * w + x] = Math.floor((sum + area / 2) / area);
    }
  }
  return { data: out, width: w, height: h };
}

/** Max over a square window, ignoring pixels outside the image (OpenCV's dilate default). */
function squareMax(src: Float32Array, w: number, h: number, side: number): Float32Array {
  const r = (side - 1) / 2;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = -Infinity;
      for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) m = Math.max(m, src[y * w + i] as number);
      tmp[y * w + x] = m;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = -Infinity;
      for (let j = Math.max(0, y - r); j <= Math.min(h - 1, y + r); j++) m = Math.max(m, tmp[j * w + x] as number);
      out[y * w + x] = m;
    }
  }
  return out;
}

/** OpenCV's float Gaussian kernel for a sigma: 8 sigma + 1 taps, normalized. */
function gaussianKernel(sigma: number): Float64Array {
  const size = Math.round(sigma * 8 + 1) | 1;
  const k = new Float64Array(size);
  const c = (size - 1) / 2;
  let sum = 0;
  for (let i = 0; i < size; i++) {
    k[i] = Math.exp(-((i - c) ** 2) / (2 * sigma * sigma));
    sum += k[i] as number;
  }
  for (let i = 0; i < size; i++) k[i] = (k[i] as number) / sum;
  return k;
}

/** Mirror an index into [0, n) without repeating the edge (OpenCV's BORDER_REFLECT_101). */
function reflect101(i: number, n: number): number {
  if (n === 1) return 0;
  while (i < 0 || i >= n) i = i < 0 ? -i : 2 * n - 2 - i;
  return i;
}

function gaussianBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const k = gaussianKernel(sigma);
  const c = (k.length - 1) / 2;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = 0; i < k.length; i++) s += (k[i] as number) * (src[y * w + reflect101(x + i - c, w)] as number);
      tmp[y * w + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = 0; i < k.length; i++) s += (k[i] as number) * (tmp[reflect101(y + i - c, h) * w + x] as number);
      out[y * w + x] = s;
    }
  }
  return out;
}

/** The model's input: ink in [0, 1] at the model's size. */
export function inkImage(image: Image, o: InkOptions): { ink: Float32Array; width: number; height: number } {
  const k = Math.round(1 / o.scale);
  const small = shrink(gray(image), image.width, image.height, k);
  const { width: w, height: h, data: g } = small;
  const paper = gaussianBlur(squareMax(g, w, h, o.paperWindow), w, h, o.paperSigma);
  const ink = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = paper[i] as number;
    ink[i] = Math.min(1, Math.max(0, ((p - (g[i] as number)) / Math.max(p, 1)) * o.gain));
  }
  return { ink, width: w, height: h };
}

/** Zero-pad ink to whole multiples, as one NCHW tensor. */
function padded(ink: Float32Array, w: number, h: number, multiple: number) {
  const pw = Math.ceil(w / multiple) * multiple;
  const ph = Math.ceil(h / multiple) * multiple;
  const data = new Float32Array(pw * ph);
  for (let y = 0; y < h; y++) data.set(ink.subarray(y * w, (y + 1) * w), y * pw);
  return { dims: [1, 1, ph, pw] as const, data, pw, ph };
}

/** The most likely role per pixel from (1, classes, ph, pw) logits, cropped to w by h. */
export function argmaxRoles(logits: Float32Array, classes: number, pw: number, ph: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  const plane = pw * ph;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * pw + x;
      let best = 0;
      for (let c = 1; c < classes; c++) if ((logits[c * plane + p] as number) > (logits[best * plane + p] as number)) best = c;
      out[y * w + x] = best;
    }
  }
  return out;
}

function create(session: InferenceSession, manifest: ModelManifest): Promise<InkRoleLabeler> {
  const o = inkOptions(manifest);
  const multiple = manifest.input.multipleOf as number;
  const input = session.inputNames[0] as string;
  const output = session.outputNames[0] as string;
  return Promise.resolve({
    manifest,
    async label(image: Image): Promise<InkRoles> {
      const { ink, width, height } = inkImage(image, o);
      const x = padded(ink, width, height, multiple);
      const result = await session.run({ [input]: { dims: x.dims, data: x.data } });
      const logits = result[output];
      if (!logits || logits.dims.join() !== [1, INK_ROLES.length, x.ph, x.pw].join()) {
        throw new Error(`${manifest.id}: expected logits of shape 1x${INK_ROLES.length}x${x.ph}x${x.pw}`);
      }
      const roles = argmaxRoles(logits.data, INK_ROLES.length, x.pw, x.ph, width, height);
      return { width, height, scale: o.scale, ink, roles };
    },
    dispose: () => session.dispose(),
  });
}

export const unetRolesAdapter: Adapter<"ink-role"> = { family: FAMILY, role: "ink-role", validateOptions, create };
