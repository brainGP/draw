import { cameraMatrix, invert } from "../camera/camera";
import type { Renderer } from "../render/renderer";
import type { BrushTool, StrokeChannels } from "../tools/brush-tool";
import { InkPredictor } from "./predict";
import { CLASSIFY_SAMPLES, PenClassifier, type PenEvent } from "./pressure";

/**
 * InputRouter (Engine §4.3, M3 scope): pointer events on the drawing surface → brush tool.
 *
 * - One drawing pointer at a time (primary button / pen tip / first touch); other pointers are
 *   ignored here. Gestures and palm rejection are the caller's (`accept`, `cancel()`).
 * - Coalesced events are read on every pointermove (high-rate pens); timestamps come from the
 *   events. `pointercancel` cancels the stroke (nothing is committed). Losing capture doesn't:
 *   the stroke the user can see is kept and ends at release (see `onLost`).
 * - Pressure is only ever the device's: pen strokes carry a pressure channel unless the pen is
 *   known to report binary pressure; mouse and touch strokes never do. (Brushes with velocity
 *   dynamics simulate pressure from the recorded speed at dab time; see brush/dabs.ts.) On a session's first pen stroke the classifier hasn't
 *   decided yet, so samples are held until a non-binary pressure arrives (or 16 samples),
 *   then replayed. Capability observation continues; an active stroke keeps its channels.
 * - Input-handler work is O(samples) with no allocation of our own (P3); the browser's
 *   `getCoalescedEvents()` / `getPredictedEvents()` arrays are the only per-event allocations,
 *   and they aren't ours.
 * - Predicted ink (`onPredict`): after each pointermove of a stroke, where the pen will
 *   probably be a frame from now (the browser's prediction, else an extrapolation; see
 *   predict.ts), for a temporary tail drawn by the caller. Never fed to the tool: predictions
 *   are not samples, so they are never stored, sent or replayed.
 */
/**
 * Why a stroke wasn't committed: "empty" (no dabs), "pointercancel" (browser/OS took the
 * pointer), "lost-capture" (no longer produced: a lost capture keeps the stroke), "error"
 * (commit threw), or the
 * reason the caller passed to `cancel()` (tool switch, undo, Escape, pinch…).
 */
export type StrokeDiscardReason =
  "empty" | "pointercancel" | "lost-capture" | "error" | (string & {});

export type StrokeResult = {
  committed: boolean;
  opIds?: string[];
  pointerType: string;
  /** Only when not committed. */
  reason?: StrokeDiscardReason;
  /**
   * The stroke survived an input problem: its capture was lost mid-stroke, or its pointerup
   * never arrived (ended by a buttonless move or the next press). Diagnostics only.
   */
  recovered?: "lost-capture" | "missed-pointerup";
};

export type RouterOptions = {
  renderer: Renderer;
  tool: BrushTool;
  classifier?: PenClassifier;
  onPenEvent?: (e: PenEvent) => void;
  /** Called after a stroke commits or cancels (UI refresh, tests). */
  onStroke?: (r: StrokeResult) => void;
  /** Called with every raw event when a trace is being recorded (dev trace recorder). */
  onRawSample?: (s: RawSample) => void;
  onError?: (err: unknown) => void;
  /**
   * Decides whether a pointerdown may start a stroke (M6): the workspace uses it for the
   * hand/eyedropper tools, space-drag panning, multi-touch gestures and palm rejection.
   * Events it rejects are left alone for the caller to handle.
   */
  accept?: (e: PointerEvent) => boolean;
  /**
   * Predicted ink for the stroke in progress (view CSS px), after each pointermove; null when
   * it should be taken away (the stroke ended or was cancelled, or the pen stopped). The
   * object is reused between calls: read it, don't keep it.
   */
  onPredict?: (p: InkPrediction | null) => void;
};

/** The last raw pen position and where the pen will probably be next frame (view CSS px). */
export type InkPrediction = { rawX: number; rawY: number; x: number; y: number };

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
  private pressureAvailable = false;
  private pressureChannel = false;
  private tiltAvailable = false;
  private twistAvailable = false;
  private analogContact = false;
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
  private readonly eventRoot: Window | null;
  private readonly predictor = new InkPredictor();
  private readonly predOut = new Float64Array(2);
  private readonly prediction: InkPrediction = { rawX: 0, rawY: 0, x: 0, y: 0 };
  /** A prediction was handed out and not yet taken away. */
  private predicting = false;

  constructor(
    private readonly el: HTMLElement,
    private readonly opts: RouterOptions,
  ) {
    this.eventRoot = el.ownerDocument?.defaultView ?? null;
    this.classifier = opts.classifier ?? new PenClassifier(opts.onPenEvent);
    el.addEventListener("pointerdown", this.onDown);
    el.addEventListener("pointermove", this.onMove);
    el.addEventListener("pointerup", this.onUp);
    el.addEventListener("pointercancel", this.onCancel);
    el.addEventListener("gotpointercapture", this.onGot);
    el.addEventListener("lostpointercapture", this.onLost);
    this.eventRoot?.addEventListener("pointermove", this.onOutsideMove, true);
    this.eventRoot?.addEventListener("pointerup", this.onOutsideUp, true);
    this.eventRoot?.addEventListener("pointercancel", this.onOutsideCancel, true);
    this.eventRoot?.addEventListener("blur", this.onWindowBlur);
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
    this.eventRoot?.removeEventListener("pointermove", this.onOutsideMove, true);
    this.eventRoot?.removeEventListener("pointerup", this.onOutsideUp, true);
    this.eventRoot?.removeEventListener("pointercancel", this.onOutsideCancel, true);
    this.eventRoot?.removeEventListener("blur", this.onWindowBlur);
  }

  private onOutsideMove = (e: PointerEvent) => {
    if (e.target !== this.el) this.onMove(e);
  };
  private onOutsideUp = (e: PointerEvent) => {
    if (e.target !== this.el) this.onUp(e);
  };
  private onOutsideCancel = (e: PointerEvent) => {
    if (e.target !== this.el) this.onCancel(e);
  };
  private onWindowBlur = () => {
    if (!this.destroyed) this.finish();
  };

  private onDown = (e: PointerEvent) => {
    if (this.destroyed) return;
    if (this.pointerId !== null) {
      // The same mouse/pen pressing again: its pointerup was never delivered (released outside
      // the window, the OS took the pointer). Keep that stroke as drawn instead of joining the
      // new one onto it. A touch gets a new pointerId per finger; a *primary* touch means no
      // other finger is on the screen, so a touch stroke still open had lost its pointerup too.
      const sameDevice = e.pointerId === this.pointerId && e.pointerType !== "touch";
      const lostTouch = e.pointerType === "touch" && this.pointerType === "touch" && e.isPrimary;
      if (!sameDevice && !lostTouch) return;
      this.recovered ??= "missed-pointerup";
      this.finish();
    }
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
    this.recovered = undefined;
    this.recaptureTried = false;
    this.predictor.reset();
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // synthetic events in some test drivers have no capturable pointer
    }
    e.preventDefault();
    const pen = e.pointerType === "pen";
    this.pressureAvailable = pen && validPressure(e.pressure);
    this.analogContact =
      this.pressureAvailable && e.pressure !== 0 && e.pressure !== 0.5 && e.pressure !== 1;
    this.tiltAvailable = pen && Number.isFinite(e.tiltX) && Number.isFinite(e.tiltY);
    this.twistAvailable = pen && Number.isFinite(e.twist);
    if (pen) {
      this.classifier.beginStroke();
      // Observe contact before choosing channels, including tilt-only pens and a
      // driver recovering from a previous stroke's pressure-unavailable fallback.
      this.classifier.observe(e.pressure, e.tiltX || 0, e.tiltY || 0, e.twist || 0);
    }
    const cls = this.classifier.pen;
    // A first pen stroke waits for classification before choosing its channels.
    this.holding = this.pressureAvailable && cls.pressure === "unknown";
    this.nHeld = 0;
    this.started = false;
    if (!this.holding) this.start();
    this.sample(e, "down");
  };

  private channels(): StrokeChannels {
    if (this.pointerType !== "pen") return { pressure: false, tilt: false, twist: false };
    const c = this.classifier.pen;
    return {
      pressure:
        this.pressureAvailable &&
        (c.pressure === "real" ||
          this.analogContact ||
          (c.pressure === "unknown" && !this.heldAllBinary())),
      tilt: this.tiltAvailable && c.tilt === "real",
      twist: this.twistAvailable && c.twist === true,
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
    const channels = this.channels();
    this.pressureChannel = channels.pressure;
    this.started = this.opts.tool.begin(channels, this.viewScale);
    if (!this.started) this.release();
  }

  private onMove = (e: PointerEvent) => {
    if (this.destroyed) return;
    if (e.pointerId !== this.pointerId) {
      if (e.pointerType === "pen" && e.buttons === 0) this.classifier.observeHover();
      if (this.opts.onRawSample && this.pointerId === null) this.record(e, "hover");
      return;
    }
    // Buttons released without a pointerup reaching us: the stroke ended where we last saw it.
    if (e.buttons === 0 && e.pointerType !== "touch") {
      this.recovered ??= "missed-pointerup";
      this.finish();
      return;
    }
    // Capture was lost mid-stroke: take it back once (pointerup outside the canvas then still
    // reaches us). Once per stroke, so an engine that keeps dropping it can't make a loop.
    if (!this.captured && this.recovered === "lost-capture" && !this.recaptureTried) {
      this.recaptureTried = true;
      try {
        this.el.setPointerCapture(e.pointerId);
      } catch {
        // not capturable any more: moves over the canvas still arrive
      }
    }
    const list = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : null;
    if (list && list.length > 0) for (let i = 0; i < list.length; i++) this.sample(list[i], "move");
    else this.sample(e, "move");
    if (this.opts.onPredict) this.predict(e);
  };

  /** Hands the caller where the pen will probably be next frame (see `onPredict`). */
  private predict(e: PointerEvent) {
    const cb = this.opts.onPredict!;
    if (!this.started || this.holding || this.pointerId === null) return;
    const out = this.predOut;
    let ok = false;
    const list = typeof e.getPredictedEvents === "function" ? e.getPredictedEvents() : null;
    if (list && list.length > 0) {
      const p = list[list.length - 1];
      ok = this.predictor.fromPoint(p.clientX - this.rectX, p.clientY - this.rectY, out);
    }
    if (!ok) ok = this.predictor.extrapolate(out);
    if (!ok) {
      if (this.predicting) {
        this.predicting = false;
        cb(null);
      }
      return;
    }
    const p = this.prediction;
    p.rawX = this.predictor.lastX;
    p.rawY = this.predictor.lastY;
    p.x = out[0];
    p.y = out[1];
    this.predicting = true;
    cb(p);
  }

  private onUp = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.sample(e, "up");
    if (this.holding) {
      this.holding = false;
      this.start();
      this.flushHeld();
    }
    this.finishStroke();
  };

  /**
   * Ends the stroke in progress as if the pointer were lifted, keeping what was drawn
   * (switching tools mid-stroke). No-op when nothing is being drawn.
   */
  finish() {
    if (this.pointerId === null) return;
    if (this.holding) {
      this.holding = false;
      this.start();
      this.flushHeld();
    }
    this.finishStroke();
  }

  private finishStroke() {
    const pointerType = this.pointerType;
    const recovered = this.recovered;
    this.recovered = undefined;
    this.release();
    if (!this.started) return;
    this.started = false;
    try {
      const r = this.opts.tool.end();
      this.opts.onStroke?.(
        r
          ? { committed: true, opIds: r.opIds, pointerType, ...(recovered ? { recovered } : {}) }
          : { committed: false, pointerType, reason: "empty" },
      );
    } catch (err) {
      this.opts.onError?.(err);
      this.opts.onStroke?.({ committed: false, pointerType, reason: "error" });
    }
  }

  private onCancel = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.record(e, "cancel");
    this.cancel("pointercancel");
  };

  /** True once this stroke's own pointer capture was granted. */
  private captured = false;

  private onGot = (e: PointerEvent) => {
    if (e.pointerId === this.pointerId) this.captured = true;
  };

  /**
   * Capture lost mid-stroke (the browser released it: button released outside the page, the
   * window lost focus, a re-render, a browser extension…). The stroke on screen is kept: we
   * try to capture again (fails harmlessly once the button is up), and the stroke ends the
   * normal way: pointerup over the canvas, a buttonless move, or the next press. A mouse
   * reuses pointerId 1, and the lost-capture event of the *previous* stroke's release can be
   * delivered after the next pointerdown, before this stroke's capture is granted: ignored.
   */
  private onLost = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId || !this.captured) return;
    this.captured = false;
    // Capture is taken back on the next move with the button down (see onMove), never from
    // here: calling setPointerCapture inside a lostpointercapture handler hangs WebKit.
    // Without capture, moves over the canvas still arrive.
    this.recovered = "lost-capture";
  };

  private recaptureTried = false;

  /** Set when the stroke in progress survived an input problem (reported with the result). */
  private recovered: StrokeResult["recovered"];

  /** Cancels the stroke in progress (pointercancel, Escape, tool switch…), naming why. */
  cancel(reason: StrokeDiscardReason = "api") {
    if (this.pointerId === null) return;
    const pointerType = this.pointerType;
    this.release();
    this.opts.tool.cancel();
    this.opts.onStroke?.({ committed: false, pointerType, reason });
  }

  private release() {
    const id = this.pointerId;
    this.pointerId = null;
    this.holding = false;
    if (this.predicting) {
      this.predicting = false;
      this.opts.onPredict?.(null);
    }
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
    const hasPressure = validPressure(e.pressure);
    // A slot without a pressure channel still needs a numeric placeholder. It is
    // ignored by the brush/codec; never substitute a reading in a real-pressure stroke.
    const p = hasPressure ? e.pressure : 0;
    const tiltX = pen ? (e.tiltX ?? 0) : 0;
    const tiltY = pen ? (e.tiltY ?? 0) : 0;
    const twist = pen ? (e.twist ?? 0) : 0;
    if (this.opts.onRawSample) this.record(e, type);
    if (type === "up") return; // up's position equals the last move; pressure is 0 by spec
    // Missing optional channels use the channel-free fallback. A malformed
    // reading is not zero: reject it before it can affect prediction or input.
    if (!Number.isFinite(tiltX) || !Number.isFinite(tiltY) || !Number.isFinite(twist)) return;
    if (pen && !hasPressure && (this.holding || this.pressureChannel)) return;
    if (this.opts.onPredict) this.predictor.push(vx, vy, e.timeStamp);
    if (pen && type !== "down") this.classifier.observe(e.pressure, tiltX, tiltY, twist);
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
      if (
        this.nHeld >= CLASSIFY_SAMPLES ||
        this.classifier.pen.pressure !== "unknown" ||
        !this.heldAllBinary()
      ) {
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

function validPressure(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}
