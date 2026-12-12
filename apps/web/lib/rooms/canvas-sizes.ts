import type { RoomMode } from "./constants";

export type RoomCanvasSizeId = "landscape" | "square" | "quick" | "portrait";

export const ROOM_CANVAS_SIZES: readonly {
  id: RoomCanvasSizeId;
  label: string;
  w: number;
  h: number;
}[] = [
  { id: "landscape", label: "Landscape", w: 1920, h: 1080 },
  { id: "square", label: "Square", w: 1600, h: 1600 },
  { id: "quick", label: "Quick sketch", w: 1200, h: 1200 },
  { id: "portrait", label: "Portrait", w: 1080, h: 1920 },
];

/** The size that suits each way of drawing together, and why (shown under the choices). */
export const RECOMMENDED_SIZE: Record<RoomMode, { id: RoomCanvasSizeId; why: string }> = {
  shared: {
    id: "landscape",
    why: "Wide like a screen, so everyone has room to draw on one canvas.",
  },
  "side-by-side": {
    id: "square",
    why: "Squares sit neatly next to each other, so you can watch each other's canvas.",
  },
  relay: {
    id: "quick",
    why: "Smaller canvases suit short turns and open quickly on every device.",
  },
};

export function roomCanvasSize(id: RoomCanvasSizeId) {
  return ROOM_CANVAS_SIZES.find((s) => s.id === id) ?? ROOM_CANVAS_SIZES[0];
}
