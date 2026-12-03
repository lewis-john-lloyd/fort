#!/usr/bin/env node
// Installs a release of the app on this computer and serves it, until the app is hosted (decision 29).
//
// A release is a tag the owner created on GitHub. Installing one checks that this checkout is exactly that
// tag, asks CI for its verdict on it (through gh, when installed), installs the app's packages from the
// lockfile, runs the checks, builds, and copies the build into a folder outside the repo. Serving reads only
// that folder, on this computer's loopback address, with the headers the build carries (the same ones a
// host would set), so what runs is the tagged release, whatever the checkout holds later. It never tags.
//
// Needs Node 22.12 or newer and git. --help says how to run it.

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildWasm, wasmProblems } from "./wasm.mjs";

export const DEFAULT_PORT = 5310;
/** Installed releases kept besides the one in use; older ones are removed when a new one is installed. */
export const KEEP = 3;
const HEADERS_FILE = "fort-headers.json";
const RELEASE_FILE = "release.json";
const YEAR_SECONDS = 365 * 24 * 60 * 60;

const USAGE = `Usage, from the repo's top folder:
  node tools/local.mjs                 dry run: checks this checkout is a release, runs the checks, builds;
                                       installs nothing
  node tools/local.mjs --apply         the same, then installs the build and makes it the one in use
  node tools/local.mjs serve           serves the release in use at http://localhost:${DEFAULT_PORT}
  node tools/local.mjs list            lists the installed releases
  node tools/local.mjs use <tag>       makes an installed release the one in use (how to roll back)
Options:
  --port <n>          serve on another port
  --release <tag>     serve an installed release other than the one in use
  --skip-tests        install without running the checks (the build still runs)
Releases are installed under ${"$"}FORT_HOME, by default ${defaultHome()}`;

/** Where releases are installed: outside any checkout, per user. */
export function defaultHome(env = process.env, platform = process.platform) {
  if (env.FORT_HOME) return env.FORT_HOME;
  if (platform === "win32") return join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "fort");
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "fort");
  return join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "fort");
}

// ---- running commands

const MINUTES = 60 * 1000;
const say = (text = "") => console.log(text);

/** Run a command, echoing it first. {ok, out, err, missing}: missing when the program isn't installed. */
export function run(cmd, args, { cwd = ".", quiet = false } = {}) {
  if (!quiet) say(`  run: ${cmd} ${args.join(" ")}${cwd === "." ? "" : `   (in ${cwd})`}`);
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 20 * MINUTES,
    shell: process.platform === "win32" && cmd !== "git", // npm and gh are .cmd files there
  });
  return {
    ok: !r.error && r.status === 0,
    out: (r.stdout || "").trim(),
    err: (r.stderr || "") + (r.error ? String(r.error.message) : ""),
    missing: !!r.error && r.error.code === "ENOENT",
  };
}

function tail(r, lines = 15) {
  return (r.out + "\n" + r.err)
    .trim()
    .split("\n")
    .slice(-lines)
    .map((l) => "    " + l)
    .join("\n");
}

// ---- is this checkout a release?

/**
 * Problems with treating this checkout as a release, or none. A release is a v* tag on HEAD, the same commit
 * on GitHub (where only the owner can create v* tags), nothing uncommitted, and the app's version equal to
 * the tag's.
 */
export function releaseProblems(root, { git = (args) => run("git", args, { cwd: root, quiet: true }) } = {}) {
  const problems = [];
  const head = git(["rev-parse", "HEAD"]);
  if (!head.ok) return { problems: ["this is not a git checkout"], tag: null, commit: null };
  const commit = head.out;
  const tags = git(["tag", "--points-at", "HEAD", "--list", "v*"]);
  const tag = tags.ok ? tags.out.split("\n").filter(Boolean).sort().pop() || null : null;
  if (!tag) problems.push("HEAD has no release tag (v...); check out the release first: git checkout <tag>");
  const dirty = git(["status", "--porcelain", "--untracked-files=no"]);
  if (!dirty.ok || dirty.out) problems.push("the checkout has uncommitted changes");
  const pkg = JSON.parse(readFileSync(join(root, "app", "package.json"), "utf8"));
  if (tag && `v${pkg.version}` !== tag) problems.push(`the app's version is ${pkg.version} but the tag is ${tag}`);
  if (tag) {
    const remote = git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
    if (!remote.ok) problems.push(`could not ask GitHub about ${tag}: ${remote.err.trim().split("\n").pop()}`);
    else {
      // an annotated tag lists its own object and, with ^{}, the commit it points at
      const lines = remote.out.split("\n").filter(Boolean);
      const peeled = lines.find((l) => l.endsWith("^{}")) || lines[0];
      if (!peeled) problems.push(`${tag} is not on GitHub; only a tag the owner pushed is a release`);
      else if (!peeled.startsWith(commit)) problems.push(`${tag} on GitHub is a different commit from this checkout's`);
    }
  }
  return { problems, tag, commit };
}

// ---- installed releases

export function releasesDir(home) {
  return join(home, "releases");
}

export function installed(home) {
  const dir = releasesDir(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((t) => existsSync(join(dir, t, RELEASE_FILE)))
    .map((t) => ({ tag: t, ...JSON.parse(readFileSync(join(dir, t, RELEASE_FILE), "utf8")) }))
    .sort((a, b) => String(a.installedAt).localeCompare(String(b.installedAt)));
}

export function inUse(home) {
  const f = join(home, "current.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).tag : null;
}

export function setInUse(home, tag) {
  if (!existsSync(join(releasesDir(home), tag, RELEASE_FILE))) throw new Error(`${tag} is not installed`);
  writeFileSync(join(home, "current.json"), JSON.stringify({ tag }) + "\n");
}

/** Copy a build in as a release and put it in use; keep the newest KEEP others. */
export function install(home, dist, release) {
  if (!existsSync(join(dist, HEADERS_FILE))) throw new Error(`the build has no ${HEADERS_FILE}`);
  const target = join(releasesDir(home), release.tag);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(dist, target, { recursive: true });
  writeFileSync(join(target, RELEASE_FILE), JSON.stringify({ ...release, installedAt: new Date().toISOString() }, null, 1) + "\n");
  setInUse(home, release.tag);
  const others = installed(home).filter((r) => r.tag !== release.tag);
  for (const old of others.slice(0, Math.max(0, others.length - KEEP))) rmSync(join(releasesDir(home), old.tag), { recursive: true, force: true });
}

// ---- serving

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * Serve a release folder: GET and HEAD only, files inside the folder only, every response with the
 * release's own headers. Listens on loopback only (both IPv4 and IPv6 where available).
 */
export async function serve(root, { port = DEFAULT_PORT, hosts = ["127.0.0.1", "::1"] } = {}) {
  const base = resolve(root);
  const headers = JSON.parse(readFileSync(join(base, HEADERS_FILE), "utf8"));
  const handler = (req, res) => {
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    let path;
    try {
      path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (path.endsWith("/")) path += "index.html";
    const file = resolve(base, "." + path);
    const name = file.slice(base.length + 1);
    if (!file.startsWith(base + sep) || name === HEADERS_FILE || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found\n");
      return;
    }
    const body = readFileSync(file);
    res.writeHead(200, {
      "Content-Type": TYPES[extname(file).toLowerCase()] || "application/octet-stream",
      "Content-Length": body.length,
      // the page and the release note change with each release; built assets carry a hash in their names
      "Cache-Control": name === "index.html" || name === RELEASE_FILE ? "no-cache" : `max-age=${YEAR_SECONDS}, immutable`,
    });
    res.end(req.method === "HEAD" ? undefined : body);
  };
  const servers = [];
  for (const host of hosts) {
    const s = createServer(handler);
    try {
      await new Promise((ok, fail) => {
        s.once("error", fail);
        s.listen(port, host, ok);
      });
      servers.push(s);
    } catch (e) {
      // a computer without IPv6 still serves on IPv4; any other failure is real
      if (!(host === "::1" && (e.code === "EADDRNOTAVAIL" || e.code === "EAFNOSUPPORT"))) {
        for (const t of servers) t.close();
        throw e;
      }
    }
  }
  const address = servers[0].address();
  return { port: address.port, close: () => Promise.all(servers.map((s) => new Promise((ok) => s.close(ok)))) };
}

// ---- the command line

function main(argv) {
  const args = argv.slice(2);
  const valueOf = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const flag = (name) => args.includes(name);
  const command = ["serve", "list", "use"].includes(args[0]) ? args[0] : "install";
  const valued = ["--port", "--release"];
  const known = ["serve", "list", "use", "--apply", "--skip-tests", "--help", "-h", ...valued];
  const unknown = args.filter((a, i) => !known.includes(a) && !valued.includes(args[i - 1]) && !(command === "use" && i === 1));
  if (flag("--help") || flag("-h") || unknown.length) {
    if (unknown.length) console.error(`Not an option: ${unknown.join(" ")}\n`);
    say(USAGE);
    return unknown.length ? 2 : 0;
  }
  const home = defaultHome();

  if (command === "list") {
    const current = inUse(home);
    const all = installed(home);
    if (!all.length) say(`No releases installed in ${releasesDir(home)}.`);
    for (const r of all) say(`${r.tag === current ? "* " : "  "}${r.tag}  ${r.commit.slice(0, 12)}  installed ${r.installedAt}`);
    return 0;
  }
  if (command === "use") {
    const tag = args[1];
    if (!tag) return (console.error("Which release? node tools/local.mjs use <tag>"), 2);
    try {
      setInUse(home, tag);
    } catch (e) {
      console.error(`${e.message}. Installed: ${installed(home).map((r) => r.tag).join(", ") || "none"}`);
      return 1;
    }
    say(`${tag} is now the release in use. Restart serve if it is running.`);
    return 0;
  }
  if (command === "serve") {
    const tag = valueOf("--release") || inUse(home);
    if (!tag) return (console.error("No release installed yet: node tools/local.mjs --apply, from a checkout of a release tag."), 1);
    const root = join(releasesDir(home), tag);
    if (!existsSync(join(root, RELEASE_FILE))) return (console.error(`${tag} is not installed.`), 1);
    const port = Number(valueOf("--port") || DEFAULT_PORT);
    serve(root, { port }).then(
      (s) => say(`Serving ${tag} at http://localhost:${s.port}/ (this computer only). Ctrl+C stops it.`),
      (e) => {
        console.error(e.code === "EADDRINUSE" ? `Port ${port} is taken; try --port <another>.` : String(e));
        process.exitCode = 1;
      },
    );
    return undefined;
  }

  // install: a dry run unless --apply
  const apply = flag("--apply");
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  let problems = 0;
  const problem = (text) => {
    problems++;
    say(`  PROBLEM: ${text}`);
  };

  say("== Step 1: this checkout is a release");
  const rel = releaseProblems(root);
  for (const p of rel.problems) problem(p);
  if (!rel.problems.length) say(`  ${rel.tag} at ${rel.commit.slice(0, 12)}, the same commit as the tag on GitHub`);

  say("\n== Step 2: CI's verdict on the commit");
  const ci = rel.commit ? run("gh", ["run", "list", "--commit", rel.commit, "--json", "name,status,conclusion", "--limit", "20"], { cwd: root }) : null;
  if (!ci || ci.missing) say("  gh is not installed; check the commit's CI on GitHub yourself before relying on it");
  else if (!ci.ok) say(`  gh could not say (signed in? gh auth login):\n${tail(ci, 3)}`);
  else {
    const runs = JSON.parse(ci.out || "[]");
    if (!runs.length) problem("CI has not run on this commit");
    for (const r of runs) {
      say(`  ${r.name}: ${r.status === "completed" ? r.conclusion : r.status}`);
      if (r.status !== "completed") problem(`CI's ${r.name} has not finished`);
      else if (r.conclusion !== "success") problem(`CI's ${r.name} did not pass`);
    }
  }

  say("\n== Step 3: build the sheet reader to WASM, install the app's packages, check and build");
  const app = join(root, "app");
  const toolchain = wasmProblems();
  for (const p of toolchain) problem(p);
  let built = !toolchain.length;
  if (built) {
    const w = buildWasm((cmd, args, opts) => run(cmd, args, opts), root);
    if (!w.ok) problem(`the WASM build failed:\n${w.err.trim().split("\n").slice(-15).map((l) => "    " + l).join("\n")}`);
    built = w.ok;
  }
  for (const [cmd, cargs, skip] of built ? [
    ["npm", ["ci", "--ignore-scripts"], false],
    ["npm", ["run", "check"], flag("--skip-tests")],
    ["npx", ["vite", "build"], false],
  ] : []) {
    if (skip) {
      say(`  skipped: ${cmd} ${cargs.join(" ")}`);
      continue;
    }
    const r = run(cmd, cargs, { cwd: app });
    if (!r.ok) {
      problem(`${cmd} ${cargs.join(" ")} failed:\n${tail(r)}`);
      break;
    }
  }

  say("\n== Step 4: install");
  const dist = join(app, "dist");
  if (problems) {
    say(`  ${problems} problem(s) above; nothing installed.`);
    return 1;
  }
  if (!apply) {
    say(`  Dry run: would install ${rel.tag} into ${join(releasesDir(home), rel.tag)} and put it in use.`);
    say("  Run again with --apply to install it.");
    return 0;
  }
  install(home, dist, { tag: rel.tag, commit: rel.commit, version: rel.tag.slice(1) });
  say(`  Installed ${rel.tag} into ${join(releasesDir(home), rel.tag)}; it is the release in use.`);
  say("  Start it with: node tools/local.mjs serve");
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = main(process.argv);
  if (code !== undefined) process.exitCode = code;
}
