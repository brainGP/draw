/**
 * Small, feature-detected workarounds for browser differences the drawing workspace runs into.
 * Each one does nothing where it isn't needed.
 */

/**
 * Pixel noise a browser may add when a page reads canvas pixels back (getImageData,
 * readPixels). Brave's fingerprinting protection ("farbling") changes some channel values by
 * a small amount; code that compares read-back pixels exactly (is this piece blank? is this
 * the same colour?) allows this much difference. 0 elsewhere.
 */
export function readbackNoise(nav: unknown = globalThis.navigator): number {
  return nav && typeof nav === "object" && "brave" in nav ? 2 : 0;
}

type Listenable = {
  addEventListener(type: string, fn: (e: Event) => void, opts?: AddEventListenerOptions): void;
  removeEventListener(type: string, fn: (e: Event) => void): void;
};

type PageDoc = Listenable & {
  documentElement: { style: { overscrollBehavior: string } };
  body: { style: { overscrollBehavior: string } } | null;
};

/**
 * While the drawing workspace is open, stops the page itself from moving under the user's
 * fingers:
 *  - Safari (iPad, iPhone) zooms the whole page on a two-finger pinch over the toolbars and
 *    panels; its non-standard gesture events are cancelled (pinch on the canvas still zooms the
 *    drawing: that uses pointer events, which this leaves alone);
 *  - Chrome, Samsung Internet and Brave on Android reload the page on a downward swipe that
 *    starts on a toolbar (pull to refresh); overscroll-behavior turns that off.
 * Returns the undo; values that were set before are put back.
 */
export function lockPageGestures(doc: PageDoc | null = globalThis.document ?? null): () => void {
  if (!doc) return () => {};
  const stop = (e: Event) => {
    if (e.cancelable) e.preventDefault();
  };
  const opts = { passive: false } as const;
  const kinds = ["gesturestart", "gesturechange", "gestureend"];
  for (const k of kinds) doc.addEventListener(k, stop, opts);
  const html = doc.documentElement.style;
  const body = doc.body?.style ?? null;
  const before = [html.overscrollBehavior, body?.overscrollBehavior ?? ""];
  html.overscrollBehavior = "none";
  if (body) body.overscrollBehavior = "none";
  return () => {
    for (const k of kinds) doc.removeEventListener(k, stop);
    html.overscrollBehavior = before[0];
    if (body) body.overscrollBehavior = before[1];
  };
}

/**
 * `ctx.roundRect` (Safari 16 and newer, Firefox 112 and newer) with a fallback path for older
 * browsers, which would otherwise throw.
 */
export function roundRectPath(
  ctx: Pick<CanvasRenderingContext2D, "moveTo" | "arcTo" | "closePath"> &
    Partial<Pick<CanvasRenderingContext2D, "roundRect">>,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const k = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + k, y);
  ctx.arcTo(x + w, y, x + w, y + h, k);
  ctx.arcTo(x + w, y + h, x, y + h, k);
  ctx.arcTo(x, y + h, x, y, k);
  ctx.arcTo(x, y, x + w, y, k);
  ctx.closePath();
}

/**
 * Gives a canvas's memory back now. iPhone and iPad Safari keep a canvas's pixels until the
 * page drops every reference, and cap the total; after a few big exports or a video, the next
 * one can fail with a blank image. Shrinking the canvas to 0×0 frees it at once.
 */
export function releaseCanvas(c: { width: number; height: number } | null | undefined) {
  if (!c) return;
  c.width = 0;
  c.height = 0;
}
