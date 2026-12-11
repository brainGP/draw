/**
 * @drawtogether/engine: public entry point.
 *
 * Phase 3 milestone M0 contents: capability detection, WebGL2 helpers, the probe frame and
 * the worker probe. The drawing engine modules (doc, input, stroke, brush, render tiles,
 * history, tools, camera) arrive in M1–M8; see docs/PHASE_3_IMPLEMENTATION_PLAN.md.
 */
export * from "./caps";
export {
  createProgram,
  pixelsMatch,
  READBACK_TOLERANCE,
  readPixel,
  ShaderError,
  toByte,
} from "./render/gl";
export { renderProbeFrame, type ProbeFrameResult, type Rgba } from "./render/probe";
export { createProbeWorker, probeWorkerWebGL, type WorkerLike } from "./host/worker-probe";
export * as shaders from "./render/shaders/index.generated";
