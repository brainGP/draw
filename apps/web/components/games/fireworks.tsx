"use client";

import { useEffect, useRef } from "react";

/**
 * A short fireworks show over its parent (the winner's moment): rockets rise from the bottom
 * and burst into sparks that fall and fade. Starts after `delay` ms and stops on its own
 * after a few seconds. Never takes input; nothing under reduced motion.
 */
export function Fireworks({ delay = 0, bursts = 7 }: { delay?: number; bursts?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const COLORS = ["#ffd23f", "#ff7a59", "#5fb3ff", "#63d471", "#ff8fc7", "#a78bfa", "#ffffff"];
    type Rocket = { x: number; y: number; vy: number; top: number; color: string };
    type Spark = { x: number; y: number; vx: number; vy: number; life: number; color: string };
    const rockets: Rocket[] = [];
    const sparks: Spark[] = [];
    let raf = 0;
    let w = 0;
    let h = 0;
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = c.clientWidth;
      h = c.clientHeight;
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (let i = 0; i < bursts; i++) {
      timers.push(
        setTimeout(
          () => {
            rockets.push({
              x: w * (0.15 + Math.random() * 0.7),
              y: h + 10,
              vy: -(h / 55) * (0.9 + Math.random() * 0.3),
              top: h * (0.12 + Math.random() * 0.3),
              color: COLORS[i % COLORS.length],
            });
            if (!raf) raf = requestAnimationFrame(step);
          },
          delay + i * 320 + Math.random() * 160,
        ),
      );
    }
    const burst = (r: Rocket) => {
      const n = 48 + Math.floor(Math.random() * 24);
      const speed = Math.max(2.4, Math.min(w, h) / 120);
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 + Math.random() * 0.2;
        const v = speed * (0.55 + Math.random() * 0.6);
        sparks.push({
          x: r.x,
          y: r.y,
          vx: Math.cos(a) * v,
          vy: Math.sin(a) * v,
          life: 1,
          color: Math.random() < 0.25 ? "#ffffff" : r.color,
        });
      }
    };
    const step = () => {
      raf = 0;
      ctx.clearRect(0, 0, w, h);
      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i];
        r.y += r.vy;
        ctx.fillStyle = r.color;
        ctx.beginPath();
        ctx.arc(r.x, r.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,0.5)";
        ctx.fillRect(r.x - 1, r.y + 4, 2, 10);
        if (r.y <= r.top) {
          burst(r);
          rockets.splice(i, 1);
        }
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.vx *= 0.985;
        s.vy = s.vy * 0.985 + 0.06;
        s.x += s.vx;
        s.y += s.vy;
        s.life -= 0.012;
        if (s.life <= 0) {
          sparks.splice(i, 1);
          continue;
        }
        ctx.globalAlpha = Math.min(1, s.life * 1.4);
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 1.6 + s.life * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (rockets.length || sparks.length) raf = requestAnimationFrame(step);
    };
    return () => {
      timers.forEach(clearTimeout);
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, [delay, bursts]);
  return (
    <canvas
      ref={ref}
      aria-hidden
      data-testid="fireworks"
      className="pointer-events-none absolute inset-0 z-20 size-full"
    />
  );
}
