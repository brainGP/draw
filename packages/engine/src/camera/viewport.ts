/**
 * HiDPI backing-store sizing (Engine §4.7, Perf §8.5).
 *
 * The drawing buffer is the element's exact device-pixel size: `devicePixelContentBoxSize`
 * where the browser reports it, else the CSS content box × DPR, rounded. It is capped at
 * 4096 × 4096 device px: on huge displays the *effective* DPR is reduced (and reported), never
 * the canvas resolution, because strokes are stored in canvas px.
 */

export const MAX_BACKING_SIDE = 4096;

export type ViewportSize = {
  /** CSS px of the element's content box. */
  cssW: number;
  cssH: number;
  /** Device px of the drawing buffer. */
  deviceW: number;
  deviceH: number;
  /** device px per CSS px actually used (≤ window.devicePixelRatio when capped). */
  dpr: number;
  /** True when the DPR was reduced to respect MAX_BACKING_SIDE. */
  capped: boolean;
};

/**
 * Pure sizing rule. `devicePx` is the exact device-pixel box when the browser provides it.
 */
export function backingStoreSize(
  cssW: number,
  cssH: number,
  dpr: number,
  devicePx?: { w: number; h: number } | null,
  maxSide = MAX_BACKING_SIDE,
): ViewportSize {
  const cw = Math.max(0, cssW);
  const ch = Math.max(0, cssH);
  const d = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
  // The exact device box is preferred (it avoids ±1 px rounding seams), but only when it agrees
  // with CSS × DPR: Chromium's DPR emulation (and possibly some embedders) reports it in CSS px.
  const agrees =
    devicePx && Math.abs(devicePx.w - cw * d) <= 1.5 && Math.abs(devicePx.h - ch * d) <= 1.5;
  let w = agrees ? devicePx.w : Math.round(cw * d);
  let h = agrees ? devicePx.h : Math.round(ch * d);
  let eff = d;
  let capped = false;
  if (w > maxSide || h > maxSide) {
    const k = Math.min(maxSide / w, maxSide / h);
    eff = d * k;
    w = Math.min(maxSide, Math.round(cw * eff));
    h = Math.min(maxSide, Math.round(ch * eff));
    capped = true;
  }
  return { cssW: cw, cssH: ch, deviceW: Math.max(1, w), deviceH: Math.max(1, h), dpr: eff, capped };
}

/**
 * Watches an element's size and the screen's resolution (moving the window between monitors).
 * Browser only. Returns a disposer.
 *
 * `maxDpr` caps the device pixels per CSS px (phones at 3× draw 2.25× the pixels of 2× for a
 * difference hard to see at arm's length); strokes are stored in canvas px, so nothing else
 * changes.
 */
export function observeViewport(
  el: Element,
  onChange: (size: ViewportSize) => void,
  win: Window = window,
  maxDpr = Infinity,
): () => void {
  let last: ViewportSize | null = null;
  let mq: MediaQueryList | null = null;
  const emit = (cssW: number, cssH: number, devicePx: { w: number; h: number } | null) => {
    const next = backingStoreSize(
      cssW,
      cssH,
      Math.min(win.devicePixelRatio || 1, maxDpr),
      devicePx,
    );
    if (
      !last ||
      last.deviceW !== next.deviceW ||
      last.deviceH !== next.deviceH ||
      last.cssW !== next.cssW ||
      last.cssH !== next.cssH ||
      last.dpr !== next.dpr
    ) {
      last = next;
      onChange(next);
    }
  };
  const measure = () => {
    const r = el.getBoundingClientRect();
    emit(r.width, r.height, null);
  };
  const ro = new ResizeObserver((entries) => {
    const e = entries[entries.length - 1];
    const box = e.contentBoxSize?.[0];
    const dev = (e as ResizeObserverEntry & { devicePixelContentBoxSize?: ResizeObserverSize[] })
      .devicePixelContentBoxSize?.[0];
    const cssW = box ? box.inlineSize : e.contentRect.width;
    const cssH = box ? box.blockSize : e.contentRect.height;
    emit(cssW, cssH, dev ? { w: dev.inlineSize, h: dev.blockSize } : null);
  });
  try {
    ro.observe(el, { box: "device-pixel-content-box" });
  } catch {
    ro.observe(el); // older engines: content box × DPR
  }
  const watchDpr = () => {
    mq?.removeEventListener("change", onDpr);
    mq = win.matchMedia(`(resolution: ${win.devicePixelRatio || 1}dppx)`);
    mq.addEventListener("change", onDpr);
  };
  const onDpr = () => {
    watchDpr();
    measure();
  };
  watchDpr();
  measure();
  return () => {
    ro.disconnect();
    mq?.removeEventListener("change", onDpr);
  };
}
