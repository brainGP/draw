/** Native-resolution raster output: never upscale artwork to imply extra detail. */
export const FREE_EXPORT_SIDE = 2048;
export const PRO_EXPORT_SIDE = 4096;

export function exportScale(width: number, height: number, requested: number, pro: boolean) {
  if (!Number.isFinite(requested) || requested <= 0) throw new Error("Invalid export size");
  return (
    Math.min(1, requested) *
    Math.min(1, (pro ? PRO_EXPORT_SIDE : FREE_EXPORT_SIDE) / Math.max(width, height))
  );
}
