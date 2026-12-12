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
    let x = 0;
    let y = 0;
    let over = false;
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
      canvas.dataset.brushCursor = show && over ? "ring" : usable && over ? "cross" : "";
      if (!show) {
        ring.style.opacity = "0";
        return;
      }
      let cx = x;
      let cy = y;
      if (!over) {
        const r = canvas.getBoundingClientRect();
        cx = r.width / 2;
        cy = r.height / 2;
      }
      ring.style.opacity = "1";
      ring.style.width = ring.style.height = `${d}px`;
      ring.style.transform = `translate3d(${cx - d / 2}px, ${cy - d / 2}px, 0)`;
      ring.dataset.kind = s.tool;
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
      const r = canvas.getBoundingClientRect();
      x = e.clientX - r.left;
      y = e.clientY - r.top;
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
