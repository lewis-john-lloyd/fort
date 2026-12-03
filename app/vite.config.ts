import { defineConfig } from "vitest/config";
import { DEV_HEADERS, PRODUCTION_HEADERS } from "./src/platform/headers.ts";

export default defineConfig({
  plugins: [
    {
      // the build carries the headers it must be served with, for whatever serves it (tools/local.mjs, a host)
      name: "fort-headers",
      apply: "build",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "fort-headers.json", source: JSON.stringify(PRODUCTION_HEADERS, null, 1) + "\n" });
      },
    },
  ],
  // the 3D view loads on demand; listing it here stops the dev server reloading the page when it first opens
  optimizeDeps: { include: ["three/webgpu", "three/addons/controls/OrbitControls.js"] },
  server: { headers: { ...DEV_HEADERS }, hmr: { overlay: false } },
  preview: { headers: { ...PRODUCTION_HEADERS } },
  build: { target: "es2023", sourcemap: true },
  test: { include: ["test/**/*.test.ts"] },
});
