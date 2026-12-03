import { describe, expect, it } from "vitest";
import { isSoftwareAdapter, tierFor, type Capabilities } from "../src/platform/capabilities";

const MiB = 1024 * 1024;
const laptop: Capabilities = {
  webgpu: true,
  crossOriginIsolated: true,
  cores: 10,
  maxStorageBufferBindingSize: 2048 * MiB,
  maxBufferSize: 4096 * MiB,
  shaderF16: true,
  subgroups: true,
  adapterDescription: "example gpu",
};

describe("tierFor", () => {
  it("gives a capable, isolated machine the heavy tier", () => {
    expect(tierFor(laptop)).toBe("heavy");
  });

  it("drops to standard with fewer cores or a smaller buffer", () => {
    expect(tierFor({ ...laptop, cores: 4 })).toBe("standard");
    expect(tierFor({ ...laptop, maxStorageBufferBindingSize: 1024 * MiB })).toBe("standard");
  });

  it("is view-only without 16-bit floats or without isolation", () => {
    expect(tierFor({ ...laptop, shaderF16: false })).toBe("view-only");
    expect(tierFor({ ...laptop, crossOriginIsolated: false })).toBe("view-only");
  });

  it("is unsupported without WebGPU or below the smallest buffer", () => {
    expect(tierFor({ ...laptop, webgpu: false })).toBe("unsupported");
    expect(tierFor({ ...laptop, maxStorageBufferBindingSize: 64 * MiB })).toBe("unsupported");
  });
});

describe("software adapters", () => {
  it("are recognized by name or by the fallback flag", () => {
    expect(isSoftwareAdapter({ vendor: "google", architecture: "swiftshader" })).toBe(true);
    expect(isSoftwareAdapter({ vendor: "mesa", description: "llvmpipe (LLVM 17)" })).toBe(true);
    expect(isSoftwareAdapter({ vendor: "apple", architecture: "metal-3", isFallbackAdapter: true })).toBe(true);
    expect(isSoftwareAdapter({ vendor: "nvidia", architecture: "pascal" })).toBe(false);
  });
});
