import type { ComponentProps, ElementType } from "react";
import { cn } from "@/lib/utils";

/**
 * Text styles, named by role instead of size so every page uses the same scale.
 * Headings use the display face (Outfit); body text the UI face (Inter).
 */
const headingSizes = {
  /** Page banners and the landing hero. */
  display: "text-[clamp(2.25rem,5vw,4rem)] leading-none font-extrabold tracking-tight",
  /** The main heading of a page or a full-screen message. */
  page: "text-3xl leading-tight font-extrabold tracking-tight sm:text-4xl",
  /** Cards, dialogs, sections inside a page. */
  title: "text-2xl leading-tight font-extrabold tracking-tight",
  /** Smaller blocks: a panel's or a list's heading. */
  section: "text-lg leading-snug font-extrabold tracking-tight",
} as const;

export type HeadingSize = keyof typeof headingSizes;

export function headingClasses(size: HeadingSize = "title", className?: string) {
  return cn("font-display text-balance", headingSizes[size], className);
}

type HeadingProps = ComponentProps<"h2"> & {
  /** The element (h1–h3); the look comes from `size`. */
  as?: "h1" | "h2" | "h3" | "p";
  size?: HeadingSize;
};

export function Heading({ as = "h2", size = "title", className, ...props }: HeadingProps) {
  const Tag = as as ElementType;
  return <Tag className={headingClasses(size, className)} {...props} />;
}

const textSizes = { lg: "text-[16px]", md: "text-[15px]", sm: "text-[13px]", xs: "text-[12px]" };
const textTones = { fg: "text-fg", dim: "text-dim", inherit: "" };

export function textClasses({
  size = "md",
  tone = "dim",
  className,
}: { size?: keyof typeof textSizes; tone?: keyof typeof textTones; className?: string } = {}) {
  return cn(textSizes[size], textTones[tone], className);
}

type TextProps = ComponentProps<"p"> & {
  as?: "p" | "span" | "div";
  size?: keyof typeof textSizes;
  tone?: keyof typeof textTones;
};

/** Body text. Default: 15 px, dim (secondary). */
export function Text({ as = "p", size, tone, className, ...props }: TextProps) {
  const Tag = as as ElementType;
  return <Tag className={textClasses({ size, tone, className })} {...props} />;
}

export const eyebrowClasses = "text-[12px] font-bold tracking-wide text-dim uppercase";

/** A small all-caps label above a heading or a group ("SORT BY", "ERROR 404"). */
export function Eyebrow({ className, ...props }: ComponentProps<"p">) {
  return <p className={cn(eyebrowClasses, className)} {...props} />;
}
