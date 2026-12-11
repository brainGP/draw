import type { GpuCaps } from "./types";

/** Context attributes the engine renders with (Engine §4.6). */
export const ENGINE_CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: true,
  premultipliedAlpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
  desynchronized: true,
  powerPreference: "high-performance",
};

export function unavailableGpu(reason: string): GpuCaps {
  return {
    webgl2: false,
    unavailableReason: reason,
    renderer: null,
    vendor: null,
    maxTextureSize: 0,
    maxArrayTextureLayers: 0,
    maxRenderbufferSize: 0,
    maxSamples: 0,
    maxViewportDims: [0, 0],
    fragmentHighp: { supported: false, precisionBits: 0 },
    halfFloatTarget: false,
    halfFloatVia: null,
    floatBlend32: false,
    timerQuery: false,
    desynchronized: false,
    extensions: [],
  };
}

/**
 * Tests whether RGBA16F is actually renderable: the extension being *listed* is not enough
 * (some drivers list it and then fail framebuffer completeness), so this creates a tiny
 * texture, attaches it and checks the framebuffer. All GL objects are deleted afterwards and
 * the previous framebuffer binding is restored.
 */
function testHalfFloatTarget(gl: WebGL2RenderingContext): GpuCaps["halfFloatVia"] {
  const via = gl.getExtension("EXT_color_buffer_float")
    ? "EXT_color_buffer_float"
    : gl.getExtension("EXT_color_buffer_half_float")
      ? "EXT_color_buffer_half_float"
      : null;
  if (!via) return null;

  const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
  const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
  const tex = gl.createTexture();
  const fb = gl.createFramebuffer();
  let ok = false;
  try {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(tex);
  }
  return ok ? via : null;
}

/** Reads GPU capabilities from a live WebGL2 context. Never guesses from the user agent. */
export function probeGpu(gl: WebGL2RenderingContext): GpuCaps {
  const extensions = (gl.getSupportedExtensions() ?? []).slice().sort();
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const precision = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
  const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | number[] | null;
  const halfFloatVia = testHalfFloatTarget(gl);
  const attrs = gl.getContextAttributes();

  return {
    webgl2: true,
    renderer: debug
      ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER)),
    vendor: debug
      ? String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL))
      : String(gl.getParameter(gl.VENDOR)),
    maxTextureSize: Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)),
    maxArrayTextureLayers: Number(gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS)),
    maxRenderbufferSize: Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)),
    maxSamples: Number(gl.getParameter(gl.MAX_SAMPLES)),
    maxViewportDims: viewport ? [Number(viewport[0]), Number(viewport[1])] : [0, 0],
    fragmentHighp: {
      supported: Boolean(precision && precision.precision > 0),
      precisionBits: precision?.precision ?? 0,
    },
    halfFloatTarget: halfFloatVia !== null,
    halfFloatVia,
    floatBlend32: extensions.includes("EXT_float_blend"),
    timerQuery: extensions.includes("EXT_disjoint_timer_query_webgl2"),
    // Only true when the browser reports the attribute back as honoured.
    desynchronized: Boolean((attrs as { desynchronized?: boolean } | null)?.desynchronized),
    extensions,
  };
}
