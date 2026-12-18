import type { BrushParams } from "@drawtogether/engine";

export type PenFeel = "light" | "default" | "firm";
const KEY = "dt-pen-feel-v1";

/** Keep the preset untouched by default. Response is interned with each new pen stroke's
 * brush, so another device replays the same result without this browser's preference. */
export function penBrushParams(params: BrushParams, feel: PenFeel): BrushParams {
  if (feel === "default") return params;
  const [x1, y1, x2, y2] = params.dynamics.pressure.curve;
  const adjust = (y: number) => (feel === "light" ? y + (1 - y) * 0.5 : y * 0.5);
  return {
    ...params,
    dynamics: {
      ...params.dynamics,
      pressure: {
        ...params.dynamics.pressure,
        curve: [x1, adjust(y1), x2, adjust(y2)],
      },
    },
  };
}

export function loadPenFeel(): PenFeel {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "firm" ? value : "default";
  } catch {
    return "default";
  }
}

export function savePenFeel(feel: PenFeel) {
  try {
    localStorage.setItem(KEY, feel);
  } catch {
    /* A denied/full store cannot stop drawing. */
  }
}
