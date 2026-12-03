/**
 * The startup probe (decision 11): what this machine's GPU and browser can do, and which quality tier
 * the app runs at. Tiers are chosen from measured limits, never from the platform's name.
 */

export type Tier = "unsupported" | "view-only" | "standard" | "heavy";

export interface Capabilities {
  /** WebGPU adapter found. */
  webgpu: boolean;
  /** SharedArrayBuffer is usable, so threaded WASM can run (needs COOP and COEP). */
  crossOriginIsolated: boolean;
  /** Logical cores the browser reports. */
  cores: number;
  /** The adapter's largest storage buffer binding, in bytes (0 without WebGPU). */
  maxStorageBufferBindingSize: number;
  /** The adapter's largest buffer, in bytes (0 without WebGPU). */
  maxBufferSize: number;
  /** Whether shaders can use 16-bit floats. */
  shaderF16: boolean;
  /** Whether subgroup operations are available. */
  subgroups: boolean;
  /** The adapter's vendor and architecture, for display only. */
  adapterDescription: string;
}

const MiB = 1024 * 1024;

/** Minimums for each tier. A machine gets the highest tier whose every minimum it meets. */
export const TIER_MINIMUMS = {
  "view-only": { maxStorageBufferBindingSize: 128 * MiB },
  standard: { maxStorageBufferBindingSize: 1024 * MiB, shaderF16: true, crossOriginIsolated: true, cores: 4 },
  heavy: { maxStorageBufferBindingSize: 2048 * MiB, shaderF16: true, crossOriginIsolated: true, cores: 8 },
} as const;

/** The tier these capabilities support. */
export function tierFor(c: Capabilities): Tier {
  if (!c.webgpu || c.maxStorageBufferBindingSize < TIER_MINIMUMS["view-only"].maxStorageBufferBindingSize) {
    return "unsupported";
  }
  const meets = (m: { maxStorageBufferBindingSize: number; shaderF16: boolean; crossOriginIsolated: boolean; cores: number }) =>
    c.maxStorageBufferBindingSize >= m.maxStorageBufferBindingSize &&
    (!m.shaderF16 || c.shaderF16) &&
    (!m.crossOriginIsolated || c.crossOriginIsolated) &&
    c.cores >= m.cores;
  if (meets(TIER_MINIMUMS.heavy)) return "heavy";
  if (meets(TIER_MINIMUMS.standard)) return "standard";
  return "view-only";
}

/**
 * True for a GPU emulated in software (Chrome's SwiftShader, Mesa's llvmpipe, a browser's fallback adapter).
 * It runs WebGPU slowly and, headless, can lose its device mid-frame, so drawing prefers WebGL 2 there.
 */
export function isSoftwareAdapter(info: { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean }): boolean {
  if (info.isFallbackAdapter === true) return true;
  return /swiftshader|llvmpipe|softpipe|software/i.test([info.vendor, info.architecture, info.description].join(" "));
}

/** Probe the running browser. Asks for the high-performance adapter, so a laptop with two GPUs uses the
 * discrete one. */
export async function probe(): Promise<Capabilities> {
  const base = {
    crossOriginIsolated: globalThis.crossOriginIsolated === true,
    cores: navigator.hardwareConcurrency || 1,
  };
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) {
    return {
      ...base,
      webgpu: false,
      maxStorageBufferBindingSize: 0,
      maxBufferSize: 0,
      shaderF16: false,
      subgroups: false,
      adapterDescription: "no WebGPU adapter",
    };
  }
  const info = adapter.info;
  return {
    ...base,
    webgpu: true,
    maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
    maxBufferSize: adapter.limits.maxBufferSize,
    shaderF16: adapter.features.has("shader-f16"),
    subgroups: adapter.features.has("subgroups"),
    adapterDescription: [info.vendor, info.architecture].filter(Boolean).join(" ") || "unknown adapter",
  };
}
