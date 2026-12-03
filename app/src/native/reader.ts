/** Reading a plan sheet photo in the browser, through the reader worker. */
import { workerScriptURL } from "../platform/trusted.ts";
import type { Extraction } from "../review/sheetReview.ts";
import readerWorkerURL from "./reader.worker.ts?worker&url";

export interface Reading extends Extraction {
  /** Rough scale from the drawing's most common wall thickness; 0 when the reader could not tell. */
  px_per_inch: number;
  thickness_mode: number;
}

let worker: Worker | null = null;
let next = 0;

/** Read walls and openings from a photo; resolves with the reading and how long the reader took. */
export async function readSheet(photo: Blob): Promise<{ reading: Reading; seconds: number }> {
  // createImageBitmap turns the photo upright by its EXIF orientation, as the review screen shows it
  const bitmap = await createImageBitmap(photo);
  worker ??= new Worker(workerScriptURL(readerWorkerURL), { type: "module" });
  const w = worker;
  const id = ++next;
  return new Promise((resolve, reject) => {
    const onMessage = (ev: MessageEvent<{ id: number; json?: string; seconds?: number; error?: string }>) => {
      if (ev.data.id !== id) return;
      w.removeEventListener("message", onMessage);
      if (ev.data.error) return reject(new Error(ev.data.error));
      const parsed = JSON.parse(ev.data.json as string) as Reading & { error?: string };
      if (parsed.error) return reject(new Error(`the reader failed: ${parsed.error}`));
      resolve({ reading: parsed, seconds: ev.data.seconds ?? 0 });
    };
    w.addEventListener("message", onMessage);
    w.postMessage({ id, bitmap }, [bitmap]);
  });
}
