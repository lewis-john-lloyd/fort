/**
 * Runs the sheet reader (the native core compiled to WASM, decision 18) off the page's thread: gray pixels
 * in, the reader's JSON out. The module is built by tools/wasm.mjs into public/native/.
 */
/// <reference lib="webworker" />

interface ReaderModule {
  HEAPU8: Uint8Array;
  _fort_alloc(n: number): number;
  _fort_free(p: number): void;
  _fort_read_walls(p: number, w: number, h: number): number;
  UTF8ToString(p: number): string;
}

let module: Promise<ReaderModule> | null = null;

function load(): Promise<ReaderModule> {
  module ??= import(/* @vite-ignore */ new URL("/native/fort_wasm.mjs", self.location.origin).href).then(
    (m: { default: (o: object) => Promise<ReaderModule> }) => m.default({ locateFile: (f: string) => `/native/${f}` }),
    () => {
      throw new Error("the sheet reader is not built into this copy of the app (tools/wasm.mjs builds it)");
    },
  );
  return module;
}

/** OpenCV's fixed-point RGB to gray, the conversion the reader is tested with. */
function gray(rgba: Uint8ClampedArray, n: number): Uint8Array {
  const g = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    g[i] = ((rgba[4 * i] as number) * 4899 + (rgba[4 * i + 1] as number) * 9617 + (rgba[4 * i + 2] as number) * 1868 + 8192) >> 14;
  }
  return g;
}

self.onmessage = async (ev: MessageEvent<{ id: number; bitmap: ImageBitmap }>) => {
  const { id, bitmap } = ev.data;
  try {
    const w = bitmap.width;
    const h = bitmap.height;
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("no 2D canvas in this worker");
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pixels = gray(ctx.getImageData(0, 0, w, h).data, w * h);
    const m = await load();
    const t0 = performance.now();
    const p = m._fort_alloc(w * h);
    if (!p) throw new Error("not enough memory for this photo");
    m.HEAPU8.set(pixels, p); // read HEAPU8 after the allocation, which may have grown memory
    const json = m.UTF8ToString(m._fort_read_walls(p, w, h));
    m._fort_free(p);
    self.postMessage({ id, json, seconds: (performance.now() - t0) / 1000 });
  } catch (e) {
    self.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
