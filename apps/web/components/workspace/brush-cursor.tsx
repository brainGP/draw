"use client";

import { useEffect, useRef } from "react";
import type { Studio } from "@/lib/drawing/studio";

/** Below this on-screen diameter the ring is hard to see: show a crosshair instead. */
const MIN_RING_PX = 4;

/**
 * The brush outline under the pointer: a ring as wide as the brush at the current zoom
 * (dashed for erasers). Mouse and pen hover only; touch draws without a cursor. Moved with a
 * transform in requestAnimationFrame, never through React state, so it costs no re-renders.
 * Resizing shows the ring briefly at the centre of the canvas when the pointer isn't over it.
 */
export function BrushCursor({
  studio,
  canvasRef,
}: {
  studio: Studio;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
}) {
  const ringRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ring = ringRef.current;
    if (!canvas || !ring) return;
    // Client coordinates: the canvas box is read once per painted frame, not on every
    // pointer event (reading it right after this component moved the ring forces a layout).
    let x = 0;
    let y = 0;
    let over = false;
    let shownD = -1;
    let shownKind = "";
    let flashUntil = 0;
    let raf = 0;
    let lastSize = studio.getState().size;

    const paint = () => {
      raf = 0;
      const s = studio.getState();
      const brushy = s.tool === "brush" || s.tool === "eraser";
      const usable = brushy && !s.readOnly && !s.blocked && !s.spacePan && s.status === "ready";
      const flashing = performance.now() < flashUntil;
      const d = s.size * s.zoom;
      const show = usable && (over || flashing) && d >= MIN_RING_PX;
      // Hide the system cursor only while the ring stands in for it.
      const cursor = show && over ? "ring" : usable && over ? "cross" : "";
      if (canvas.dataset.brushCursor !== cursor) canvas.dataset.brushCursor = cursor;
      if (!show) {
        if (shownD !== -1) ring.style.opacity = "0";
        shownD = -1;
        return;
      }
      const r = canvas.getBoundingClientRect();
      const cx = over ? x - r.left : r.width / 2;
      const cy = over ? y - r.top : r.height / 2;
      if (shownD === -1) ring.style.opacity = "1";
      if (d !== shownD) ring.style.width = ring.style.height = `${d}px`;
      shownD = d;
      ring.style.transform = `translate3d(${cx - d / 2}px, ${cy - d / 2}px, 0)`;
      if (shownKind !== s.tool) ring.dataset.kind = shownKind = s.tool;
      if (flashing && !over) raf = requestAnimationFrame(paint);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(paint);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") {
        over = false;
        schedule();
        return;
      }
      x = e.clientX;
      y = e.clientY;
      over = true;
      schedule();
    };
    const leave = () => {
      over = false;
      schedule();
    };
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerdown", move);
    canvas.addEventListener("pointerleave", leave);
    const unsub = studio.subscribe(() => {
      const size = studio.getState().size;
      if (size !== lastSize) {
        lastSize = size;
        flashUntil = performance.now() + 700;
      }
      schedule();
    });
    return () => {
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerdown", move);
      canvas.removeEventListener("pointerleave", leave);
      unsub();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [studio, canvasRef]);

  return (
    <div
      ref={ringRef}
      aria-hidden
      data-testid="brush-cursor"
      className="pointer-events-none absolute top-0 left-0 z-[5] rounded-full border border-midnight/80 opacity-0 shadow-[0_0_0_1px_rgba(255,255,255,0.8)] data-[kind=eraser]:border-dashed"
    />
  );
}
