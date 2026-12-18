import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Engine from "@drawtogether/engine";
import {
  DONE_TIMEOUT_MS,
  LIVE_INTERVAL_MS,
  LiveSender,
  RemoteLiveLayer,
  SETTLE_FADE_MS,
  STALE_MS,
  PLAYBACK_MAX_MS,
  PLAYBACK_MIN_MS,
} from "@/lib/drawing/live-strokes";
import type { LiveSlice } from "@/lib/rooms/connection";

/* ---------- sender ---------- */

/** The brush's samples as BrushTool.onLive hands them over (x, y, optional pressure). */
function buffer(points: [number, number, number?][]) {
  const pressure = points.some((p) => p[2] !== undefined);
  return {
    n: points.length,
    x: Float64Array.from(points.map((p) => p[0])),
    y: Float64Array.from(points.map((p) => p[1])),
    ...(pressure ? { pressure: Float32Array.from(points.map((p) => p[2] ?? 0)) } : {}),
  } as unknown as Engine.SampleBuffer;
}

describe("LiveSender", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("uses epoch-labelled HTTP fallback for new generations, never a legacy Fly grant", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    const trySend = vi.fn();
    const sender = new LiveSender({
      roomId: "r",
      projectId: "p",
      epoch: 2,
      enabled: () => true,
      style: () => ({ color: 0, size: 8, opacity: 1, erase: false }),
      fetchImpl,
      realtime: { trySend },
    });
    sender.samples(
      "stroke",
      buffer([
        [0, 0],
        [5, 5],
      ]),
      0,
      null,
    );
    vi.advanceTimersByTime(LIVE_INTERVAL_MS);
    expect(trySend).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledOnce();
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body))).toMatchObject({ epoch: 2, projectId: "p" });
    sender.dispose();
  });

  function sender(enabled = true) {
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const s = new LiveSender({
      roomId: "r1",
      projectId: "p".repeat(24),
      style: () => ({ color: 0x112233, size: 8, opacity: 1, erase: false }),
      enabled: () => enabled,
      fetchImpl,
    });
    return { s, bodies, fetchImpl };
  }

  it("sends the brush's (smoothed) samples it is given, under the stroke's id, every 90 ms", () => {
    const { s, bodies } = sender();
    const pts: [number, number][] = [
      [10, 10],
      [14.04, 12.96],
      [18, 16],
      [22, 19.5],
    ];
    const b = buffer(pts);
    s.samples("HEAD0000000000ab", b, 0, null);
    expect(bodies).toHaveLength(0); // batched: nothing before the interval
    vi.advanceTimersByTime(LIVE_INTERVAL_MS);
    expect(bodies).toHaveLength(1);
    expect(LIVE_INTERVAL_MS).toBe(90);
    expect(bodies[0]).toMatchObject({ strokeId: "HEAD0000000000ab", seq: 0, done: false });
    // Exactly those points (rounded to 0.1 px); full pressure without a pressure channel,
    // as the brush draws them.
    expect(bodies[0].pts).toEqual([10, 10, 1, 14, 13, 1, 18, 16, 1, 22, 19.5, 1]);
    expect(bodies[0]).not.toHaveProperty("cancel");
  });

  it("one request per interval however many samples arrive (no extra traffic)", () => {
    const { s, bodies } = sender();
    const pts: [number, number][] = Array.from({ length: 200 }, (_, i) => [i * 2, 0]);
    const b = buffer(pts);
    for (let n = 1; n <= 200; n++) s.samples("S", { ...b, n } as Engine.SampleBuffer, n - 1, null);
    vi.advanceTimersByTime(LIVE_INTERVAL_MS - 1);
    expect(bodies).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(bodies).toHaveLength(1);
  });

  it("closes the stroke on commit, and says cancel on a discard", () => {
    const { s, bodies } = sender();
    s.samples(
      "A",
      buffer([
        [0, 0, 0.5],
        [5, 5, 0.75],
      ]),
      0,
      null,
    );
    s.samples(
      "A",
      buffer([
        [0, 0, 0.5],
        [5, 5, 0.75],
        [9, 9, 0.5],
      ]),
      2,
      "commit",
    );
    expect(bodies.at(-1)).toMatchObject({ strokeId: "A", done: true });
    expect(bodies.at(-1)).not.toHaveProperty("cancel");
    expect(bodies.flatMap((b) => b.pts as number[])).toEqual([0, 0, 0.5, 5, 5, 0.75, 9, 9, 0.5]);
    s.samples(
      "B",
      buffer([
        [0, 0],
        [5, 5],
      ]),
      0,
      null,
    );
    s.samples(
      "B",
      buffer([
        [0, 0],
        [5, 5],
      ]),
      2,
      "cancel",
    );
    expect(bodies.at(-1)).toMatchObject({ strokeId: "B", done: true, cancel: true });
    vi.advanceTimersByTime(1000);
    expect(bodies.filter((b) => b.strokeId === "B")).toHaveLength(1); // no leftover timer
  });

  it("shares nothing of a stroke begun while drawing was off", () => {
    const { s, bodies } = sender(false);
    s.samples(
      "A",
      buffer([
        [0, 0],
        [5, 5],
      ]),
      0,
      null,
    );
    s.samples(
      "A",
      buffer([
        [0, 0],
        [5, 5],
      ]),
      2,
      "commit",
    );
    vi.advanceTimersByTime(1000);
    expect(bodies).toHaveLength(0);
  });
});

/* ---------- receiver ---------- */

type Call = [string, ...number[]];
function fakeCanvas() {
  const calls: Call[] = [];
  const rec =
    (name: string) =>
    (...a: number[]) =>
      calls.push([name, ...a]);
  const ctx = {
    setTransform: rec("setTransform"),
    clearRect: rec("clearRect"),
    beginPath: rec("beginPath"),
    moveTo: rec("moveTo"),
    lineTo: rec("lineTo"),
    quadraticCurveTo: rec("quad"),
    stroke: rec("stroke"),
    arc: rec("arc"),
    fill: rec("fill"),
    roundRect: rec("roundRect"),
    fillText: () => {},
    measureText: () => ({ width: 20 }),
    globalAlpha: 1,
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    lineCap: "",
    lineJoin: "",
    font: "",
  };
  const canvas = {
    clientWidth: 400,
    clientHeight: 300,
    width: 0,
    height: 0,
    getContext: () => ctx,
  };
  return { canvas: canvas as unknown as HTMLCanvasElement, calls };
}

describe("RemoteLiveLayer", () => {
  let frames: FrameRequestCallback[] = [];
  let clock = 0;
  beforeEach(() => {
    frames = [];
    clock = 1_000;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Runs the pending animation frame(s) at the current clock. */
  function frame() {
    const run = frames;
    frames = [];
    for (const cb of run) cb(clock);
  }

  function layer(saved = new Set<string>()) {
    const { canvas, calls } = fakeCanvas();
    const l = new RemoteLiveLayer({
      canvas: () => canvas,
      camera: () => ({ scale: 1 }) as Engine.Camera,
      canvasToView: (_c, p) => p,
      person: () => ({ name: "Ada", color: "#e11" }),
      saved: (id) => saved.has(id),
      now: () => clock,
    });
    return { l, calls, saved };
  }

  const slice = (
    strokeId: string,
    seq: number,
    pts: number[],
    extra: Partial<LiveSlice> = {},
  ): LiveSlice => ({
    projectId: "p",
    userId: "ada",
    strokeId,
    seq,
    pts,
    style: { color: 0x112233, size: 8, opacity: 1, erase: false },
    done: false,
    ...extra,
  });

  /** Points (x) the last frame drew for strokes: every moveTo / lineTo / curve end / dot. */
  const drawnX = (calls: Call[]) => {
    const i = calls.map((c) => c[0]).lastIndexOf("clearRect");
    return calls
      .slice(i)
      .filter((c) => ["moveTo", "lineTo", "quad", "arc"].includes(c[0]))
      .map((c) => (c[0] === "quad" ? c[3] : c[1]));
  };

  /** The furthest x the last frame drew (the tip), or -Infinity when nothing was drawn. */
  const tipX = (calls: Call[]) => Math.max(-Infinity, ...drawnX(calls));

  it("shows a stroke's first point at once, then plays the rest at the pace drawn", () => {
    const { l, calls } = layer();
    l.add(slice("s1", 0, [10, 0, 1, 20, 0, 1, 30, 0, 1, 40, 0, 1]));
    frame();
    expect(tipX(calls)).toBe(10); // first ink at once
    clock += PLAYBACK_MIN_MS / 2;
    frame();
    expect(tipX(calls)).toBeGreaterThan(10);
    expect(tipX(calls)).toBeLessThan(40); // halfway through the slice, not all of it
    clock += PLAYBACK_MIN_MS / 2;
    frame();
    expect(tipX(calls)).toBe(40); // the whole slice within one interval
  });

  it("grows smoothly across slices: no frame jumps a slice ahead, the tip never goes back", () => {
    const { l, calls } = layer();
    // 10 slices, 9 px of line each, arriving every 90 ms; frames every 16 ms.
    let x = 0;
    const tips: number[] = [];
    for (let k = 0; k < 10; k++) {
      const pts: number[] = [];
      for (let j = 0; j < 3; j++) pts.push((x += 3), 0, 1);
      l.add(slice("s1", k, pts));
      for (let t = 0; t < LIVE_INTERVAL_MS; t += 16) {
        frame();
        tips.push(tipX(calls));
        clock += 16;
      }
    }
    const steps = tips.slice(1).map((v, i) => v - tips[i]);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0); // never shrinks back
    // A slice is 9 px; a frame is 16 of its 90 ms: steps stay well under a whole slice.
    expect(Math.max(...steps.slice(6))).toBeLessThanOrEqual(4);
  });

  it("a late slice continues the line from where it is (no jump), then catches up", () => {
    const { l, calls } = layer();
    l.add(slice("s1", 0, [10, 0, 1, 20, 0, 1, 30, 0, 1]));
    clock += 300; // the next slice is late: the preview has reached 30 and waits
    frame();
    expect(tipX(calls)).toBe(30);
    l.add(slice("s1", 1, [40, 0, 1, 50, 0, 1, 60, 0, 1]));
    frame();
    expect(tipX(calls)).toBeLessThan(40); // continues from 30, not straight to 60
    clock += PLAYBACK_MAX_MS;
    frame();
    expect(tipX(calls)).toBe(60);
  });

  it("uneven arrival lengthens the playback delay, within its bound", () => {
    const { l } = layer();
    expect(l.delayFor("ada")).toBe(PLAYBACK_MIN_MS);
    for (let k = 0; k < 20; k++) {
      l.add(slice("s1", k, [k, 0, 1]));
      clock += k % 2 ? 20 : 200; // bursts and gaps
    }
    expect(l.delayFor("ada")).toBeGreaterThan(PLAYBACK_MIN_MS);
    expect(l.delayFor("ada")).toBeLessThanOrEqual(PLAYBACK_MAX_MS);
  });

  it("applies out-of-order slices in sequence", () => {
    const { l, calls } = layer();
    l.add(slice("s1", 1, [30, 0, 1]));
    frame();
    expect(drawnX(calls)).toHaveLength(0); // seq 0 not here yet
    l.add(slice("s1", 0, [10, 0, 1, 20, 0, 1]));
    frame();
    expect(tipX(calls)).toBe(10); // seq 0's first point, at once
    clock += PLAYBACK_MAX_MS;
    frame();
    expect(tipX(calls)).toBe(30); // then 0 and 1 in order
  });

  it("settling one stroke keeps the same person's other finished preview", () => {
    const { l } = layer();
    l.add(slice("s1", 0, [10, 0, 1, 20, 0, 1], { done: true }));
    l.add(slice("s2", 0, [10, 50, 1, 20, 50, 1], { done: true }));
    frame();
    expect(l.size).toBe(2);
    l.settle(["s1"]); // only s1's saved stroke has arrived
    clock += SETTLE_FADE_MS + 1;
    frame();
    expect(l.size).toBe(1);
    clock += 3_000;
    frame();
    expect(l.size).toBe(1); // s2 stays until its own stroke arrives (or the 6 s timeout)
    l.settle(["s2"]);
    clock += SETTLE_FADE_MS + 1;
    frame();
    expect(l.size).toBe(0);
  });

  it("hands over only strokes whose saved op is in the canvas (savedNow)", () => {
    const { l, saved } = layer();
    l.add(slice("s1", 0, [10, 0, 1], { done: true }));
    l.add(slice("s2", 0, [10, 50, 1], { done: true }));
    saved.add("s2");
    expect([...l.savedNow()]).toEqual(["s2"]);
  });

  it("an orphan preview (its stroke never arrives) still goes after 6 s", () => {
    const { l } = layer();
    l.add(slice("s1", 0, [10, 0, 1], { done: true }));
    frame();
    clock += DONE_TIMEOUT_MS - 1;
    frame();
    expect(l.size).toBe(1);
    clock += SETTLE_FADE_MS + 2;
    frame();
    expect(l.size).toBe(0);
    expect(DONE_TIMEOUT_MS).toBe(6_000);
  });

  it("a stroke that stops without ending (tab closed) goes after the stale time", () => {
    const { l } = layer();
    l.add(slice("s1", 0, [10, 0, 1]));
    frame();
    clock += STALE_MS + SETTLE_FADE_MS + 1;
    frame();
    expect(l.size).toBe(0);
  });

  it("a discarded stroke's preview goes at once; its late slices don't bring it back", () => {
    const { l, calls } = layer();
    l.add(slice("s1", 0, [10, 0, 1, 20, 0, 1]));
    frame();
    l.add(slice("s1", 1, [], { done: true, cancel: true }));
    expect(l.size).toBe(0);
    frame();
    expect(drawnX(calls)).toHaveLength(0);
    l.add(slice("s1", 2, [30, 0, 1]));
    expect(l.size).toBe(0);
  });

  it("after the hand-over, a late slice doesn't bring the preview back", () => {
    const { l } = layer();
    l.add(slice("s1", 0, [10, 0, 1]));
    l.settle(["s1"]);
    clock += SETTLE_FADE_MS + 1;
    frame();
    expect(l.size).toBe(0);
    l.add(slice("s1", 1, [20, 0, 1], { done: true }));
    expect(l.size).toBe(0);
  });

  it("a slice whose saved stroke is already in the canvas starts no preview", () => {
    const { l } = layer(new Set(["s1"]));
    l.add(slice("s1", 3, [10, 0, 1], { done: true }));
    expect(l.size).toBe(0);
  });

  it("keeps the preview fully drawn until settle (never before the saved stroke)", () => {
    const { l, calls } = layer();
    l.add(slice("s1", 0, [10, 0, 1, 20, 0, 1], { done: true }));
    for (let i = 0; i < 20; i++) {
      clock += 50;
      frame();
    }
    expect(l.size).toBe(1);
    expect(Math.max(...drawnX(calls))).toBe(20);
  });
});
