/**
 * @drawtogether/engine: public entry point.
 *
 * M0: capability detection, WebGL2 helpers, the probe frame and the worker probe.
 * M1: core (PRNG, pressure LUT, ids, hashing), the SMP1 sample codec, brush params and
 * hashing, and the document layer (DocStore on Yjs, validation, migrations, blob store,
 * local IndexedDB persistence). M2: renderer core and camera. M3: input router, pressure
 * classification, stroke filters, dab generator, stroke buffer and the brush tool. The rest
 * arrives in M4–M8;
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
export { toHex } from "./core/encoding";
export { canonicalJSON } from "./core/canonical";
export * from "./stroke/smp1";
export { canonicalBrush, hashBrush, validateBrushParams, type BrushParams } from "./brush/params";
export * from "./doc";
// M2: renderer core, camera + HiDPI, PNG codec for patch blobs, generated test documents.
export * from "./camera/camera";
export * from "./camera/viewport";
export { decodePng, encodePng, PngError, type DecodedImage } from "./raster/png";
export {
  DEFAULT_FILL,
  fillAlpha,
  fillPieces,
  fillPixels,
  FillTooDetailedError,
  floodMask,
  OpenFillAreaError,
  MAX_FILL_PIECES,
  type FillOptions,
  type FillPiece,
  type FillStyle,
} from "./raster/fill";
export {
  Renderer,
  SUPPORTED_LAYER_BLENDS,
  type RendererOptions,
  type RendererStats,
  type RendererStatus,
} from "./render/renderer";
export {
  CHECKER,
  checkerCell,
  diffFrames,
  referenceFrame,
  referenceStroke,
  type ReferenceScene,
} from "./render/reference";
export {
  planLayer,
  PENDING_REASON,
  type LayerPlan,
  type PatchSource,
  type RenderSource,
  type StrokeSource,
} from "./render/sources";
export { TIER_GPU_BUDGET_MIB, tierTileBudget, TILE_SIZE, type Tier } from "./render/tiles";
export {
  exportSize,
  exportTilePlan,
  MAX_EXPORT_PIXELS,
  MAX_EXPORT_SIDE,
  type ExportTile,
} from "./render/export";
export {
  generateDoc,
  patternImage,
  referenceSceneFor,
  type GeneratedDoc,
  type GenerateOptions,
} from "./dev/generate";
// M3: input + stroke + dabs.
export { brushSupported, DabGenerator, DabList, DAB_STRIDE, generateDabs } from "./brush/dabs";
export { SampleBuffer, concatSamples } from "./stroke/samples";
export { StrokeFilter, MAX_STABILIZER_PX, type FilterSettings } from "./stroke/filters";
export {
  cleanStroke,
  cleanupEpsilon,
  simplifyIndices,
  type CleanupSettings,
  type RawSample as CleanupSample,
} from "./stroke/cleanup";
export { PenClassifier, CLASSIFY_SAMPLES, type PenEvent } from "./input/pressure";
export { InkPredictor, PREDICT_LEAD_MS, PREDICT_MAX_PX, PREDICT_STALE_MS } from "./input/predict";
export {
  InputRouter,
  type InkPrediction,
  type RawSample,
  type RouterOptions,
  type StrokeDiscardReason,
  type StrokeResult,
} from "./input/router";
export {
  BrushTool,
  type BrushToolOptions,
  type CommitResult,
  type StrokeChannels,
  type StrokeRenderer,
} from "./tools/brush-tool";
export {
  apply as applyAffine,
  IDENTITY as IDENTITY_AFFINE,
  integerTranslation,
  invert as invertAffine,
  multiply as multiplyAffine,
  placedPatch,
  placedSource,
  transformedBBox,
  type PlacedSource,
} from "./render/placed";
export {
  opHits,
  opsBounds,
  opsInRect,
  pickOps,
  selectionItemCount,
  rotationOf,
  scaleOf,
  snapAffine,
  transformOps,
  withChains,
  type Rect as SelectRect,
  type Replacement,
  type TransformCtx,
} from "./doc/transform";
export { DEV_TEST_BRUSHES, devDabHashes } from "./dev/draw-fixtures";
export {
  BRUSH_FAMILIES,
  BRUSH_PRESETS,
  brushPreset,
  type BrushFamilyId,
  type BrushPreset,
  type BrushPresetId,
} from "./brush/presets";
export {
  lassoFillOp,
  pathArea,
  polygonBBox,
  polygonPatch,
  polygonPoints,
  simplifyPath,
  SHAPE_UNITS,
  type PolygonSource,
} from "./render/polygon";
export {
  planTimelapse,
  timelapseSeconds,
  TimelapseDoc,
  TIMELAPSE_DEFAULTS,
  type TimelapseAction,
  type TimelapseLive,
  type TimelapseOptions,
  type TimelapsePlan,
  type TimelapseTurn,
} from "./replay/timelapse";
export { shapeContour, geometricShapeOp, type ShapeKind } from "./tools/shape";
