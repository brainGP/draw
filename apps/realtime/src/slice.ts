/**
 * A slice of a stroke in progress, as the browser sends it. The same rules as the Next.js
 * route (apps/web/lib/rooms/live.ts `LiveSliceInput`): canvas px and pressure in threes,
 * at most 600 points, a known style and nothing else. Who sent it comes from the ticket.
 */
export type Slice = {
  projectId: string;
  strokeId: string;
  seq: number;
  pts: number[];
  style: { color: number; size: number; opacity: number; erase: boolean };
  done: boolean;
  cancel?: true;
};

const ID = /^[a-f0-9]{24}$/;
const KEYS = new Set(["projectId", "strokeId", "seq", "pts", "style", "done", "cancel"]);
const STYLE_KEYS = new Set(["color", "size", "opacity", "erase"]);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function parseSlice(d: unknown): Slice | null {
  if (!isObj(d)) return null;
  for (const k of Object.keys(d)) if (!KEYS.has(k)) return null;
  const { projectId, strokeId, seq, pts, style, done, cancel } = d;
  if (typeof projectId !== "string" || !ID.test(projectId)) return null;
  if (typeof strokeId !== "string" || strokeId.length < 1 || strokeId.length > 40) return null;
  if (!Number.isInteger(seq) || (seq as number) < 0 || (seq as number) > 100_000) return null;
  if (!Array.isArray(pts) || pts.length > 1800 || pts.length % 3 !== 0 || !pts.every(isNum))
    return null;
  if (!isObj(style)) return null;
  for (const k of Object.keys(style)) if (!STYLE_KEYS.has(k)) return null;
  const { color, size, opacity, erase } = style;
  if (!Number.isInteger(color) || (color as number) < 0 || (color as number) > 0xffffff)
    return null;
  if (!isNum(size) || size < 0.5 || size > 1000) return null;
  if (!isNum(opacity) || opacity < 0 || opacity > 1) return null;
  if (typeof erase !== "boolean" || typeof done !== "boolean") return null;
  if (cancel !== undefined && cancel !== true) return null;
  return {
    projectId,
    strokeId,
    seq: seq as number,
    pts: pts.map((v: number) => Math.round(v * 10) / 10),
    style: { color: color as number, size, opacity, erase },
    done,
    ...(cancel ? { cancel: true as const } : {}),
  };
}
