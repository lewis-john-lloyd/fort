// Tests for tools/local.mjs on made-up releases in a temporary folder: node --test "tools/test/*.test.mjs"
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { defaultHome, inUse, install, installed, KEEP, releaseProblems, serve, setInUse } from "../local.mjs";

const HEADERS = { "Content-Security-Policy": "default-src 'self'", "Cross-Origin-Opener-Policy": "same-origin" };

function fakeBuild(dir, page = "<!doctype html><title>Example</title>") {
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), page);
  writeFileSync(join(dir, "assets", "index-abc123.js"), "console.log(1);\n");
  writeFileSync(join(dir, "fort-headers.json"), JSON.stringify(HEADERS));
  return dir;
}

function get(port, path, method = "GET") {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port, path, method }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => ok({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", fail);
    req.end();
  });
}

describe("serving a release", () => {
  let tmp;
  let server;
  before(async () => {
    tmp = mkdtempSync(join(tmpdir(), "fort-local-"));
    const root = fakeBuild(join(tmp, "release"));
    writeFileSync(join(tmp, "secret.txt"), "outside the release\n");
    server = await serve(root, { port: 0, hosts: ["127.0.0.1"] });
  });
  after(async () => {
    await server.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("serves the page with the release's own headers", async () => {
    const r = await get(server.port, "/");
    assert.equal(r.status, 200);
    assert.match(r.body, /Example/);
    assert.equal(r.headers["content-type"], "text/html; charset=utf-8");
    assert.equal(r.headers["content-security-policy"], HEADERS["Content-Security-Policy"]);
    assert.equal(r.headers["cross-origin-opener-policy"], "same-origin");
    assert.equal(r.headers["cache-control"], "no-cache");
  });

  it("serves built assets as long-lived", async () => {
    const r = await get(server.port, "/assets/index-abc123.js");
    assert.equal(r.status, 200);
    assert.equal(r.headers["content-type"], "text/javascript; charset=utf-8");
    assert.match(r.headers["cache-control"], /immutable/);
  });

  it("never serves a file outside the release, or its headers file", async () => {
    for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt", "/fort-headers.json"]) {
      const r = await get(server.port, path);
      assert.equal(r.status, 404, path);
      assert.equal(r.headers["content-security-policy"], HEADERS["Content-Security-Policy"], path);
    }
  });

  it("answers only GET and HEAD", async () => {
    assert.equal((await get(server.port, "/", "POST")).status, 405);
    const head = await get(server.port, "/", "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.body, "");
  });
});

describe("installed releases", () => {
  it("installs, puts in use, keeps the newest few and rolls back", () => {
    const home = mkdtempSync(join(tmpdir(), "fort-home-"));
    const dist = fakeBuild(join(home, "dist"));
    try {
      const tags = ["v0.1.0", "v0.1.1", "v0.2.0", "v0.2.1", "v0.3.0", "v0.3.1"];
      for (const tag of tags) install(home, dist, { tag, commit: "0".repeat(40), version: tag.slice(1) });
      assert.equal(inUse(home), "v0.3.1");
      assert.deepEqual(
        installed(home).map((r) => r.tag),
        tags.slice(-(KEEP + 1)),
      );
      setInUse(home, "v0.2.1");
      assert.equal(inUse(home), "v0.2.1");
      assert.throws(() => setInUse(home, "v0.1.0"), /not installed/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses a build without its headers", () => {
    const home = mkdtempSync(join(tmpdir(), "fort-home-"));
    try {
      mkdirSync(join(home, "dist"));
      assert.throws(() => install(home, join(home, "dist"), { tag: "v0.1.0", commit: "0", version: "0.1.0" }), /fort-headers/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("lives outside the repo, per user", () => {
    assert.equal(defaultHome({ FORT_HOME: "/x/fort" }, "linux"), "/x/fort");
    assert.equal(defaultHome({ LOCALAPPDATA: "C:\\Users\\alex\\AppData\\Local" }, "win32"), join("C:\\Users\\alex\\AppData\\Local", "fort"));
    assert.match(defaultHome({}, "darwin"), /Application Support/);
  });
});

describe("is this checkout a release?", () => {
  const commit = "a".repeat(40);
  let root;
  before(() => {
    root = mkdtempSync(join(tmpdir(), "fort-repo-"));
    mkdirSync(join(root, "app"));
    writeFileSync(join(root, "app", "package.json"), JSON.stringify({ version: "0.2.0" }));
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  /** A fake git: answers by the first argument. */
  const git =
    ({ tag = "v0.2.0", dirty = "", remote = `${"b".repeat(40)}\trefs/tags/v0.2.0\n${commit}\trefs/tags/v0.2.0^{}` } = {}) =>
    (args) => {
      if (args[0] === "rev-parse") return { ok: true, out: commit };
      if (args[0] === "tag") return { ok: true, out: tag };
      if (args[0] === "status") return { ok: true, out: dirty };
      if (args[0] === "ls-remote") return { ok: true, out: remote };
      return { ok: false, out: "", err: "unexpected" };
    };

  it("accepts the owner's tag, at the same commit on GitHub", () => {
    assert.deepEqual(releaseProblems(root, { git: git() }), { problems: [], tag: "v0.2.0", commit });
  });

  it("names each problem", () => {
    assert.match(releaseProblems(root, { git: git({ tag: "" }) }).problems.join(), /no release tag/);
    assert.match(releaseProblems(root, { git: git({ dirty: " M app/src/main.ts" }) }).problems.join(), /uncommitted/);
    assert.match(releaseProblems(root, { git: git({ tag: "v0.3.0", remote: `${commit}\trefs/tags/v0.3.0` }) }).problems.join(), /version is 0.2.0/);
    assert.match(releaseProblems(root, { git: git({ remote: "" }) }).problems.join(), /not on GitHub/);
    assert.match(releaseProblems(root, { git: git({ remote: `${"c".repeat(40)}\trefs/tags/v0.2.0` }) }).problems.join(), /different commit/);
  });
});
