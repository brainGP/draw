import type { CSSProperties, ReactNode } from "react";
import { Sparkles as SparkleIcon } from "lucide-react";
import { Sparkles, type Sparkle } from "@/components/sparkles";
import { StrokeMotif, type MotifVariant } from "@/components/stroke-motif";
import { cn } from "@/lib/utils";

/** Twinkling stars across a banner's right side (clear of the text on the left). */
const STARS: Sparkle[] = [
  { x: 52, y: 18, size: 22, delay: 0.2 },
  { x: 63, y: 58, size: 14, color: "var(--sunshine)", delay: 1.1 },
  { x: 74, y: 14, size: 28, color: "var(--sunshine)", delay: 0.6 },
  { x: 86, y: 40, size: 16, delay: 1.7 },
  { x: 94, y: 12, size: 12, delay: 2.3 },
  { x: 44, y: 72, size: 12, delay: 1.4 },
];

const delay = (ms: number) => ({ "--d": `${ms}ms` }) as CSSProperties;

/**
 * The colourful page header shared by Canvases, Shared with me, Recently deleted and
 * Profile: brush strokes that paint themselves (with the riding paintbrush) and then float,
 * shiny twinkling stars, a short cheerful badge, and text that rises in.
 */
export function PageBanner({
  color,
  motif,
  badge,
  title,
  subtitle,
  action,
  dark = false,
  subtitleTestId,
}: {
  /** Background class, e.g. "bg-grass". */
  color: string;
  /** Each page has its own brush-stroke design. */
  motif: MotifVariant;
  badge: string;
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  /** Dark title text (for light backgrounds such as sunshine). */
  dark?: boolean;
  subtitleTestId?: string;
}) {
  return (
    <div
      className={cn(
        "relative flex flex-wrap items-end justify-between gap-4 overflow-hidden rounded-[32px] px-6 py-8 sm:px-10 sm:py-10",
        color,
      )}
    >
      {/* Placed so the yellow stroke's round end stays inside the rounded corner. */}
      <div className="float pointer-events-none absolute right-[-36px] bottom-[-112px] w-[460px] max-sm:right-[-30px] max-sm:bottom-[-90px] max-sm:w-[340px] max-sm:opacity-60">
        <StrokeMotif brush variant={motif} className="w-full" />
      </div>
      <Sparkles stars={STARS} />
      <div className="relative">
        <p className="rise inline-flex items-center gap-1.5 rounded-full bg-paper px-3 py-1 text-[13px] font-semibold">
          <SparkleIcon size={14} aria-hidden className="text-tangerine" />
          {badge}
        </p>
        <h1
          className={cn(
            "rise mt-4 text-[clamp(2.25rem,5vw,4rem)] leading-[1] font-extrabold tracking-tight",
            dark ? "text-fg" : "text-white",
          )}
          style={delay(100)}
        >
          {title}
        </h1>
        {subtitle !== undefined && (
          <p
            className="rise mt-3 max-w-xl text-[15px] font-semibold"
            style={delay(200)}
            data-testid={subtitleTestId}
          >
            {subtitle}
          </p>
        )}
      </div>
      {action}
    </div>
  );
}
