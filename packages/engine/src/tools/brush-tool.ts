import { brushSupported, DabGenerator, DabList } from "../brush/dabs";
import { newId } from "../core/id";
import { randomSeed } from "../core/prng";
import type { PreparedBrush, YDocStore } from "../doc/store";
import type { KnownOp } from "../doc/types";
import type { Renderer } from "../render/renderer";
import { cleanStroke } from "../stroke/cleanup";
import { StrokeFilter } from "../stroke/filters";
import { SampleBuffer, SLOT } from "../stroke/samples";
import {
  CH_PRESSURE,
  CH_TILT,
  CH_TIME,
  CH_TWIST,
  encodeSamples,
  MAX_SAMPLES_PER_OP,
} from "../stroke/smp1";

/**
 * The brush tool's stroke session (Engine §4.3): filtered samples → quantized sample buffer →
 * incremental dab generator → renderer stroke buffer; on end, the filtered samples are
 * encoded (SMP1), the stroke is merged into the layer tiles and its op(s) are appended in one
 * local transaction (one undo step).
 *
 * Channels are decided per stroke from what the device actually reported (never invented):
 * `pressure` only for pen strokes whose pressure isn't known to be binary; `tilt`/`twist` only
 * for pens that reported them; `time` always (event timestamps).
 *
 * `move` allocates nothing in steady state (P3): buffers are reused across strokes.
 */
export type StrokeChannels = { pressure: boolean; tilt: boolean; twist: boolean };

/** The renderer calls the tool makes (a subset, so the tool can be tested without WebGL). */
export type StrokeRenderer = Pick<
  Renderer,
  "beginLiveStroke" | "liveDabsAdded" | "cancelLiveStroke" | "commitLiveStroke" | "invalidate"
>;

export type BrushToolOptions = {
  store: YDocStore;
  renderer: StrokeRenderer;
  /** Author id written to `op.by`. */
  author: string;
  /** Seed source (tests pass a fixed one). */
  seed?: () => number;
};

export type CommitResult = { opIds: string[]; samples: number; dabs: number } | null;

export class BrushTool {
  brush: PreparedBrush | null = null;
  /** Optional calibrated response for real pressure channels. Mouse/touch use `brush`. */
  penBrush: PreparedBrush | null = null;
  color = 0x000000;
  /** Second colour, used by blend brushes (dynamics.blend). */
  color2 = 0xffffff;
  layerId: string | null = null;
  /**
   * Line smoothing, 0 (off) – 1 (strong), on top of the brush's own filtering: while drawing
   * it strengthens the one-euro filter and pulls the brush on a short string (lazy brush);
   * on pointerup the stroke is simplified (RDP) and redrawn along a Catmull–Rom spline
   * (stroke/cleanup.ts). The cleaned stroke is what's committed and synced.
   */
  stabilize = 0;
  /**
   * Eraser on every layer: the other layers an eraser stroke also erases (besides
   * `layerId`), asked for when the stroke starts. Each gets its own copy of the stroke's ops
   * (same samples, seed and brush; new ids) in the same local transaction, so one undo puts
   * everything back and collaborators see the same result. Visible, unlocked, drawable layers
   * only; image layers are left alone. Null (default): the active layer only.
   */
  eraseAlso: (() => readonly string[]) | null = null;
  /**
   * The stroke in progress as it is drawn, for showing it to others live: called after the
   * filtered samples grow (samples `from` .. `samples.n` are new) and once when it ends
   * (`end`: "commit" or "cancel"; on commit the tail the stabilizer adds is included). `id`
   * is the id the stroke's first op gets when committed, so a live preview can be matched to
   * the saved stroke. These are the samples the brush draws; with line smoothing on, the
   * committed stroke is additionally cleaned up (stroke/cleanup.ts).
   */
  onLive:
    | ((id: string, samples: SampleBuffer, from: number, end: "commit" | "cancel" | null) => void)
    | null = null;
  private readonly filter = new StrokeFilter();
  private post = new SampleBuffer(CH_TIME, 1024);
  private viewScale = 1;
  private strokeStabilize = 0;
  private samples = new SampleBuffer(CH_TIME, 4096);
  private readonly dabs = new DabList(16384);
  private gen: DabGenerator | null = null;
  private seed = 0;
  /** Id of the current stroke's first op (chosen at begin, used at commit). */
  private headId = "";
  private active = false;
  private channels = CH_TIME;
  /** Strokes committed / cancelled (stats). */
  committed = 0;
  cancelled = 0;

  constructor(private readonly opts: BrushToolOptions) {}

  get drawing() {
    return this.active;
  }

  /** Samples committed so far in the current stroke (for tests). */
  get sampleBuffer(): SampleBuffer {
    return this.samples;
  }

  get dabList(): DabList {
    return this.dabs;
  }

  /** Whether the current brush can be drawn (M3: round tips without eraser/grain/velocity). */
  canDraw(): { ok: true } | { ok: false; reason: string } {
    if (!this.brush) return { ok: false, reason: "no brush" };
    if (!this.layerId) return { ok: false, reason: "no layer" };
    if (this.opts.store.readOnly) return { ok: false, reason: "read-only" };
    const layer = this.opts.store.layer(this.layerId);
    if (!layer || layer.deleted) return { ok: false, reason: "no layer" };
    if (layer.locked) return { ok: false, reason: "layer locked" };
    if (!layer.visible) return { ok: false, reason: "layer hidden" };
    return brushSupported(this.brush.params);
  }

  /**
   * Starts a stroke. `viewScale` is view px per canvas px (stabilizer radius is in screen px).
   * Returns false (and draws nothing) when the tool can't draw.
   */
  begin(ch: StrokeChannels, viewScale: number): boolean {
    this.cancel();
    if (!this.canDraw().ok) return false;
    const mask =
      CH_TIME |
      (ch.pressure ? CH_PRESSURE : 0) |
      (ch.tilt ? CH_TILT : 0) |
      (ch.twist ? CH_TWIST : 0);
    if (mask !== this.samples.channels) this.samples = new SampleBuffer(mask, 4096);
    this.samples.reset();
    this.channels = mask;
    this.dabs.clear();
    // The stroke keeps what it started with: changing brush, colour or layer mid-stroke
    // (async brush preparation, [ ] keys) must not store a stroke different from the one drawn.
    const brush = ch.pressure && this.penBrush ? this.penBrush : this.brush!;
    if (!brushSupported(brush.params).ok) return false;
    const blend = !!brush.params.dynamics.blend;
    this.stroke = {
      brush,
      color: this.color,
      color2: blend ? this.color2 : undefined,
      layerId: this.layerId!,
      also: brush.params.eraser && this.eraseAlso ? this.alsoLayers(this.eraseAlso()) : [],
    };
    const b = this.stroke.brush.params;
    const k = Math.min(1, Math.max(0, this.stabilize));
    this.strokeStabilize = k;
    this.viewScale = viewScale;
    this.filter.begin({
      smoothing: Math.max(b.smoothing, k * 0.9),
      stabilization: Math.max(b.stabilization, k * 0.3),
      viewScale,
    });
    this.seed = (this.opts.seed ?? randomSeed)() >>> 0;
    this.headId = newId();
    this.gen = new DabGenerator(b, this.seed);
    this.opts.renderer.beginLiveStroke(
      this.stroke.layerId,
      b,
      this.stroke.color,
      this.dabs,
      this.stroke.color2 ?? this.stroke.color,
    );
    this.active = true;
    return true;
  }

  /**
   * The input slot: [x, y, pressure, tiltX, tiltY, twist, t] (canvas px, 0–1, degrees, ms).
   * The router writes a sample here and calls `moveInput()`; passing doubles as arguments
   * would make V8 box them on every event (P3).
   */
  readonly input = new Float64Array(SLOT);

  /** Brush, colour and layer captured at begin() for the stroke in progress. */
  private stroke: {
    brush: PreparedBrush;
    color: number;
    color2: number | undefined;
    layerId: string;
    /** Other layers this (eraser) stroke also erases. */
    also: string[];
  } | null = null;

  /** One raw input sample in canvas px. Absent channels are ignored (pass 0). */
  move(
    x: number,
    y: number,
    pressure: number,
    tiltX: number,
    tiltY: number,
    twist: number,
    t: number,
  ) {
    const v = this.input;
    v[0] = x;
    v[1] = y;
    v[2] = pressure;
    v[3] = tiltX;
    v[4] = tiltY;
    v[5] = twist;
    v[6] = t;
    this.moveInput();
  }

  /** Feeds the sample in `input`. Allocation-free in steady state. */
  moveInput() {
    if (!this.active) return;
    const from = this.samples.n;
    if (this.filter.pushSlot(this.samples, this.input)) {
      if (this.gen!.advance(this.samples, false, this.dabs) > 0) this.opts.renderer.liveDabsAdded();
      this.onLive?.(this.headId, this.samples, from, null);
    }
  }

  /** Ends the stroke: catch-up tail, final dabs, merge and commit. */
  end(): CommitResult {
    if (!this.active) return null;
    this.active = false;
    const tail = this.samples.n;
    this.filter.finish(this.samples);
    let s = this.samples;
    if (s.n === 0) {
      this.opts.renderer.cancelLiveStroke();
      this.onLive?.(this.headId, this.samples, tail, "cancel");
      return null;
    }
    const st = this.stroke!;
    const cleaned =
      this.strokeStabilize > 0
        ? cleanStroke(s.rawSamples(), {
            strength: this.strokeStabilize,
            viewScale: this.viewScale,
            size: st.brush.params.size,
          })
        : null;
    if (cleaned) {
      // Redraw the live stroke from the cleaned samples, so what's merged into the tiles is
      // exactly what replay draws from the committed op.
      if (this.post.channels !== s.channels) this.post = new SampleBuffer(s.channels, 1024);
      this.post.reset();
      for (const p of cleaned) this.post.push(p.x, p.y, p.pressure, p.tiltX, p.tiltY, p.twist, p.t);
      s = this.post;
      this.dabs.clear();
      this.opts.renderer.beginLiveStroke(
        st.layerId,
        st.brush.params,
        st.color,
        this.dabs,
        st.color2 ?? st.color,
      );
      this.gen = new DabGenerator(st.brush.params, this.seed);
    }
    this.gen!.advance(s, true, this.dabs);
    this.opts.renderer.liveDabsAdded();
    if (this.dabs.n === 0) {
      this.opts.renderer.cancelLiveStroke();
      this.onLive?.(this.headId, this.samples, tail, "cancel");
      return null;
    }
    const { brush, color, color2, layerId, also } = this.stroke!;
    const bbox = this.dabs.bbox();
    const channels = {
      pressure: !!(this.channels & CH_PRESSURE),
      tilt: !!(this.channels & CH_TILT),
      twist: !!(this.channels & CH_TWIST),
      time: true,
    };
    const ops: KnownOp[] = [];
    let prev: string | undefined;
    const now = Date.now();
    for (let from = 0; from < s.n; from += MAX_SAMPLES_PER_OP) {
      const to = Math.min(s.n, from + MAX_SAMPLES_PER_OP);
      const id = from === 0 ? this.headId : newId();
      ops.push({
        v: 1,
        id,
        by: this.opts.author,
        t: now,
        k: "stroke",
        brush: brush.hash,
        color,
        ...(color2 !== undefined ? { color2 } : {}),
        seed: this.seed,
        samples: encodeSamples(s.rawSamples(from, to), channels),
        bbox,
        ...(prev ? { cont: prev } : {}),
      } as KnownOp);
      prev = id;
    }
    const opIds = ops.map((o) => o.id as string);
    // The same stroke on the other layers it erases: fresh ids, continuations relinked.
    const copies = also.map((id) => {
      let link: string | undefined;
      return {
        layerId: id,
        ops: ops.map((op) => {
          const copy = { ...op, id: newId() } as KnownOp & { cont?: string };
          if (link) copy.cont = link;
          else delete copy.cont;
          link = copy.id as string;
          return copy as KnownOp;
        }),
      };
    });
    const r = this.opts.renderer;
    r.commitLiveStroke(opIds);
    try {
      this.opts.store.transact("local", (tx) => {
        for (const op of ops) tx.addOp(layerId, op, { brush });
        for (const c of copies) {
          // A layer deleted, locked or hidden since the stroke began is left alone.
          if (!this.drawable(c.layerId)) continue;
          for (const op of c.ops) tx.addOp(c.layerId, op, { brush });
        }
      });
    } catch (err) {
      r.invalidate(layerId); // tiles already hold the merged stroke: rebuild from the doc
      this.onLive?.(this.headId, this.samples, tail, "cancel");
      throw err;
    }
    this.committed++;
    this.onLive?.(this.headId, this.samples, tail, "commit");
    return { opIds, samples: s.n, dabs: this.dabs.n };
  }

  private drawable(id: string): boolean {
    const l = this.opts.store.layer(id);
    return !!l && !l.deleted && !l.locked && l.visible && l.kind !== "image";
  }

  private alsoLayers(ids: readonly string[]): string[] {
    return [...new Set(ids)].filter((id) => id !== this.layerId && this.drawable(id));
  }

  /** Discards the current stroke (pointercancel, Escape, tool switch). */
  cancel() {
    if (!this.active) return;
    this.active = false;
    this.cancelled++;
    this.opts.renderer.cancelLiveStroke();
    this.onLive?.(this.headId, this.samples, this.samples.n, "cancel");
  }
}
