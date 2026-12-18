import { describe, expect, it } from "vitest";
import * as Engine from "@drawtogether/engine";
import {
  effectiveTurn,
  Pinch,
  snapRightAngle,
  TouchSet,
  TURN_DEAD_ZONE,
  wrapAngle,
} from "@/lib/drawing/touch-gesture";

const deg = (d: number) => (d * Math.PI) / 180;
const cam0: Engine.Camera = { scale: 2, rotation: 0, flipX: false, tx: -300, ty: -100 };

/** Two fingers `r` px either side of `c`, at `a` degrees. */
const fingers = (c: { x: number; y: number }, r: number, a: number) => {
  const dx = r * Math.cos(deg(a));
  const dy = r * Math.sin(deg(a));
  return [
    { x: c.x - dx, y: c.y - dy },
    { x: c.x + dx, y: c.y + dy },
  ] as const;
};

describe("TouchSet: fingers that never lifted are forgotten", () => {
  it("a primary finger going down drops fingers still listed", () => {
    const t = new TouchSet();
    t.down(1, { x: 0, y: 0 }, true);
    t.down(2, { x: 10, y: 0 }, false);
    t.up(2); // the second finger lifted where the canvas saw it
    // The first finger's pointerup went elsewhere: it is still listed.
    expect(t.ids()).toEqual([1]);
    expect(t.down(3, { x: 5, y: 5 }, true)).toBe(true);
    expect(t.ids()).toEqual([3]);
  });

  it("a second finger (not primary) keeps the first one", () => {
    const t = new TouchSet();
    t.down(1, { x: 0, y: 0 }, true);
    expect(t.down(2, { x: 10, y: 0 }, false)).toBe(false);
    expect(t.ids()).toEqual([1, 2]);
  });

  it("is idempotent for the same finger and ignores moves of fingers it doesn't list", () => {
    const t = new TouchSet();
    t.down(1, { x: 0, y: 0 }, true);
    expect(t.down(1, { x: 1, y: 1 }, true)).toBe(false);
    expect(t.move(9, { x: 3, y: 3 })).toBe(false);
    expect(t.size).toBe(1);
    expect(t.get(1)).toEqual({ x: 1, y: 1 });
  });
});

describe("Pinch: zoom, pan and turn the view", () => {
  const c = { x: 200, y: 300 };

  it("spreading the fingers zooms around their midpoint without turning", () => {
    const [a, b] = fingers(c, 50, 20);
    const p = new Pinch([1, 2], cam0, a, b);
    const under = Engine.viewToCanvas(cam0, c);
    const [a2, b2] = fingers(c, 100, 24); // twice as far apart, 4° of hand wobble
    const next = p.camera(Engine, a2, b2);
    expect(next.scale).toBeCloseTo(4);
    expect(next.rotation).toBe(0);
    const back = Engine.canvasToView(next, under);
    expect(back.x).toBeCloseTo(c.x);
    expect(back.y).toBeCloseTo(c.y);
  });

  it("twisting past the dead zone turns the view, keeping the point under the fingers", () => {
    const [a, b] = fingers(c, 80, 0);
    const p = new Pinch([1, 2], cam0, a, b);
    const under = Engine.viewToCanvas(cam0, c);
    const [a2, b2] = fingers(c, 80, 40);
    const next = p.camera(Engine, a2, b2);
    expect(next.scale).toBeCloseTo(2);
    expect(next.rotation).toBeCloseTo(deg(40) - TURN_DEAD_ZONE);
    const back = Engine.canvasToView(next, under);
    expect(back.x).toBeCloseTo(c.x);
    expect(back.y).toBeCloseTo(c.y);
  });

  it("follows the fingers past 180° instead of jumping back", () => {
    const [a, b] = fingers(c, 80, 0);
    const p = new Pinch([1, 2], cam0, a, b);
    let cam = cam0;
    for (let d = 10; d <= 200; d += 10) {
      const [a2, b2] = fingers(c, 80, d);
      cam = p.camera(Engine, a2, b2);
    }
    expect(wrapAngle(cam.rotation)).toBeCloseTo(wrapAngle(deg(200) - TURN_DEAD_ZONE));
  });

  it("settles on upright when turned back to within a few degrees", () => {
    const start = { ...cam0, rotation: deg(-30) };
    const [a, b] = fingers(c, 80, 0);
    const p = new Pinch([1, 2], start, a, b);
    const [a2, b2] = fingers(c, 80, 30 + 10 + 3); // ends 3° short of upright
    expect(p.camera(Engine, a2, b2).rotation).toBe(0);
  });

  it("moving both fingers together pans", () => {
    const [a, b] = fingers(c, 60, 0);
    const p = new Pinch([1, 2], cam0, a, b);
    const next = p.camera(Engine, { x: a.x + 30, y: a.y - 10 }, { x: b.x + 30, y: b.y - 10 });
    expect(next.tx).toBeCloseTo(cam0.tx + 30);
    expect(next.ty).toBeCloseTo(cam0.ty - 10);
    expect(next.scale).toBeCloseTo(cam0.scale);
  });

  it("turn can be switched off", () => {
    const [a, b] = fingers(c, 80, 0);
    const p = new Pinch([1, 2], cam0, a, b);
    const [a2, b2] = fingers(c, 80, 60);
    expect(p.camera(Engine, a2, b2, false).rotation).toBe(0);
  });
});

describe("angle helpers", () => {
  it("wraps into (-π, π]", () => {
    expect(wrapAngle(0)).toBe(0);
    expect(wrapAngle(Math.PI)).toBeCloseTo(Math.PI);
    expect(wrapAngle(-Math.PI)).toBeCloseTo(Math.PI);
    expect(wrapAngle(deg(370))).toBeCloseTo(deg(10));
    expect(wrapAngle(deg(-190))).toBeCloseTo(deg(170));
  });

  it("snaps to right angles only when close", () => {
    expect(snapRightAngle(deg(4))).toBe(0);
    expect(snapRightAngle(deg(93))).toBeCloseTo(deg(90));
    expect(snapRightAngle(deg(20))).toBeCloseTo(deg(20));
    expect(snapRightAngle(deg(-178))).toBeCloseTo(Math.PI);
  });

  it("has no jump at the end of the dead zone", () => {
    expect(effectiveTurn(TURN_DEAD_ZONE)).toBe(0);
    expect(effectiveTurn(TURN_DEAD_ZONE + 0.01)).toBeCloseTo(0.01);
    expect(effectiveTurn(-TURN_DEAD_ZONE - 0.01)).toBeCloseTo(-0.01);
  });
});
