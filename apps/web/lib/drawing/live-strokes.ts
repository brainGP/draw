"use client";

import { isTouchFirst, overlayDpr, TOUCH_OVERLAY_FRAME_MS } from "./pixel-ratio";
import type * as Engine from "@drawtogether/engine";
import type { LiveSlice } from "@/lib/rooms/connection";

/** How often a stroke in progress is sent (a slice per interval while drawing). */
export const LIVE_INTERVAL_MS = 90;
const MIN_STEP = 1.5; // canvas px between kept points
const MAX_SLICE_POINTS = 600;

export type LiveStyle = { color: number; size: number; opacity: number; erase: boolean };

/**
 * Sends the stroke you are drawing to the room as you draw: raw input samples (canvas px)
 * are thinned, batched and posted every ~90 ms. Fire-and-forget: a lost slice only makes
 * the others' preview coarser; the finished stroke always arrives as a canvas update.
 */
export class LiveSender {
  private strokeId: string | null = null;
  private seq = 0;
  private pts: number[] = [];
  private lastX = NaN;
  private lastY = NaN;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private style: LiveStyle | null = null;

  constructor(
    private readonly opts: {
      roomId: string;
      projectId: string;
      style: () => LiveStyle;
      enabled: () => boolean;
      fetchImpl?: typeof fetch;
    },
  ) {}

  sample(s: Engine.RawSample) {
    if (s.type === "hover") return;
    if (s.type === "down") {
      if (!this.opts.enabled()) return;
      this.strokeId = Math.random().toString(36).slice(2, 12);
      this.seq = 0;
      this.pts = [];
      this.style = this.opts.style();
      this.lastX = this.lastY = NaN;
      this.add(s.x, s.y, s.pressure);
      this.schedule();
      return;
    }
    if (!this.strokeId) return;
    if (s.type === "move") {
      this.add(s.x, s.y, s.pressure);
      this.schedule();
    } else {
      // up / cancel: the last slice says the stroke is over.
      this.send(true);
    }
  }

  /** The stroke ended without an up (tool switch, lost pointer): close it for the others. */
  end() {
    if (this.strokeId) this.send(true);
  }

  private add(x: number, y: number, p: number) {
    if (Math.hypot(x - this.lastX, y - this.lastY) < MIN_STEP) return;
    this.lastX = x;
    this.lastY = y;
    this.pts.push(
      Math.round(x * 10) / 10,
      Math.round(y * 10) / 10,
      Math.round((p || 0.5) * 100) / 100,
    );
    if (this.pts.length >= MAX_SLICE_POINTS * 3) this.send(false);
  }

  private schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.pts.length) this.send(false);
    }, LIVE_INTERVAL_MS);
  }

  private send(done: boolean) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const strokeId = this.strokeId;
    const style = this.style;
    if (!strokeId || !style) return;
    const body = {
      projectId: this.opts.projectId,
      strokeId,
      seq: this.seq++,
      pts: this.pts.splice(0),
      style,
      done,
    };
    if (done) this.strokeId = null;
    const f = this.opts.fetchImpl ?? fetch.bind(globalThis);
    void f(`/api/rooms/${this.opts.roomId}/live`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      keepalive: done,
    }).catch(() => {});
  }

  dispose() {
    this.end();
  }
}

type RemoteStroke = {
  userId: string;
  /** Every point received so far: x, y, pressure (canvas px). */
  pts: number[];
  /** How many points are on screen: grows smoothly toward pts.length (with a fraction). */
  shown: number;
  style: LiveStyle;
  seen: number;
  doneAt: number | null;
  /** When the finished stroke arrived as a canvas update: the preview fades from then. */
  settledAt: number | null;
  nextSeq: number;
  pending: Map<number, LiveSlice>;
};

/** Cross-fade from the preview to the real stroke once it has arrived. */
const SETTLE_FADE_MS = 220;
/** If the finished stroke never arrives (refused, offline), the preview still goes. */
const DONE_TIMEOUT_MS = 6_000;
/** A stroke that stops getting slices without a "done" (their tab closed). */
const STALE_MS = 4_000;
/** Points are played back over about one send interval, so motion is continuous. */
const PLAYBACK_MS = LIVE_INTERVAL_MS * 1.1;

/**
 * Draws other people's strokes in progress on a 2D overlay above the artboard: a smooth
 * round line in their colour (an approximation of the brush; the exact stroke replaces it
 * when it arrives) with their name at the tip. Slices arrive every ~90 ms; their points
 * are played back continuously instead of jumping in steps.
 */
export class RemoteLiveLayer {
  private readonly strokes = new Map<string, RemoteStroke>();
  private raf = 0;
  private last = 0;

  constructor(
    private readonly opts: {
      canvas: () => HTMLCanvasElement | null;
      camera: () => Engine.Camera | null;
      canvasToView: (c: Engine.Camera, p: { x: number; y: number }) => { x: number; y: number };
      person: (userId: string) => { name: string; color: string } | null;
      /** Upper bound on the overlay's pixel ratio (small preview canvases). */
      maxDpr?: number;
    },
  ) {}

  add(slice: LiveSlice) {
    const key = `${slice.userId}:${slice.strokeId}`;
    const now = performance.now();
    let s = this.strokes.get(key);
    if (!s) {
      s = {
        userId: slice.userId,
        pts: [],
        shown: 0,
        style: slice.style,
        seen: now,
        doneAt: null,
        settledAt: null,
        nextSeq: 0,
        pending: new Map(),
      };
      this.strokes.set(key, s);
    }
    // Slices can arrive out of order: apply them in sequence.
    s.pending.set(slice.seq, slice);
    while (s.pending.has(s.nextSeq)) {
      const next = s.pending.get(s.nextSeq)!;
      s.pending.delete(s.nextSeq);
      s.nextSeq++;
      for (const v of next.pts) s.pts.push(v);
      if (next.done) s.doneAt = now;
    }
    // A lost slice must not keep the stroke open forever.
    if (slice.done && s.doneAt === null) s.doneAt = now;
    s.seen = now;
    this.kick();
  }

  /** A change from `userId` arrived: their finished strokes are now drawn for real. */
  settle(userId?: string) {
    const now = performance.now();
    for (const s of this.strokes.values()) {
      if (s.doneAt !== null && s.settledAt === null && (!userId || s.userId === userId))
        s.settledAt = now;
    }
    this.kick();
  }

  get size() {
    return this.strokes.size;
  }

  private kick() {
    if (!this.raf) this.raf = requestAnimationFrame(this.frame);
  }

  /** Touch devices redraw the overlay at most every TOUCH_OVERLAY_FRAME_MS (set on first use). */
  private minFrameMs: number | null = null;

  private readonly frame = (t: number) => {
    this.raf = 0;
    this.minFrameMs ??= isTouchFirst() ? TOUCH_OVERLAY_FRAME_MS : 0;
    if (this.last && t - this.last < this.minFrameMs - 2) {
      this.kick(); // too soon: wait for a later frame (playback catches up by elapsed time)
      return;
    }
    const dt = this.last ? Math.min(100, t - this.last) : 16;
    this.last = t;
    const c = this.opts.canvas();
    const cam = this.opts.camera();
    if (!c || !cam) {
      this.last = 0;
      return;
    }
    const dpr = Math.min(overlayDpr(), this.opts.maxDpr ?? Infinity);
    const w = Math.round(c.clientWidth * dpr);
    const h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const now = performance.now();
    for (const [key, s] of this.strokes) {
      // Play back: close the gap to the received points over about one send interval;
      // once the stroke is done, catch up quickly.
      const total = s.pts.length / 3;
      const gap = total - s.shown;
      if (gap > 0) {
        const k = s.doneAt !== null ? Math.min(1, dt / 60) : Math.min(1, dt / PLAYBACK_MS);
        s.shown = Math.min(total, s.shown + Math.max(gap * k, Math.min(gap, 0.25)));
      }
      let fade = 1;
      if (s.settledAt !== null && s.shown >= total) {
        fade = 1 - (now - s.settledAt) / SETTLE_FADE_MS;
      } else if (s.doneAt !== null && now - s.doneAt > DONE_TIMEOUT_MS) {
        fade = 1 - (now - s.doneAt - DONE_TIMEOUT_MS) / SETTLE_FADE_MS;
      } else if (s.doneAt === null && now - s.seen > STALE_MS) {
        fade = 1 - (now - s.seen - STALE_MS) / SETTLE_FADE_MS;
      }
      if (s.settledAt !== null && s.shown < total) s.settledAt = now;
      if (fade <= 0) {
        this.strokes.delete(key);
        continue;
      }
      this.drawStroke(ctx, s, cam, fade);
    }
    if (this.strokes.size) this.kick();
    else this.last = 0;
  };

  private drawStroke(
    ctx: CanvasRenderingContext2D,
    s: RemoteStroke,
    cam: Engine.Camera,
    fade: number,
  ) {
    const pts = s.pts;
    const n = Math.floor(s.shown);
    if (n < 1) return;
    const scale = cam.scale;
    const col = s.style.color;
    const rgb = `${(col >> 16) & 255}, ${(col >> 8) & 255}, ${col & 255}`;
    const paint = s.style.erase
      ? `rgba(233, 233, 241, ${0.9 * fade})`
      : `rgba(${rgb}, ${Math.min(1, s.style.opacity) * fade})`;
    const width = (p: number) => Math.max(1, s.style.size * scale * Math.max(0.15, p));
    const at = (i: number) => this.opts.canvasToView(cam, { x: pts[i * 3], y: pts[i * 3 + 1] });
    // The visible points, plus the partly played segment toward the next one.
    const view: { x: number; y: number; w: number }[] = [];
    for (let i = 0; i < n; i++) view.push({ ...at(i), w: width(pts[i * 3 + 2]) });
    const frac = s.shown - n;
    if (frac > 0.01 && n < pts.length / 3) {
      const a = view[n - 1];
      const b = at(n);
      view.push({
        x: a.x + (b.x - a.x) * frac,
        y: a.y + (b.y - a.y) * frac,
        w: a.w + (width(pts[n * 3 + 2]) - a.w) * frac,
      });
    }
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = paint;
    ctx.fillStyle = paint;
    if (view.length === 1) {
      ctx.beginPath();
      ctx.arc(view[0].x, view[0].y, view[0].w / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // A smooth curve through the points: each piece runs from one midpoint to the next,
      // bending at the sample between them (no corners where slices meet).
      let from: { x: number; y: number } = view[0];
      for (let i = 1; i < view.length; i++) {
        const p = view[i];
        const last = i === view.length - 1;
        const to = last ? p : { x: (p.x + view[i + 1].x) / 2, y: (p.y + view[i + 1].y) / 2 };
        ctx.lineWidth = p.w;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        if (last) ctx.lineTo(to.x, to.y);
        else ctx.quadraticCurveTo(p.x, p.y, to.x, to.y);
        ctx.stroke();
        from = to;
      }
    }
    // Who is drawing: a name tag at the tip.
    const who = this.opts.person(s.userId);
    if (!who || s.doneAt !== null) return;
    const tip = view[view.length - 1];
    ctx.font = "600 12px system-ui, sans-serif";
    const label = who.name;
    const tw = ctx.measureText(label).width;
    const x = tip.x + 10;
    const y = tip.y + 10;
    ctx.globalAlpha = fade;
    ctx.fillStyle = who.color;
    ctx.beginPath();
    ctx.roundRect(x, y, tw + 14, 20, 10);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(label, x + 7, y + 14);
    ctx.globalAlpha = 1;
  }

  dispose() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.strokes.clear();
    const c = this.opts.canvas();
    c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
  }
}
