/**
 * The HTTP headers the app must be served with. One source for the dev server, `vite preview` and, later,
 * the host's configuration. A test holds the policy (docs/safety.md): widening it is a visible change.
 *
 * - Cross-origin isolation (COOP and COEP) is what lets threaded WASM use SharedArrayBuffer.
 * - The Content Security Policy fixes what the page may load and reach: its own origin, plus Google's
 *   Drive API and token endpoints. No CDNs, no inline scripts, no third parties.
 */

/** Origins outside the app that the page may connect to: Google's APIs for Drive and tokens. */
export const CONNECT_ORIGINS = ["https://www.googleapis.com", "https://oauth2.googleapis.com"] as const;

const DIRECTIVES: ReadonlyArray<readonly [string, string]> = [
  ["default-src", "'self'"],
  // WASM compilation needs 'wasm-unsafe-eval'; plain eval stays forbidden
  ["script-src", "'self' 'wasm-unsafe-eval'"],
  ["style-src", "'self'"],
  ["img-src", "'self' blob: data:"],
  ["connect-src", ["'self'", ...CONNECT_ORIGINS].join(" ")],
  ["worker-src", "'self' blob:"],
  ["font-src", "'self'"],
  ["object-src", "'none'"],
  ["base-uri", "'none'"],
  ["form-action", "'none'"],
  ["frame-ancestors", "'none'"],
  ["require-trusted-types-for", "'script'"],
  // one named policy, which passes only the app's own worker scripts (src/platform/trusted.ts, decision 30)
  ["trusted-types", "fort-worker"],
];

/** The production Content Security Policy. */
export const CONTENT_SECURITY_POLICY = DIRECTIVES.map(([name, value]) => `${name} ${value}`).join("; ");

/** Headers for the built app (`vite preview` and the host). */
export const PRODUCTION_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

/**
 * Headers for the dev server: the same isolation, with the policy relaxed only where Vite's dev client
 * needs it (it injects styles inline and writes its error overlay through innerHTML). Never served in
 * production.
 */
export const DEV_HEADERS: Readonly<Record<string, string>> = {
  ...PRODUCTION_HEADERS,
  "Content-Security-Policy": DIRECTIVES.filter(([name]) => !name.includes("trusted-types"))
    .map(([name, value]) => `${name} ${name === "style-src" ? "'self' 'unsafe-inline'" : value}`)
    .join("; "),
};
