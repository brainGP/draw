import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Pills (DESIGN.md). Text on a colour fill is always Midnight; white only on Midnight. */
const variants = {
  primary: "bg-midnight text-paper hover:bg-[#2a2a33]",
  secondary: "bg-elev text-fg hover:bg-[#dcdcf0]",
  /** On a colour or tinted background (login, legal pages): a white pill. */
  paper: "bg-paper text-fg shadow-[0_1px_2px_rgba(16,16,20,0.06)] hover:bg-elev",
  ghost: "text-dim hover:bg-elev hover:text-fg",
  danger: "bg-danger/10 text-danger hover:bg-danger/15",
  sky: "bg-sky text-midnight hover:brightness-105",
  grass: "bg-grass text-midnight hover:brightness-105",
  bubblegum: "bg-bubblegum text-midnight hover:brightness-105",
  sunshine: "bg-sunshine text-midnight hover:brightness-105",
} as const;

const sizes = {
  sm: "h-9 px-4 text-[13px]",
  md: "h-11 px-5 text-sm",
  lg: "h-14 px-7 text-base",
} as const;

export type ButtonProps = ComponentProps<"button"> & {
  variant?: keyof typeof variants;
  size?: keyof typeof sizes;
};

export function buttonClasses({
  variant = "primary",
  size = "md",
  className,
}: Pick<ButtonProps, "variant" | "size" | "className"> = {}) {
  return cn(
    "inline-flex items-center justify-center gap-2 rounded-full font-semibold whitespace-nowrap",
    "transition-[background-color,filter,transform] duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50",
    variants[variant],
    sizes[size],
    className,
  );
}

export function Button({ variant, size, className, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={buttonClasses({ variant, size, className })} {...props} />;
}
