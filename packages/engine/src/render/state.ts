/**
 * GL state cache (Perf §8.3): skips redundant WebGL calls, which carry a high per-call cost.
 * Every state change in the renderer goes through here; after a context restore, `reset()`
 * forgets everything because the new context starts from defaults.
 */
export type BlendMode =
  "off" | "over" | "max" | "replace" | "erase" | "multiply" | "screen" | "add";

type GL = Pick<
  WebGL2RenderingContext,
  | "useProgram"
  | "bindVertexArray"
  | "bindFramebuffer"
  | "viewport"
  | "enable"
  | "disable"
  | "blendFunc"
  | "blendEquation"
  | "activeTexture"
  | "bindTexture"
  | "bindSampler"
  | "clearColor"
  | "FRAMEBUFFER"
  | "BLEND"
  | "ONE"
  | "ONE_MINUS_SRC_ALPHA"
  | "ZERO"
  | "DST_COLOR"
  | "ONE_MINUS_SRC_COLOR"
  | "FUNC_ADD"
  | "MAX"
  | "TEXTURE0"
>;

export class GLState {
  private program: WebGLProgram | null | undefined;
  private vao: WebGLVertexArrayObject | null | undefined;
  private fb: WebGLFramebuffer | null | undefined;
  private vp = "";
  private blend: BlendMode | undefined;
  private unit = -1;
  private readonly textures = new Map<string, WebGLTexture | null>();
  private readonly samplers = new Map<number, WebGLSampler | null>();
  private clear = "";
  /** Calls actually issued (for tests and the HUD). */
  calls = 0;
  skipped = 0;

  constructor(private readonly gl: GL) {}

  reset() {
    this.program = this.vao = this.fb = undefined;
    this.vp = this.clear = "";
    this.blend = undefined;
    this.unit = -1;
    this.textures.clear();
    this.samplers.clear();
  }

  private hit() {
    this.skipped++;
  }

  useProgram(p: WebGLProgram | null) {
    if (this.program === p) return this.hit();
    this.program = p;
    this.calls++;
    this.gl.useProgram(p);
  }

  bindVertexArray(v: WebGLVertexArrayObject | null) {
    if (this.vao === v) return this.hit();
    this.vao = v;
    this.calls++;
    this.gl.bindVertexArray(v);
  }

  bindFramebuffer(f: WebGLFramebuffer | null) {
    if (this.fb === f) return this.hit();
    this.fb = f;
    this.calls++;
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, f);
  }

  /** Call after attaching a different texture layer to the bound framebuffer elsewhere. */
  get boundFramebuffer() {
    return this.fb ?? null;
  }

  viewport(x: number, y: number, w: number, h: number) {
    const k = `${x},${y},${w},${h}`;
    if (this.vp === k) return this.hit();
    this.vp = k;
    this.calls++;
    this.gl.viewport(x, y, w, h);
  }

  setBlend(mode: BlendMode) {
    if (this.blend === mode) return this.hit();
    const gl = this.gl;
    const wasOn = this.blend !== undefined && this.blend !== "off";
    this.blend = mode;
    if (mode === "off") {
      this.calls++;
      gl.disable(gl.BLEND);
      return;
    }
    if (!wasOn) {
      this.calls++;
      gl.enable(gl.BLEND);
    }
    this.calls += 2;
    // Premultiplied "over"; "max" keeps the larger value per channel (dab accumulate "max",
    // Engine §4.5); "replace" writes the source (used with blending on for symmetry).
    // Premultiplied layer blends assume an opaque destination (the below cache and the frame
    // always are): multiply = s·d + d·(1−sa); screen = s + d − s·d; add = s + d (clamped).
    // "erase" removes coverage: d·(1−sa) (Engine §4.5, eraser merge).
    gl.blendEquation(mode === "max" ? gl.MAX : gl.FUNC_ADD);
    if (mode === "over") gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    else if (mode === "max" || mode === "add") gl.blendFunc(gl.ONE, gl.ONE);
    else if (mode === "erase") gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    else if (mode === "multiply") gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
    else if (mode === "screen") gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
    else gl.blendFunc(gl.ONE, gl.ZERO);
  }

  /**
   * Binds `tex` on `unit` and leaves `unit` active, so texture uploads and copies that follow
   * (which act on the *active* unit's binding) always reach `tex`.
   */
  bindTexture(unit: number, target: number, tex: WebGLTexture | null) {
    const k = `${unit}:${target}`;
    if (this.unit !== unit) {
      this.unit = unit;
      this.calls++;
      this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    }
    if (this.textures.has(k) && this.textures.get(k) === tex) return this.hit();
    this.textures.set(k, tex);
    this.calls++;
    this.gl.bindTexture(target, tex);
  }

  /** Forget a texture binding (e.g. after deleting the texture). */
  forgetTexture(tex: WebGLTexture) {
    for (const [k, t] of this.textures) if (t === tex) this.textures.delete(k);
  }

  bindSampler(unit: number, s: WebGLSampler | null) {
    if (this.samplers.has(unit) && this.samplers.get(unit) === s) return this.hit();
    this.samplers.set(unit, s);
    this.calls++;
    this.gl.bindSampler(unit, s);
  }

  clearColor(r: number, g: number, b: number, a: number) {
    const k = `${r},${g},${b},${a}`;
    if (this.clear === k) return this.hit();
    this.clear = k;
    this.calls++;
    this.gl.clearColor(r, g, b, a);
  }
}
