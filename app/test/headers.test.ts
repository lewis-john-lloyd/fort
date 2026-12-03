import { describe, expect, it } from "vitest";
import { CONNECT_ORIGINS, CONTENT_SECURITY_POLICY, DEV_HEADERS, PRODUCTION_HEADERS } from "../src/platform/headers";

/** The policy as a map of directive to its sources. */
function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((d) => {
      const [name = "", ...sources] = d.trim().split(/\s+/);
      return [name, sources];
    }),
  );
}

describe("the production Content Security Policy", () => {
  const csp = directives(CONTENT_SECURITY_POLICY);

  it("reaches only the app's origin and Google's Drive and token endpoints", () => {
    expect(CONNECT_ORIGINS).toEqual(["https://www.googleapis.com", "https://oauth2.googleapis.com"]);
    expect(csp.get("connect-src")).toEqual(["'self'", ...CONNECT_ORIGINS]);
  });

  it("loads scripts only from the app's origin, with WASM but no eval and nothing inline", () => {
    expect(csp.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/'unsafe-inline'|'unsafe-eval'|https?:\/\/(?!www\.googleapis|oauth2\.googleapis)/);
  });

  it("requires Trusted Types and forbids plugins, framing, base and form targets", () => {
    expect(csp.get("require-trusted-types-for")).toEqual(["'script'"]);
    // one policy, by name, never 'allow-duplicates'
    expect(csp.get("trusted-types")).toEqual(["fort-worker"]);
    expect(csp.get("object-src")).toEqual(["'none'"]);
    expect(csp.get("frame-ancestors")).toEqual(["'none'"]);
    expect(csp.get("base-uri")).toEqual(["'none'"]);
    expect(csp.get("form-action")).toEqual(["'none'"]);
  });
});

describe("the served headers", () => {
  it("isolate the page across origins, so threaded WASM can run", () => {
    for (const headers of [PRODUCTION_HEADERS, DEV_HEADERS]) {
      expect(headers["Cross-Origin-Opener-Policy"]).toBe("same-origin");
      expect(headers["Cross-Origin-Embedder-Policy"]).toBe("require-corp");
    }
  });

  it("relax the policy in development only for inline styles and Trusted Types", () => {
    const dev = directives(DEV_HEADERS["Content-Security-Policy"] ?? "");
    expect(dev.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(dev.has("require-trusted-types-for")).toBe(false);
    expect(dev.get("connect-src")).toEqual(directives(CONTENT_SECURITY_POLICY).get("connect-src"));
    expect(dev.get("script-src")).toEqual(directives(CONTENT_SECURITY_POLICY).get("script-src"));
  });
});
