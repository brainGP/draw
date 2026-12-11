/** Small WebGL2 helpers shared by the renderer and the probes. */

export class ShaderError extends Error {
  constructor(
    message: string,
    readonly log: string,
  ) {
    super(message);
    this.name = "ShaderError";
  }
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new ShaderError("createShader failed", "");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "";
    gl.deleteShader(shader);
    const kind = type === gl.VERTEX_SHADER ? "vertex" : "fragment";
    throw new ShaderError(`${kind} shader failed to compile`, log);
  }
  return shader;
}

/** Compiles and links a program; throws ShaderError with the driver's log on failure. */
export function createProgram(gl: WebGL2RenderingContext, vert: string, frag: string) {
  const vs = compile(gl, gl.VERTEX_SHADER, vert);
  const fs = compile(gl, gl.FRAGMENT_SHADER, frag);
  const program = gl.createProgram();
  if (!program) throw new ShaderError("createProgram failed", "");
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? "";
    gl.deleteProgram(program);
    throw new ShaderError("program failed to link", log);
  }
  return program;
}

/** Reads one RGBA8 pixel from the currently bound framebuffer (origin bottom-left). */
export function readPixel(gl: WebGL2RenderingContext, x: number, y: number): number[] {
  const out = new Uint8Array(4);
  gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
  return Array.from(out);
}

/**
 * Per-channel tolerance for GPU readback comparisons (docs/RENDERING_PERFORMANCE.md: 2/255).
 * GPUs may round or truncate when storing to RGBA8, so exact equality is not portable.
 */
export const READBACK_TOLERANCE = 2;

export function pixelsMatch(a: readonly number[], b: readonly number[], tol = READBACK_TOLERANCE) {
  return a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);
}

/** Converts a 0–1 color channel to the byte a RGBA8 framebuffer stores (round to nearest). */
export function toByte(v: number): number {
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
}
