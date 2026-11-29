/**
 * Image to input tensor, driven entirely by the manifest's input spec, so channel order, layout and
 * normalization are data rather than code in each adapter. Resizing is the adapter's job (each family
 * pads or letterboxes its own way); this takes an image already at the model's size.
 */
import type { InputSpec } from "./manifest.ts";
import type { Image, Tensor } from "./roles.ts";

export function toTensor(image: Image, spec: InputSpec): Tensor {
  const { width: w, height: h } = image;
  checkSize(w, h, spec);
  const out = spec.channels === "gray" ? 1 : 3;
  // source channel for each output channel
  const order = out === 1 ? [0] : spec.channels === "bgr" ? [2, 1, 0] : [0, 1, 2];
  const data = new Float32Array(out * w * h);
  const chw = spec.layout === "NCHW";
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      for (let c = 0; c < out; c++) {
        const v = sample(image, p, order[c] as number, out);
        const value = (v * spec.scale - (spec.mean[c] as number)) / (spec.std[c] as number);
        data[chw ? c * w * h + p : p * out + c] = value;
      }
    }
  }
  return { dims: chw ? [1, out, h, w] : [1, h, w, out], data };
}

function sample(image: Image, p: number, channel: number, outChannels: number): number {
  const d = image.data;
  if (image.channels === 1) return d[p] as number;
  if (outChannels === 1) {
    // BT.601 luma, the usual gray conversion
    return 0.299 * (d[3 * p] as number) + 0.587 * (d[3 * p + 1] as number) + 0.114 * (d[3 * p + 2] as number);
  }
  return d[3 * p + channel] as number;
}

function checkSize(w: number, h: number, spec: InputSpec): void {
  for (const [side, n, want] of [["width", w, spec.width], ["height", h, spec.height]] as const) {
    if (want !== "dynamic" && n !== want) throw new Error(`${side} ${n} but the model takes ${want}`);
    if (want === "dynamic" && spec.multipleOf && n % spec.multipleOf !== 0) {
      throw new Error(`${side} ${n} is not a multiple of ${spec.multipleOf}`);
    }
  }
}
