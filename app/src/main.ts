import { probe, tierFor, type Capabilities } from "./platform/capabilities";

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

probe().then(show, (error: unknown) => {
  const status = document.getElementById("status");
  if (status) status.textContent = `The GPU probe failed: ${String(error)}`;
});
