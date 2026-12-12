import { cn } from "@/lib/utils";

/**
 * Shiny four-point stars that twinkle in a loop (scale, spin and glow), each with its own
 * delay so they never blink together. Decorative; still under reduced motion.
 */
export type Sparkle = {
  /** Position in % of the container. */
  x: number;
  y: number;
  /** Size in px. */
  size: number;
  color?: string;
  /** Seconds before the first twinkle. */
  delay?: number;
};

export function Sparkles({ stars, className }: { stars: Sparkle[]; className?: string }) {
  return (
    <div aria-hidden="true" className={cn("pointer-events-none absolute inset-0", className)}>
      {stars.map((s, i) => (
        <svg
          key={i}
          viewBox="0 0 24 24"
          className="sparkle absolute"
          style={{
            left: `${s.x}%`,
            top: `${s.y}%`,
            width: s.size,
            height: s.size,
            color: s.color ?? "var(--paper)",
            animationDelay: `${s.delay ?? i * 0.45}s`,
          }}
        >
          <path
            d="M12 0c.9 6.6 4.4 10.4 12 12-7.6 1.6-11.1 5.4-12 12-.9-6.6-4.4-10.4-12-12C7.6 10.4 11.1 6.6 12 0Z"
            fill="currentColor"
          />
        </svg>
      ))}
    </div>
  );
}
