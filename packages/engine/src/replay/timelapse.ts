/**
 * Timelapse: how a canvas was made, as frames of a short video, every line drawn the way it
 * was drawn.
 *
 * Every op carries its author (`by`) and when it was made (`t`: for a stroke, when the pen
 * lifted), and strokes keep the time between their samples. So the drawing can be replayed
 * in order, each stroke growing along its path at the pace it was drawn. Real time isn't
 * kept between strokes: pauses are cut short (thinking, a relay's swap, a snack break, a
 * night or a week before someone carries on), and so are pauses inside a stroke (the pen
 * held still on the screen). The whole thing is fitted into a length that grows with how
 * long people actually drew, from a few seconds for a quick sketch up to half a minute for
 * a long piece, however many days it took.
 *
 * `planTimelapse` is pure (testable without a GPU). `TimelapseDoc` is a second store, a copy
 * of the canvas with every layer emptied, that gets the ops back frame by frame. A stroke in
 * progress goes through the renderer's live-stroke path, the same one used while drawing,
 * and is committed as the real ops when it ends, so the last frame is the canvas exactly.
 */
import * as Y from "yjs";
import { brushSupported, DabGenerator, DabList } from "../brush/dabs";
import type { BrushParams } from "../brush/params";
import { createDocStore, type YDocStore } from "../doc/store";
import type { OpRecord } from "../doc/types";
import { decodeSamples, type DecodedSamples } from "../stroke/smp1";
import { concatSamples } from "../stroke/samples";

export type TimelapseOptions = {
  /** Frames per second of the video. Default 30. */
  fps?: number;
  /** Shortest and longest drawing part, seconds (before the intro and the hold). */
  minSeconds?: number;
  maxSeconds?: number;
  /** A pause between strokes longer than this (ms) counts as this long. */
  idleCapMs?: number;
  /** A pause inside a stroke (the pen held still) longer than this (ms) counts as this long. */
  strokePauseCapMs?: number;
  /** Blank paper before the first stroke, and the finished picture at the end, seconds. */
  introSeconds?: number;
  holdSeconds?: number;
};

/**
 * Something that appears in the video: a stroke (one op, or a long stroke's chain of ops),
 * drawn from `startFrame` to `endFrame`, or any other op (a fill, a picture, a shape),
 * which appears whole at `endFrame`.
 */
export type TimelapseAction = {
  kind: "stroke" | "op";
  layerId: string;
  ops: OpRecord[];
  /** The same stroke on other layers (an eraser set to "All layers"): added when it ends. */
  copies: { layerId: string; ops: OpRecord[] }[];
  by: string;
  startFrame: number;
  endFrame: number;
  /**
   * Stroke: ms from its first sample to each sample, on the shortened timeline (pauses
   * inside the stroke capped), null when it can't be decoded.
   */
  sampleMs: Float64Array | null;
  /** Where it starts on the shortened timeline, ms (see TimelapsePlan.msPerFrame). */
  at: number;
};

/** A stretch of the video drawn by one person (consecutive actions with the same author). */
export type TimelapseTurn = { by: string; fromFrame: number; toFrame: number };

export type TimelapsePlan = {
  fps: number;
  /** All frames, intro and hold included. */
  frames: number;
  /** First frame of the drawing part, and the first frame after it (the hold starts here). */
  drawFrom: number;
  holdFrom: number;
  actions: TimelapseAction[];
  turns: TimelapseTurn[];
  /** Drawing time after cutting pauses, ms: pen-down time plus the shortened gaps. */
  activeMs: number;
  /** Shortened-timeline ms per video frame. */
  msPerFrame: number;
};

export const TIMELAPSE_DEFAULTS = {
  fps: 30,
  minSeconds: 2,
  maxSeconds: 30,
  idleCapMs: 1500,
  strokePauseCapMs: 500,
  introSeconds: 0.5,
  holdSeconds: 2.5,
} as const;

/**
 * How long the drawing part lasts, seconds: grows with the square root of the drawing
 * time, so a 1-minute sketch gets about 12 s, a 3-minute relay about 18 s and 10 minutes
 * or more the maximum. Never slower than it was drawn: a few seconds of drawing play in
 * about that long (at least `min`), rather than being stretched out.
 */
export function timelapseSeconds(
  activeMs: number,
  min: number = TIMELAPSE_DEFAULTS.minSeconds,
  max: number = TIMELAPSE_DEFAULTS.maxSeconds,
): number {
  const minutes = Math.max(0, activeMs) / 60_000;
  return Math.min(max, Math.max(min, Math.min(4 + 8 * Math.sqrt(minutes), activeMs / 1000)));
}

/** An op's fields, read loosely (unknown kinds and invalid records included). */
const rec = (op: OpRecord) => op as Record<string, unknown>;

const opTime = (op: OpRecord): number | null =>
  typeof op.t === "number" && Number.isFinite(op.t) ? op.t : null;

/** A stroke chain's samples, one list (null if any part can't be read). */
function chainSamples(ops: OpRecord[]): DecodedSamples | null {
  try {
    return concatSamples(ops.map((o) => decodeSamples(rec(o).samples as Uint8Array)));
  } catch {
    return null;
  }
}

/**
 * ms from the first sample to each sample, each gap between samples counted as at most
 * `capMs` (no time channel: none).
 */
function sampleTimes(s: DecodedSamples | null, capMs = Infinity): Float64Array | null {
  if (!s || !s.dt) return null;
  const out = new Float64Array(s.n);
  let sum = 0;
  for (let i = 1; i < s.n; i++) {
    sum += Math.min(s.dt[i], capMs);
    out[i] = sum;
  }
  return out;
}

/** The last entry (a stroke's whole duration), 0 when there is none. */
const lastMs = (t: Float64Array | null) => (t && t.length ? t[t.length - 1] : 0);

/** Plans the frames: what appears when. Ops of deleted layers aren't shown. */
export function planTimelapse(store: YDocStore, opts: TimelapseOptions = {}): TimelapsePlan {
  const o = { ...TIMELAPSE_DEFAULTS, ...opts };
  const fps = Math.max(1, Math.round(o.fps));

  // 1. Actions, layer by layer, in stacking order: long strokes' chains joined. Each layer
  //    keeps its order; an op stamped earlier than the one before it on its layer (a clock
  //    that was behind, an op moved with the select tool) waits for it.
  // `start`/`end` are real (clock) times, used for the order and the gaps between actions;
  // `play` is how long the action takes on the shortened timeline.
  type Item = TimelapseAction & {
    start: number;
    end: number;
    play: number;
    layer: number;
    i: number;
  };
  const items: Item[] = [];
  store.layerIds().forEach((layerId, layer) => {
    let last = -Infinity;
    store.ops(layerId).forEach((op, i) => {
      const tail = items[items.length - 1];
      if (
        op.k === "stroke" &&
        tail?.layerId === layerId &&
        tail.kind === "stroke" &&
        typeof op.cont === "string" &&
        String(tail.ops[tail.ops.length - 1].id) === op.cont
      ) {
        tail.ops.push(op); // the next part of a long stroke
        return;
      }
      const end = Math.max(last, opTime(op) ?? last);
      last = end;
      items.push({
        kind: op.k === "stroke" ? "stroke" : "op",
        layerId,
        ops: [op],
        copies: [],
        by: typeof op.by === "string" ? op.by : "",
        startFrame: 0,
        endFrame: 0,
        sampleMs: null,
        at: 0,
        start: end,
        end,
        play: 0,
        layer,
        i,
      });
    });
  });
  // Ops with no time at all (none on the layer yet) start with the earliest known time.
  const known = items.filter((x) => Number.isFinite(x.end));
  const t0 = known.length ? Math.min(...known.map((x) => x.end)) : 0;
  for (const x of items) {
    if (!Number.isFinite(x.end)) x.end = t0;
    if (x.kind === "stroke") {
      // Placed in time by how long it really took (so it starts when the pen went down),
      // played with its pauses capped.
      const samples = chainSamples(x.ops);
      x.sampleMs = sampleTimes(samples, Math.max(0, o.strokePauseCapMs));
      x.start = x.end - lastMs(sampleTimes(samples));
      x.play = lastMs(x.sampleMs);
    } else x.start = x.end;
  }
  items.sort((a, b) => a.start - b.start || a.layer - b.layer || a.i - b.i);

  // 2. The same eraser stroke copied onto other layers is drawn once and added everywhere.
  const actions: Item[] = [];
  const seen = new Map<string, Item>();
  for (const x of items) {
    if (x.kind === "stroke") {
      const op = rec(x.ops[0]);
      const key = `${x.by}|${x.end}|${String(op.seed)}|${String(op.brush)}|${(op.samples as Uint8Array | undefined)?.byteLength}`;
      const first = seen.get(key);
      if (first && first.layerId !== x.layerId) {
        first.copies.push({ layerId: x.layerId, ops: x.ops });
        continue;
      }
      seen.set(key, x);
    }
    actions.push(x);
  }

  // 3. The shortened timeline: pen-down time is kept (its pauses capped), gaps are capped
  //    whether they lasted seconds or days, and strokes made at the same time by different
  //    people play one after the other.
  let clock = 0;
  let prevEnd = -Infinity;
  const spans = actions.map((a) => {
    if (prevEnd > -Infinity) clock += Math.min(o.idleCapMs, Math.max(0, a.start - prevEnd));
    const at = clock;
    clock += a.play;
    prevEnd = Math.max(prevEnd, a.end);
    return { at, end: clock };
  });
  const activeMs = clock;
  const drawFrom = Math.round(o.introSeconds * fps);
  const drawFrames = Math.max(
    1,
    Math.round(timelapseSeconds(activeMs, o.minSeconds, o.maxSeconds) * fps),
  );
  const n = actions.length;
  // With no time to go by (everything in one instant), actions are spread evenly.
  const msPerFrame = activeMs > 0 ? activeMs / drawFrames : 1;
  const frameAt = (ms: number, k: number) =>
    drawFrom +
    Math.min(
      drawFrames - 1,
      Math.floor(activeMs > 0 ? ms / msPerFrame + 1e-9 : n > 1 ? (k / (n - 1)) * drawFrames : 0),
    );
  const out: TimelapseAction[] = actions.map((a, k) => ({
    kind: a.kind,
    layerId: a.layerId,
    ops: a.ops,
    copies: a.copies,
    by: a.by,
    sampleMs: a.sampleMs,
    at: spans[k].at,
    startFrame: frameAt(spans[k].at, k),
    endFrame: frameAt(spans[k].end, k),
  }));
  const holdFrom = drawFrom + drawFrames;
  const frames = holdFrom + Math.round(o.holdSeconds * fps);

  const turns: TimelapseTurn[] = [];
  for (const a of out) {
    const last = turns[turns.length - 1];
    if (last && last.by === a.by) last.toFrame = a.endFrame;
    else turns.push({ by: a.by, fromFrame: a.startFrame, toFrame: a.endFrame });
  }
  return { fps, frames, drawFrom, holdFrom, actions: out, turns, activeMs, msPerFrame };
}

/** The renderer's live-stroke calls (a Renderer is one). */
export interface TimelapseLive {
  beginLiveStroke(
    layerId: string,
    brush: BrushParams,
    color: number,
    dabs: DabList,
    color2?: number,
  ): void;
  liveDabsAdded(): void;
  commitLiveStroke(opIds: readonly string[]): void;
  cancelLiveStroke(): void;
}

type Drawing = {
  action: TimelapseAction;
  samples: DecodedSamples;
  gen: DabGenerator;
  dabs: DabList;
  fed: number;
};

/**
 * The canvas being remade: a copy of `source` (settings, layers, brushes, pictures) with
 * every layer empty. `advanceTo(frame, live)` brings it to that frame.
 */
export class TimelapseDoc {
  readonly store: YDocStore;
  private next = 0;
  private drawing: Drawing | null = null;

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

  /** True once everything is back. */
  get done() {
    return this.next >= this.plan.actions.length;
  }

  /**
   * The pen of the stroke being drawn live: where it is (canvas px, the last sample drawn so
   * far) and who holds it. Null between strokes, before a stroke's first sample is drawn and
   * when nothing is drawn live (no `live` given to `advanceTo`).
   */
  pen(): { x: number; y: number; by: string } | null {
    const d = this.drawing;
    if (!d || d.fed === 0) return null;
    return { x: d.samples.x[d.fed - 1], y: d.samples.y[d.fed - 1], by: d.action.by };
  }

  /**
   * Brings the copy to `frame`: adds what has finished by then and, with `live` (the
   * renderer), draws the stroke in progress up to where its pen is. Without `live`, strokes
   * appear whole when they end. Returns whether anything changed.
   */
  advanceTo(frame: number, live?: TimelapseLive): boolean {
    const { actions } = this.plan;
    let changed = false;
    while (this.next < actions.length && actions[this.next].startFrame <= frame) {
      const a = actions[this.next];
      const animate = live && a.kind === "stroke" && a.endFrame > a.startFrame;
      if (a.endFrame <= frame || !animate) {
        if (a.endFrame > frame) break; // not animated: waits for its end
        this.finish(a, live);
        this.next++;
        changed = true;
        continue;
      }
      // In progress: draw it up to this frame.
      if (this.drawing?.action !== a) {
        const d = this.begin(a, live!);
        if (!d) break; // can't be drawn live: appears whole at its end
        this.drawing = d;
      }
      const d = this.drawing!;
      const reached = (frame - this.plan.drawFrom + 1) * this.plan.msPerFrame - a.at;
      const times = a.sampleMs!;
      let k = d.fed;
      while (k < d.samples.n && times[k] <= reached) k++;
      if (k > d.fed) {
        d.fed = k;
        d.gen.advance({ ...d.samples, n: k }, false, d.dabs);
        live!.liveDabsAdded();
        changed = true;
      }
      break;
    }
    return changed;
  }

  private begin(a: TimelapseAction, live: TimelapseLive): Drawing | null {
    const op = rec(a.ops[0]);
    const brush = this.store.brush(String(op.brush));
    const samples = chainSamples(a.ops);
    if (!brush || !samples || !a.sampleMs || !brushSupported(brush).ok) return null;
    if (typeof op.color !== "number" || typeof op.seed !== "number") return null;
    const dabs = new DabList();
    const color2 = typeof op.color2 === "number" ? op.color2 : op.color;
    live.beginLiveStroke(a.layerId, brush, op.color, dabs, color2);
    return { action: a, samples, gen: new DabGenerator(brush, op.seed), dabs, fed: 0 };
  }

  /** Adds an action's ops (and copies). A stroke drawn live is merged first, as when drawing. */
  private finish(a: TimelapseAction, live?: TimelapseLive) {
    const d = this.drawing;
    if (d && d.action === a && live) {
      d.gen.advance(d.samples, true, d.dabs);
      live.liveDabsAdded();
      live.commitLiveStroke(a.ops.map((o) => String(o.id)));
    }
    this.drawing = null;
    const layers = this.store._types.layers;
    this.store._transactRaw("remote", () => {
      for (const part of [{ layerId: a.layerId, ops: a.ops }, ...a.copies]) {
        const ops = layers.get(part.layerId)?.get("ops") as Y.Array<OpRecord> | undefined;
        ops?.push(part.ops);
      }
    });
  }

  destroy() {
    this.store.destroy();
    this.store.doc.destroy();
  }
}
