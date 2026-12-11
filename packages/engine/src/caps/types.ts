/**
 * Capability record (docs/DRAWING_ENGINE_DESIGN.md §4.2).
 *
 * Every field is either measured on this device or explicitly "unknown". Nothing is assumed
 * from the browser name, and pen facts (pressure, tilt, hover) are never filled in until a
 * pen has actually been observed (M3).
 */

export type GpuCaps = {
  webgl2: boolean;
  /** Why WebGL2 isn't available (only set when webgl2 is false). */
  unavailableReason?: string;
  renderer: string | null; // unmasked if the browser allows it; for diagnostics only
  vendor: string | null;
  maxTextureSize: number;
  maxArrayTextureLayers: number;
  maxRenderbufferSize: number;
  maxSamples: number;
  maxViewportDims: [number, number];
  /** Fragment shaders support highp float (and its actual precision bits). */
  fragmentHighp: { supported: boolean; precisionBits: number };
  /** RGBA16F is color-renderable: extension enabled AND a framebuffer with it is complete. */
  halfFloatTarget: boolean;
  /** Which extension made half-float renderable, if any. */
  halfFloatVia: "EXT_color_buffer_half_float" | "EXT_color_buffer_float" | null;
  /** Blending on 32-bit float targets (not required; absent on iOS). */
  floatBlend32: boolean;
  /** GPU timer queries (often disabled by browsers; perf harness only). */
  timerQuery: boolean;
  /** Context attribute `desynchronized` was honoured (low-latency path, Chromium). */
  desynchronized: boolean;
  extensions: string[];
};

export type InputApiCaps = {
  pointerEvents: boolean;
  coalescedEvents: boolean;
  predictedEvents: boolean;
  pointerRawUpdate: boolean;
  /** PointerEvent.altitudeAngle/azimuthAngle exist (values only meaningful for real pens). */
  altitudeAzimuth: boolean;
  /** Media queries describing the available pointers. */
  pointerFine: boolean;
  pointerCoarse: boolean;
  anyHover: boolean;
  maxTouchPoints: number;
  devicePixelRatio: number;
};

/** Pen facts are learned from real pen input only (M3). Until then they stay unknown. */
export type PenObservation = {
  seen: boolean;
  pressure: "unknown" | "real" | "binary";
  tilt: "unknown" | "real" | "none";
  twist: boolean | "unknown";
  hover: boolean | "unknown";
};

export type WorkerWebGLCaps = {
  /** The module worker loaded and answered (proves worker bundling). */
  workerLoaded: boolean;
  /** OffscreenCanvas.getContext("webgl2") succeeded *inside* the worker. */
  webgl2InWorker: boolean;
  /** Pixel read back inside the worker after a clear (RGBA bytes), or null. */
  clearReadback: number[] | null;
  error: string | null;
};

export type Capabilities = {
  gpu: GpuCaps;
  input: InputApiCaps;
  pen: PenObservation;
  worker: WorkerWebGLCaps;
  userAgent: string;
  measuredAt: string;
};
