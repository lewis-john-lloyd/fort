import { describe, expect, it } from "vitest";
import { checkWorkerURL } from "../src/platform/trusted.ts";

const origin = "http://localhost:5310";

describe("the worker policy", () => {
  it("passes the app's own worker scripts", () => {
    expect(checkWorkerURL("/assets/reader.worker-abc123.js", origin)).toBe(`${origin}/assets/reader.worker-abc123.js`);
    expect(checkWorkerURL("/src/native/reader.worker.ts?worker_file&type=module", origin)).toContain("/src/native/");
  });

  it("refuses another origin, a data or blob URL, and a path outside the app's scripts", () => {
    expect(() => checkWorkerURL("https://example.com/assets/x.js", origin)).toThrow(/another origin/);
    expect(() => checkWorkerURL("data:text/javascript,1", origin)).toThrow(/another origin/);
    expect(() => checkWorkerURL("blob:http://localhost:5310/abc", origin)).toThrow();
    expect(() => checkWorkerURL("/native/fort_wasm.mjs", origin)).toThrow(/outside/);
    expect(() => checkWorkerURL("/assets/../release.json", origin)).toThrow(/outside/);
  });
});
