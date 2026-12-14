/**
 * Timelapse: how a canvas was made, as frames of a short video.
 *
 * Every op carries its author (`by`) and when it was made (`t`), so the drawing can be
 * replayed in the order it happened. Real time isn't kept: pauses are cut short (a turn
 * waiting for the next player, a break for a snack) and the whole drawing is fitted into a
 * length that grows with how long people actually drew, from a few seconds for a quick
 * sketch up to half a minute for a long piece.
 *
 * `planTimelapse` is pure (testable without a GPU). `TimelapseDoc` is a second store, a copy
 * of the canvas with every layer emptied, that gets the ops back frame by frame; a renderer
 * watching it draws each new op on top of tiles it already has (the append path), so a frame
 * costs only what changed.
 */
import * as Y from "yjs";
import { createDocStore, type YDocStore } from "../doc/store";
import type { OpRecord } from "../doc/types";

export type TimelapseOptions = {
  /** Frames per second of the video. Default 30. */
  fps?: number;
  /** Shortest and longest drawing part, seconds (before the intro and the hold). */
  minSeconds?: number;
  maxSeconds?: number;
  /** A pause longer than this (ms) counts as this long: waiting isn't drawing. */
  idleCapMs?: number;
  /** Blank paper before the first stroke, and the finished picture at the end, seconds. */
  introSeconds?: number;
  holdSeconds?: number;
};

export type TimelapseEvent = {
  layerId: string;
  op: OpRecord;
  by: string;
  /** The frame on which it appears. */
  frame: number;
};

/** A stretch of the video drawn by one person (consecutive ops with the same author). */
export type TimelapseTurn = { by: string; fromFrame: number; toFrame: number };

export type TimelapsePlan = {
  fps: number;
  /** All frames, intro and hold included. */
  frames: number;
  /** First frame after the last op (the hold starts here). */
  holdFrom: number;
  events: TimelapseEvent[];
  turns: TimelapseTurn[];
  /** Drawing time after cutting pauses, ms. */
  activeMs: number;
};

export const TIMELAPSE_DEFAULTS = {
  fps: 30,
  minSeconds: 6,
  maxSeconds: 30,
  idleCapMs: 6000,
  introSeconds: 0.5,
  holdSeconds: 2.5,
} as const;

/**
 * How long the drawing part lasts, seconds: grows with the square root of the drawing
 * time, so a 1-minute sketch gets about 12 s, a 3-minute relay about 18 s and 10 minutes
 * or more the maximum.
 */
export function timelapseSeconds(
  activeMs: number,
  min: number = TIMELAPSE_DEFAULTS.minSeconds,
  max: number = TIMELAPSE_DEFAULTS.maxSeconds,
): number {
  const minutes = Math.max(0, activeMs) / 60_000;
  return Math.min(max, Math.max(min, 4 + 8 * Math.sqrt(minutes)));
}

const opTime = (op: OpRecord): number | null =>
  typeof op.t === "number" && Number.isFinite(op.t) ? op.t : null;

/** Plans the frames: which op appears when. Ops of deleted layers aren't shown. */
export function planTimelapse(store: YDocStore, opts: TimelapseOptions = {}): TimelapsePlan {
  const o = { ...TIMELAPSE_DEFAULTS, ...opts };
  const fps = Math.max(1, Math.round(o.fps));
  // Each layer keeps its order (that's the stacking order on the layer); across layers,
  // ops go by time. An op stamped earlier than the one before it on its layer (a clock
  // that was behind, an op moved with the select tool) waits for it.
  type Item = { layerId: string; op: OpRecord; by: string; t: number; layer: number; i: number };
  const items: Item[] = [];
  store.layerIds().forEach((layerId, layer) => {
    let last = -Infinity;
    store.ops(layerId).forEach((op, i) => {
      const t = Math.max(last, opTime(op) ?? last);
      last = t;
      items.push({ layerId, op, by: typeof op.by === "string" ? op.by : "", t, layer, i });
    });
  });
  // Ops with no time at all (none on the layer yet) start with the earliest known time.
  const known = items.filter((x) => Number.isFinite(x.t));
  const t0 = known.length ? Math.min(...known.map((x) => x.t)) : 0;
  for (const x of items) if (!Number.isFinite(x.t)) x.t = t0;
  items.sort((a, b) => a.t - b.t || a.layer - b.layer || a.i - b.i);

  // Drawing time: the gaps between ops, each cut to the idle cap.
  const active: number[] = [];
  let sum = 0;
  items.forEach((x, k) => {
    if (k > 0) sum += Math.min(o.idleCapMs, Math.max(0, x.t - items[k - 1].t));
    active.push(sum);
  });
  const activeMs = sum;
  const intro = Math.round(o.introSeconds * fps);
  const drawFrames = Math.max(
    1,
    Math.round(timelapseSeconds(activeMs, o.minSeconds, o.maxSeconds) * fps),
  );
  const n = items.length;
  // Where each op lands: mostly by drawing time (fast bursts stay fast), partly by count
  // (so a run of ops made in the same millisecond, like an imported picture's pieces, still
  // spreads over a few frames instead of popping in).
  const events: TimelapseEvent[] = items.map((x, k) => {
    const byTime = activeMs > 0 ? active[k] / activeMs : n > 1 ? k / (n - 1) : 1;
    const byCount = n > 1 ? k / (n - 1) : 1;
    const p = 0.85 * byTime + 0.15 * byCount;
    return {
      layerId: x.layerId,
      op: x.op,
      by: x.by,
      frame: intro + Math.min(drawFrames - 1, Math.floor(p * drawFrames)),
    };
  });
  const holdFrom = intro + drawFrames;
  const frames = holdFrom + Math.round(o.holdSeconds * fps);

  const turns: TimelapseTurn[] = [];
  for (const e of events) {
    const last = turns[turns.length - 1];
    if (last && last.by === e.by) last.toFrame = e.frame;
    else turns.push({ by: e.by, fromFrame: e.frame, toFrame: e.frame });
  }
  return { fps, frames, holdFrom, events, turns, activeMs };
}

/**
 * The canvas being remade: a copy of `source` (settings, layers, brushes, pictures) with
 * every layer empty. `advanceTo(frame)` puts back the ops planned up to that frame.
 */
export class TimelapseDoc {
  readonly store: YDocStore;
  private next = 0;

  constructor(
    source: YDocStore,
    private readonly plan: TimelapsePlan,
  ) {
    const doc = new Y.Doc({ gc: true });
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(source.doc));
    this.store = createDocStore(doc);
    const layers = this.store._types.layers;
    this.store._transactRaw("remote", () => {
      for (const m of layers.values()) {
        const ops = m.get("ops") as Y.Array<OpRecord> | undefined;
        if (ops && ops.length > 0) ops.delete(0, ops.length);
      }
    });
  }

  /** True once every op is back. */
  get done() {
    return this.next >= this.plan.events.length;
  }

  /** Adds every op planned up to and including `frame`; returns how many were added. */
  advanceTo(frame: number): number {
    const { events } = this.plan;
    const start = this.next;
    let end = start;
    while (end < events.length && events[end].frame <= frame) end++;
    if (end === start) return 0;
    const layers = this.store._types.layers;
    this.store._transactRaw("remote", () => {
      for (let k = start; k < end; k++) {
        const e = events[k];
        const ops = layers.get(e.layerId)?.get("ops") as Y.Array<OpRecord> | undefined;
        ops?.push([e.op]);
      }
    });
    this.next = end;
    return end - start;
  }

  destroy() {
    this.store.destroy();
    this.store.doc.destroy();
  }
}
