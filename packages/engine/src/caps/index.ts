import { probeWorkerWebGL } from "../host/worker-probe";
import { ENGINE_CONTEXT_ATTRIBUTES, probeGpu, unavailableGpu } from "./gpu";
import { detectInputApis, unobservedPen } from "./input";
import type { Capabilities, GpuCaps } from "./types";

export * from "./types";
export { ENGINE_CONTEXT_ATTRIBUTES, probeGpu, unavailableGpu } from "./gpu";
export { detectInputApis, unobservedPen, type InputEnv } from "./input";

/** Probes the GPU on a throwaway canvas and releases its context afterwards. */
export function detectGpu(doc: Document = document): GpuCaps {
  const canvas = doc.createElement("canvas");
  canvas.width = canvas.height = 8;
  const gl = canvas.getContext("webgl2", ENGINE_CONTEXT_ATTRIBUTES);
  if (!gl) return unavailableGpu("getContext('webgl2') returned null");
  try {
    return probeGpu(gl);
  } finally {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

/** Full capability record for this device (browser only). */
export async function detectCapabilities(): Promise<Capabilities> {
  const worker = await probeWorkerWebGL();
  return {
    gpu: detectGpu(),
    input: detectInputApis(),
    pen: unobservedPen(),
    worker,
    userAgent: navigator.userAgent,
    measuredAt: new Date().toISOString(),
  };
}
