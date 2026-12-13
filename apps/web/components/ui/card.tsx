import type { ComponentProps, ElementType } from "react";
import { cn } from "@/lib/utils";

/**
 * The colour blocks the whole app is built from (DESIGN.md: rounded fills, no borders, no
 * shadows). One place for their fill, corner and padding, so every page matches.
 *
 *   tone     paper (white, on Daylight pages) · daylight (on white) · midnight (dark)
 *   radius   slab 32 px (page sections) · card 28 px (tiles) · panel 24 px (nested blocks)
 *   padding  none · sm 8 px (holds a picture) · md 16 px · lg 24→32 px (sections, forms)
 */
const tones = {
  paper: "bg-paper",
  daylight: "bg-daylight",
  midnight: "bg-midnight text-paper",
} as const;
const radii = { slab: "rounded-slab", card: "rounded-card", panel: "rounded-panel" } as const;
const paddings = { none: "", sm: "p-2", md: "p-4", lg: "p-6 sm:p-8" } as const;

export type CardOptions = {
  tone?: keyof typeof tones;
  radius?: keyof typeof radii;
  padding?: keyof typeof paddings;
  className?: string;
};

export function cardClasses({
  tone = "paper",
  radius = "slab",
  padding = "lg",
  className,
}: CardOptions = {}) {
  return cn(tones[tone], radii[radius], paddings[padding], className);
}

type CardProps<E extends ElementType> = CardOptions & { as?: E } & Omit<
    ComponentProps<E>,
    keyof CardOptions | "as"
  >;

export function Card<E extends ElementType = "div">({
  as,
  tone,
  radius,
  padding,
  className,
  ...props
}: CardProps<E>) {
  const Tag = (as ?? "div") as ElementType;
  return <Tag className={cardClasses({ tone, radius, padding, className })} {...props} />;
}
