import { defineConfig } from "vitest/config";
import { DEV_HEADERS, PRODUCTION_HEADERS } from "./src/platform/headers.ts";

export default defineConfig({
  server: { headers: { ...DEV_HEADERS }, hmr: { overlay: false } },
  preview: { headers: { ...PRODUCTION_HEADERS } },
  build: { target: "es2023", sourcemap: true },
  test: { include: ["test/**/*.test.ts"] },
});
