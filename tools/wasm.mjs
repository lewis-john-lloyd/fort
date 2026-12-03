#!/usr/bin/env node
// Builds the native core to WASM (decision 19's wasm preset) and copies the module into the app, where the
// sheet reader's worker loads it: app/public/native/fort_wasm.{mjs,wasm}. The copies are build output and
// stay out of git.
//
//   node tools/wasm.mjs        (or, in app/: npm run wasm)
//
// Needs CMake, Ninja and the Emscripten SDK with EMSDK set (docs/development.md).

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
export const WASM_FILES = ["fort_wasm.mjs", "fort_wasm.wasm"];

/** Problems that stop a WASM build on this computer, or none. */
export function wasmProblems(env = process.env) {
  if (!env.EMSDK) return ["EMSDK is not set: install the Emscripten SDK and activate it (docs/development.md)"];
  const toolchain = join(env.EMSDK, "upstream", "emscripten", "cmake", "Modules", "Platform", "Emscripten.cmake");
  if (!existsSync(toolchain)) return [`EMSDK is set but ${toolchain} is missing`];
  return [];
}

/** Build and copy. `run(cmd, args, {cwd})` returns {ok, out, err}; it is the caller's echoing runner. */
export function buildWasm(run, root = ROOT) {
  const native = join(root, "native");
  for (const args of [["--preset", "wasm"], ["--build", "--preset", "wasm"]]) {
    const r = run("cmake", args, { cwd: native });
    if (!r.ok) return { ok: false, err: r.err || r.out };
  }
  const target = join(root, "app", "public", "native");
  mkdirSync(target, { recursive: true });
  for (const f of WASM_FILES) copyFileSync(join(native, "build", "wasm", f), join(target, f));
  return { ok: true, err: "" };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = wasmProblems();
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  } else {
    const run = (cmd, args, { cwd }) => {
      console.log(`  run: ${cmd} ${args.join(" ")}   (in ${cwd})`);
      const r = spawnSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "inherit", "pipe"] });
      return { ok: r.status === 0, out: "", err: r.stderr || "" };
    };
    const r = buildWasm(run);
    if (!r.ok) {
      console.error(r.err);
      process.exitCode = 1;
    } else console.log("  copied the reader into app/public/native/");
  }
}
