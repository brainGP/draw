import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { cardClasses } from "./card";
import { Eyebrow, Heading, Text } from "./typography";

/**
 * A centred card that explains a state of the page: not found, no access, an error, an empty
 * list. Picture (art or icon), title, a sentence, then actions. The same everywhere.
 */
export function MessageCard({
  art,
  eyebrow,
  title,
  children,
  actions,
  size = "md",
  as = "h1",
  role,
  className,
}: {
  art?: ReactNode;
  eyebrow?: string;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  /** lg: a whole page about it (404); md: a card on a page. */
  size?: "md" | "lg";
  as?: "h1" | "h2";
  role?: "alert" | "status";
  className?: string;
}) {
  return (
    <div
      role={role}
      className={cardClasses({
        padding: "none",
        className: cn(
          "pop-in w-full text-center",
          size === "lg" ? "max-w-xl px-6 py-10 sm:px-12" : "max-w-md p-8",
          className,
        ),
      })}
    >
      {art && <div className="mx-auto flex w-fit justify-center">{art}</div>}
      {eyebrow && (
        <Eyebrow className={cn(art && "mt-4", "font-mono tracking-[0.2em]")}>{eyebrow}</Eyebrow>
      )}
      <Heading
        as={as}
        size={size === "lg" ? "page" : "title"}
        className={cn(eyebrow ? "mt-2" : art ? "mt-4" : "")}
      >
        {title}
      </Heading>
      {children && (
        <Text size={size === "lg" ? "lg" : "md"} className="mx-auto mt-3 max-w-sm">
          {children}
        </Text>
      )}
      {actions && <div className="mt-7 flex flex-wrap justify-center gap-2">{actions}</div>}
    </div>
  );
}

/** A full-screen backdrop that centres a MessageCard. */
export function MessageScreen({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <main className={cn("flex min-h-dvh items-center justify-center bg-daylight p-4", className)}>
      {children}
    </main>
  );
}
