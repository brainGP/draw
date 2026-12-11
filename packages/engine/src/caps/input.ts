import type { InputApiCaps, PenObservation } from "./types";

/** The minimal environment input detection reads (globalThis in browsers; a fake in tests). */
export type InputEnv = {
  PointerEvent?: { prototype: object };
  onpointerrawupdate?: unknown;
  matchMedia?: (q: string) => { matches: boolean };
  navigator?: { maxTouchPoints?: number };
  devicePixelRatio?: number;
};

/**
 * Static input API presence. This says which APIs *exist*, not what the connected hardware
 * reports: e.g. `pressure` exists on every PointerEvent, but whether a pen delivers real
 * values is only known after observing it (see `unobservedPen`).
 */
export function detectInputApis(env: InputEnv = globalThis as InputEnv): InputApiCaps {
  const proto = env.PointerEvent?.prototype;
  const has = (name: string) => Boolean(proto && name in proto);
  const mq = (q: string) => Boolean(env.matchMedia?.(q).matches);
  return {
    pointerEvents: Boolean(proto),
    coalescedEvents: has("getCoalescedEvents"),
    predictedEvents: has("getPredictedEvents"),
    pointerRawUpdate: "onpointerrawupdate" in env,
    altitudeAzimuth: has("altitudeAngle") && has("azimuthAngle"),
    pointerFine: mq("(any-pointer: fine)"),
    pointerCoarse: mq("(any-pointer: coarse)"),
    anyHover: mq("(any-hover: hover)"),
    maxTouchPoints: env.navigator?.maxTouchPoints ?? 0,
    devicePixelRatio: env.devicePixelRatio ?? 1,
  };
}

/** The honest starting point: no pen has been seen, so nothing about it is known. */
export function unobservedPen(): PenObservation {
  return { seen: false, pressure: "unknown", tilt: "unknown", twist: "unknown", hover: "unknown" };
}
