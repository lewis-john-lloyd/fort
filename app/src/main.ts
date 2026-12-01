import { probe, tierFor, type Capabilities } from "./platform/capabilities";
import { mountReview } from "./review/view";

/** Show the probe's result. Text only, through textContent: the page never writes HTML from data. */
function show(c: Capabilities): void {
  const tier = tierFor(c);
  const status = document.getElementById("status");
  if (status) status.textContent = `This machine runs fort at the "${tier}" tier.`;
  const list = document.getElementById("capabilities");
  if (!list) return;
  const rows: Array<[string, string]> = [
    ["GPU", c.adapterDescription],
    ["Cross-origin isolated", c.crossOriginIsolated ? "yes" : "no"],
    ["Cores", String(c.cores)],
    ["Largest storage buffer", `${Math.round(c.maxStorageBufferBindingSize / (1024 * 1024))} MiB`],
    ["16-bit float shaders", c.shaderF16 ? "yes" : "no"],
    ["Subgroups", c.subgroups ? "yes" : "no"],
  ];
  for (const [term, value] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = term;
    const dd = document.createElement("dd");
    dd.textContent = value;
    list.append(dt, dd);
  }
}

/** One page, two views: the machine check, and the plan sheet review at #review. */
function route(): void {
  const main = document.querySelector("main");
  if (location.hash === "#review" && main) {
    main.classList.add("wide");
    mountReview(main);
    return;
  }
  probe().then(show, (error: unknown) => {
    const status = document.getElementById("status");
    if (status) status.textContent = `The GPU probe failed: ${String(error)}`;
  });
  showRelease();
}

/** Which release this is: an installed release carries release.json; anything else is a development build. */
function showRelease(): void {
  const el = document.getElementById("release");
  if (!el) return;
  fetch("/release.json", { cache: "no-cache" })
    .then((r) => (r.ok ? (r.json() as Promise<{ tag: string; commit: string }>) : null))
    .then(
      (rel) => {
        el.textContent = rel ? `Release ${rel.tag} (${rel.commit.slice(0, 12)})` : "Development build, not a release";
      },
      () => {
        el.textContent = "Development build, not a release";
      },
    );
}

window.addEventListener("hashchange", () => location.reload());
route();
