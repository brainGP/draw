import type * as Engine from "@drawtogether/engine";

/**
 * Touch bookkeeping and the two-finger gesture (pan, zoom and turn the view), kept apart from
 * the studio so it can be tested without a browser.
 *
 * The fingers on the canvas are tracked by pointer id. A finger that is never seen to lift
 * would make the next single finger count as the second finger of a pinch: it would zoom
 * against a point that isn't there any more instead of drawing. So the set also forgets
 * fingers on the signals that say they are gone, not only on their own pointerup:
 *  - a primary touch going down: Pointer Events make a touch primary only when no other touch
 *    is on the screen, so anything still listed was lost;
 *  - the canvas's last touch ending (`TouchEvent.targetTouches` is empty).
 */

export type Pt = { x: number; y: number };

export class TouchSet {
  private readonly pts = new Map<number, Pt>();

  get size() {
    return this.pts.size;
  }

  has(id: number) {
    return this.pts.has(id);
  }

  get(id: number): Pt | undefined {
    return this.pts.get(id);
  }

  /** Ids in the order the fingers went down. */
  ids(): number[] {
    return [...this.pts.keys()];
  }

  /**
   * A finger went down (or is seen again: idempotent). Returns true when fingers that were
   * still listed had to be dropped because this one is primary.
   */
  down(id: number, p: Pt, isPrimary: boolean): boolean {
    let dropped = false;
    if (isPrimary) {
      for (const other of this.pts.keys())
        if (other !== id) {
          this.pts.delete(other);
          dropped = true;
        }
    }
    this.pts.set(id, p);
    return dropped;
  }

  /** Updates a listed finger; false for one that isn't listed. */
  move(id: number, p: Pt): boolean {
    if (!this.pts.has(id)) return false;
    this.pts.set(id, p);
    return true;
  }

  /** A finger lifted or was cancelled; false if it wasn't listed. */
  up(id: number): boolean {
    return this.pts.delete(id);
  }

  clear() {
    this.pts.clear();
  }
}

/** Twists smaller than this don't turn the view, so zooming with a slightly turning hand stays straight. */
export const TURN_DEAD_ZONE = (10 * Math.PI) / 180;
/** The view settles on a right angle (0°, 90°, 180°, 270°) when turned to within this of one. */
export const TURN_SNAP = (6 * Math.PI) / 180;

type CameraMath = Pick<typeof Engine, "zoomAt" | "rotateAt" | "panBy" | "clampScale">;

/** Angle in (-π, π]. */
export function wrapAngle(a: number): number {
  const t = (a + Math.PI) % (2 * Math.PI);
  return (t <= 0 ? t + 2 * Math.PI : t) - Math.PI;
}

/** Rounds `rotation` to the nearest right angle when within TURN_SNAP of it; result in (-π, π]. */
export function snapRightAngle(rotation: number, within = TURN_SNAP): number {
  const r = wrapAngle(rotation);
  const right = Math.round(r / (Math.PI / 2)) * (Math.PI / 2);
  return Math.abs(r - right) <= within ? wrapAngle(right) : r;
}

/** Turn applied for a two-finger twist of `twist` radians (dead zone first, no jump after it). */
export function effectiveTurn(twist: number): number {
  if (Math.abs(twist) <= TURN_DEAD_ZONE) return 0;
  return twist - Math.sign(twist) * TURN_DEAD_ZONE;
}

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y) || 1;
const angle = (a: Pt, b: Pt) => Math.atan2(b.y - a.y, b.x - a.x);
const mid = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * One two-finger gesture, from the camera and finger positions at its start. The canvas point
 * under the fingers' midpoint stays under it while the fingers spread (zoom), twist (turn) and
 * move together (pan).
 */
export class Pinch {
  private twist = 0;
  private lastAngle: number;
  private readonly startDist: number;
  private readonly startMid: Pt;

  constructor(
    readonly ids: readonly [number, number],
    readonly startCam: Engine.Camera,
    a: Pt,
    b: Pt,
  ) {
    this.startDist = dist(a, b);
    this.startMid = mid(a, b);
    this.lastAngle = angle(a, b);
  }

  /** The camera for the fingers now at `a` and `b` (same order as `ids`). */
  camera(math: CameraMath, a: Pt, b: Pt, turn = true): Engine.Camera {
    // Accumulated in small steps, so twisting past 180° keeps turning instead of flipping back.
    const now = angle(a, b);
    this.twist += wrapAngle(now - this.lastAngle);
    this.lastAngle = now;
    const m0 = this.startMid;
    const m1 = mid(a, b);
    const scale = math.clampScale((this.startCam.scale * dist(a, b)) / this.startDist);
    let cam = math.zoomAt(this.startCam, m0, scale);
    const t = turn ? effectiveTurn(this.twist) : 0;
    if (t !== 0) cam = math.rotateAt(cam, m0, snapRightAngle(this.startCam.rotation + t));
    return math.panBy(cam, m1.x - m0.x, m1.y - m0.y);
  }
}
