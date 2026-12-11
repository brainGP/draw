"use client";

import { Avatar as AvatarPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

function initials(name: string | null, email: string) {
  const source = name?.trim() || email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

export function UserAvatar({
  name,
  email,
  image,
  size = 32,
  className,
}: {
  name: string | null;
  email: string;
  image: string | null;
  size?: number;
  className?: string;
}) {
  return (
    <AvatarPrimitive.Root
      className={cn(
        "inline-flex shrink-0 overflow-hidden rounded-full bg-elev select-none",
        className,
      )}
      style={{ width: size, height: size }}
    >
      {image && (
        <AvatarPrimitive.Image
          src={image}
          alt=""
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover"
        />
      )}
      <AvatarPrimitive.Fallback
        delayMs={image ? 400 : 0}
        className="flex h-full w-full items-center justify-center text-xs font-semibold text-dim"
      >
        {initials(name, email)}
      </AvatarPrimitive.Fallback>
    </AvatarPrimitive.Root>
  );
}
