import { cameraMatrix, invert } from "../camera/camera";
import type { Renderer } from "../render/renderer";
import type { BrushTool, StrokeChannels } from "../tools/brush-tool";
import { CLASSIFY_SAMPLES, PenClassifier, type PenEvent } from "./pressure";

/**
 * InputRouter (Engine §4.3, M3 scope): pointer events on the drawing surface → brush tool.
 *
 * - One drawing pointer at a time (primary button / pen tip / first touch); other pointers are
 *   ignored here. Gestures and palm rejection are the caller's (`accept`, `cancel()`).
 * - Coalesced events are read on every pointermove (high-rate pens); timestamps come from the
 *   events. `pointercancel` and `lostpointercapture` cancel the stroke (nothing is committed).
 * - Pressure is only ever the device's: pen strokes carry a pressure channel unless the pen is
 *   known to report binary pressure; mouse and touch strokes never do (no simulated pressure,
 *   no velocity "fake pressure"). On a session's first pen stroke the classifier hasn't
 *   decided yet, so up to 16 samples are held back until it can, then replayed.
 * - Input-handler work is O(samples) with no allocation of our own (P3); the browser's
 *   `getCoalescedEvents()` array is the only per-event allocation, and it isn't ours.
 */
export type RouterOptions = {
  renderer: Renderer;
  tool: BrushTool;
  classifier?: PenClassifier;
  onPenEvent?: (e: PenEvent) => void;
  /** Called after a stroke commits or cancels (UI refresh, tests). */
  onStroke?: (r: { committed: boolean; opIds?: string[]; pointerType: string }) => void;
  /** Called with every raw event when a trace is being recorded (dev trace recorder). */
  onRawSample?: (s: RawSample) => void;
  onError?: (err: unknown) => void;
  /**
   * Decides whether a pointerdown may start a stroke (M6): the workspace uses it for the
   * hand/eyedropper tools, space-drag panning, multi-touch gestures and palm rejection.
   * Events it rejects are left alone for the caller to handle.
   */
  accept?: (e: PointerEvent) => boolean;
};

export type RawSample = {
  type: "down" | "move" | "up" | "cancel" | "hover";
  pointerType: string;
  x: number; // canvas px
  y: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
  twist: number;
  buttons: number;
  t: number;
};

type Hold = Float64Array; // [x, y, p, tx, ty, tw, t] × CLASSIFY_SAMPLES

export class InputRouter {
  readonly classifier: PenClassifier;
  private pointerId: number | null = null;
  private pointerType = "";
  // Inverse camera (view CSS px → canvas px), cached per stroke.
  private m = [1, 0, 0, 1, 0, 0];
  private rectX = 0;
  private rectY = 0;
  private held: Hold = new Float64Array(CLASSIFY_SAMPLES * 7);
  private nHeld = 0;
  private holding = false;
  private started = false;
  private viewScale = 1;
  private destroyed = false;

  constructor(
    private readonly el: HTMLElement,
    private readonly opts: RouterOptions,
  ) {
    this.classifier = opts.classifier ?? new PenClassifier(opts.onPenEvent);
    el.addEventListener("pointerdown", this.onDown);
    el.addEventListener("pointermove", this.onMove);
    el.addEventListener("pointerup", this.onUp);
    el.addEventListener("pointercancel", this.onCancel);
    el.addEventListener("gotpointercapture", this.onGot);
    el.addEventListener("lostpointercapture", this.onLost);
  }

  destroy() {
    this.destroyed = true;
    this.opts.tool.cancel();
    this.el.removeEventListener("pointerdown", this.onDown);
    this.el.removeEventListener("pointermove", this.onMove);
    this.el.removeEventListener("pointerup", this.onUp);
    this.el.removeEventListener("pointercancel", this.onCancel);
    this.el.removeEventListener("gotpointercapture", this.onGot);
    this.el.removeEventListener("lostpointercapture", this.onLost);
  }

  private onDown = (e: PointerEvent) => {
    if (this.destroyed || this.pointerId !== null) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (!e.isPrimary) return;
    if (this.opts.accept && !this.opts.accept(e)) return;
    const rect = this.el.getBoundingClientRect();
    this.rectX = rect.left;
    this.rectY = rect.top;
    const cam = this.opts.renderer.camera;
    const inv = invert(cameraMatrix(cam));
    for (let i = 0; i < 6; i++) this.m[i] = inv[i];
    this.viewScale = cam.scale;
    this.pointerId = e.pointerId;
    this.pointerType = e.pointerType;
    this.captured = false;
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // synthetic events in some test drivers have no capturable pointer
    }
    e.preventDefault();
    const pen = e.pointerType === "pen";
    if (pen) this.classifier.beginStroke();
    const cls = this.classifier.pen;
    // A first pen stroke waits for classification before choosing its channels.
    this.holding = pen && cls.pressure === "unknown";
    this.nHeld = 0;
    this.started = false;
    if (!this.holding) this.start();
    this.sample(e, "down");
  };

  private channels(): StrokeChannels {
    if (this.pointerType !== "pen") return { pressure: false, tilt: false, twist: false };
    const c = this.classifier.pen;
    return {
      pressure: c.pressure === "real" || (c.pressure === "unknown" && !this.heldAllBinary()),
      tilt: c.tilt === "real",
      twist: c.twist === true,
    };
  }

  private heldAllBinary() {
    for (let i = 0; i < this.nHeld; i++) {
      const p = this.held[i * 7 + 2];
      if (!(p === 0 || p === 0.5 || p === 1)) return false;
    }
    return true;
  }

  private start() {
    this.started = this.opts.tool.begin(this.channels(), this.viewScale);
    if (!this.started) this.release();
  }

  private onMove = (e: PointerEvent) => {
    if (this.destroyed) return;
    if (e.pointerId !== this.pointerId) {
      if (e.pointerType === "pen" && e.buttons === 0) this.classifier.observeHover();
      if (this.opts.onRawSample && this.pointerId === null) this.record(e, "hover");
      return;
    }
    const list = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : null;
    if (list && list.length > 0) for (let i = 0; i < list.length; i++) this.sample(list[i], "move");
    else this.sample(e, "move");
  };

  private onUp = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.sample(e, "up");
    if (this.holding) {
      this.holding = false;
      this.start();
      this.flushHeld();
    }
    const pointerType = this.pointerType;
    this.release();
    if (!this.started) return;
    try {
      const r = this.opts.tool.end();
      this.opts.onStroke?.({ committed: !!r, opIds: r?.opIds, pointerType });
    } catch (err) {
      this.opts.onError?.(err);
      this.opts.onStroke?.({ committed: false, pointerType });
    }
  };

  private onCancel = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.record(e, "cancel");
    this.cancel();
  };

  /** True once this stroke's own pointer capture was granted. */
  private captured = false;

  private onGot = (e: PointerEvent) => {
    if (e.pointerId === this.pointerId) this.captured = true;
  };

  /**
   * Capture lost mid-stroke (another element took it, the window lost it): cancel. A mouse
   * reuses pointerId 1, and the lost-capture event of the *previous* stroke's release can be
   * delivered after the next pointerdown; it arrives before this stroke's capture is granted,
   * so it's ignored instead of cancelling the new stroke.
   */
  private onLost = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId || !this.captured) return;
    this.cancel();
  };

  /** Cancels the stroke in progress (pointercancel, Escape). */
  cancel() {
    if (this.pointerId === null) return;
    const pointerType = this.pointerType;
    this.release();
    this.opts.tool.cancel();
    this.opts.onStroke?.({ committed: false, pointerType });
  }

  private release() {
    const id = this.pointerId;
    this.pointerId = null;
    this.holding = false;
    if (id !== null && this.el.hasPointerCapture?.(id)) {
      try {
        this.el.releasePointerCapture(id);
      } catch {
        /* already released */
      }
    }
  }

  private sample(e: PointerEvent, type: "down" | "move" | "up") {
    const m = this.m;
    const vx = e.clientX - this.rectX;
    const vy = e.clientY - this.rectY;
    const x = m[0] * vx + m[2] * vy + m[4];
    const y = m[1] * vx + m[3] * vy + m[5];
    const pen = this.pointerType === "pen";
    // Pointer Events report pressure 0 while hovering and on pointerup; the tip's last real
    // value is kept for "up" (its position still counts; its zero pressure isn't a reading).
    const p = e.pressure;
    const tiltX = pen ? e.tiltX || 0 : 0;
    const tiltY = pen ? e.tiltY || 0 : 0;
    const twist = pen ? e.twist || 0 : 0;
    if (this.opts.onRawSample) this.record(e, type);
    if (type === "up") return; // up's position equals the last move; pressure is 0 by spec
    if (pen) this.classifier.observe(p, tiltX, tiltY, twist);
    if (this.holding) {
      const o = this.nHeld * 7;
      const h = this.held;
      h[o] = x;
      h[o + 1] = y;
      h[o + 2] = p;
      h[o + 3] = tiltX;
      h[o + 4] = tiltY;
      h[o + 5] = twist;
      h[o + 6] = e.timeStamp;
      this.nHeld++;
      if (this.nHeld >= CLASSIFY_SAMPLES || this.classifier.pen.pressure !== "unknown") {
        this.holding = false;
        this.start();
        this.flushHeld();
      }
      return;
    }
    if (this.started) {
      const v = this.opts.tool.input;
      v[0] = x;
      v[1] = y;
      v[2] = p;
      v[3] = tiltX;
      v[4] = tiltY;
      v[5] = twist;
      v[6] = e.timeStamp;
      this.opts.tool.moveInput();
    }
  }

  private flushHeld() {
    if (!this.started) return;
    const h = this.held;
    for (let i = 0; i < this.nHeld; i++) {
      const o = i * 7;
      this.opts.tool.move(h[o], h[o + 1], h[o + 2], h[o + 3], h[o + 4], h[o + 5], h[o + 6]);
    }
    this.nHeld = 0;
  }

  private record(e: PointerEvent, type: RawSample["type"]) {
    const m = this.m;
    const vx = e.clientX - this.rectX;
    const vy = e.clientY - this.rectY;
    this.opts.onRawSample?.({
      type,
      pointerType: e.pointerType,
      x: m[0] * vx + m[2] * vy + m[4],
      y: m[1] * vx + m[3] * vy + m[5],
      pressure: e.pressure,
      tiltX: e.tiltX || 0,
      tiltY: e.tiltY || 0,
      twist: e.twist || 0,
      buttons: e.buttons,
      t: e.timeStamp,
    });
  }
}
