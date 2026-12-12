/**
 * @drawtogether/engine: public entry point.
 *
 * M0: capability detection, WebGL2 helpers, the probe frame and the worker probe.
 * M1: core (PRNG, pressure LUT, ids, hashing), the SMP1 sample codec, brush params and
 * hashing, and the document layer (DocStore on Yjs, validation, migrations, blob store,
 * local IndexedDB persistence). Rendering, input, tools and the camera arrive in M2–M8;
 * see docs/PHASE_3_IMPLEMENTATION_PLAN.md.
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
export { mulberry32, randomSeed } from "./core/prng";
export { bakePressureLut, LINEAR_CURVE, LUT_SIZE, sampleLut, type PressureCurve } from "./core/lut";
export { ID_RE, newId } from "./core/id";
export { blobHash, sha256 } from "./core/hash";
export { canonicalJSON } from "./core/canonical";
export * from "./stroke/smp1";
export { canonicalBrush, hashBrush, validateBrushParams, type BrushParams } from "./brush/params";
export * from "./doc";
// M2: renderer core, camera + HiDPI, PNG codec for patch blobs, generated test documents.
export * from "./camera/camera";
export * from "./camera/viewport";
export { decodePng, encodePng, PngError, type DecodedImage } from "./raster/png";
export {
  Renderer,
  type RendererOptions,
  type RendererStats,
  type RendererStatus,
} from "./render/renderer";
export {
  CHECKER,
  checkerCell,
  diffFrames,
  referenceFrame,
  type ReferenceScene,
} from "./render/reference";
export { planLayer, PENDING_REASON, type LayerPlan, type PatchSource } from "./render/sources";
export { TIER_GPU_BUDGET_MIB, tierTileBudget, TILE_SIZE, type Tier } from "./render/tiles";
export {
  generateDoc,
  patternImage,
  referenceSceneFor,
  type GeneratedDoc,
  type GenerateOptions,
} from "./dev/generate";
