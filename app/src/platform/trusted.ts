/**
 * The page's one Trusted Types policy (decision 30). The policy forbids handing a script URL to the browser
 * except through a named policy; this one passes only the app's own worker scripts, which the build puts
 * under /assets/ (and the dev server serves from /src/ and /node_modules/.vite/). Anything else, including
 * every other origin, is refused.
 */

export const WORKER_POLICY = "fort-worker";

/** The URL as an absolute same-origin URL if it is one of the app's own scripts, or an error. */
export function checkWorkerURL(url: string, origin: string): string {
  const u = new URL(url, origin);
  if (u.origin !== origin) throw new TypeError(`refused a worker from another origin: ${u.origin}`);
  if (!/^\/(assets|src|node_modules\/\.vite)\//.test(u.pathname)) throw new TypeError(`refused a worker outside the app's scripts: ${u.pathname}`);
  return u.href;
}

interface Policy {
  createScriptURL(url: string): unknown;
}

let policy: Policy | undefined;

/** A URL the Worker constructor accepts under Trusted Types: through the policy where the browser has it. */
export function workerScriptURL(url: string): string {
  const tt = (globalThis as { trustedTypes?: { createPolicy(name: string, rules: { createScriptURL(u: string): string }): Policy } }).trustedTypes;
  if (!tt) return checkWorkerURL(url, location.origin);
  policy ??= tt.createPolicy(WORKER_POLICY, { createScriptURL: (u) => checkWorkerURL(u, location.origin) });
  // a TrustedScriptURL, which the Worker constructor takes where its type says string
  return policy.createScriptURL(url) as string;
}
