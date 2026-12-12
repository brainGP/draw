import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * Round icon-only buttons, one size everywhere: 44 × 44 px (`size-11`), the same as the tool
 * rail and a comfortable touch target. Use `IconButton` for a plain <button>, or
 * `iconButtonClasses()` for Links and Radix triggers.
 */
const variants = {
  /** No fill until hovered (toolbars, card headers). */
  ghost: "text-fg hover:bg-daylight",
  /** Quiet fill, for buttons on white (back, sheet close, triggers). */
  soft: "bg-daylight text-fg hover:bg-elev",
  /** White, for buttons over artwork or on tinted panels. */
  paper: "bg-paper text-fg hover:bg-paper/90",
  /** Dim icon that darkens on hover (secondary actions). */
  muted: "text-dim hover:bg-elev hover:text-fg",
  /** On Midnight surfaces (notices, dark cards). */
  dark: "bg-paper/15 text-paper hover:bg-paper/25",
} as const;

export type IconButtonVariant = keyof typeof variants;

export function iconButtonClasses({
  variant = "ghost",
  className,
}: { variant?: IconButtonVariant; className?: string } = {}) {
  return cn(
    "inline-flex size-11 shrink-0 items-center justify-center rounded-full",
    "transition-[background-color,color,transform,opacity] duration-150 active:scale-90",
    "disabled:pointer-events-none disabled:opacity-40",
    variants[variant],
    className,
  );
}

export type IconButtonProps = ComponentProps<"button"> & {
  variant?: IconButtonVariant;
  /** What it does, for screen readers and the tooltip (icon buttons have no visible text). */
  label: string;
};

export function IconButton({
  variant,
  label,
  className,
  type = "button",
  title,
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={props["aria-label"] ?? label}
      title={title ?? label}
      className={iconButtonClasses({ variant, className })}
      {...props}
    />
  );
}
