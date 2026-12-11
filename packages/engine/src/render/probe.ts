import { createProgram, readPixel, toByte } from "./gl";
import { fullscreenVert, solidFrag } from "./shaders/index.generated";

export type Rgba = [number, number, number, number];

export type ProbeFrameResult = {
  clear: { expected: number[]; actual: number[] };
  /** A shader-drawn solid fill (proves the shader string pipeline compiles and runs). */
  shader: { expected: number[]; actual: number[] } | null;
  shaderError: string | null;
  glError: number;
};

/**
 * M0 spike: clears the drawing buffer to a known color and reads it back, then draws a
 * full-viewport triangle with the generated shaders and reads that back too. Readback
 * happens in the same task as drawing, so it works with `preserveDrawingBuffer: false`.
 * Colors are premultiplied (alpha 1 here, so identical).
 */
export function renderProbeFrame(
  gl: WebGL2RenderingContext,
  clearColor: Rgba = [51 / 255, 102 / 255, 153 / 255, 1],
  fillColor: Rgba = [204 / 255, 26 / 255, 77 / 255, 1],
): ProbeFrameResult {
  const w = gl.drawingBufferWidth;
  const h = gl.drawingBufferHeight;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, w, h);
  gl.clearColor(...clearColor);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const clear = { expected: clearColor.map(toByte), actual: readPixel(gl, w >> 1, h >> 1) };

  let shader: ProbeFrameResult["shader"] = null;
  let shaderError: string | null = null;
  try {
    const program = createProgram(gl, fullscreenVert, solidFrag);
    const vao = gl.createVertexArray();
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.uniform4f(gl.getUniformLocation(program, "uColor"), ...fillColor);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    shader = { expected: fillColor.map(toByte), actual: readPixel(gl, w >> 1, h >> 1) };
    gl.bindVertexArray(null);
    gl.useProgram(null);
    gl.deleteVertexArray(vao);
    gl.deleteProgram(program);
  } catch (err) {
    shaderError =
      err instanceof Error ? `${err.message}: ${(err as { log?: string }).log ?? ""}` : String(err);
  }
  return { clear, shader, shaderError, glError: gl.getError() };
}
