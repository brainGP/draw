"use client";

import Link from "next/link";
import { LogOut, Settings, LayoutGrid } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { signOutAction } from "@/app/actions/auth";
import { UserAvatar } from "@/components/ui/avatar";

type Props = { name: string | null; email: string; image: string | null };

const itemClass =
  "flex h-9 cursor-default items-center gap-2 rounded-control px-2 text-[13px] text-fg outline-none data-highlighted:bg-elev";

export function UserMenu({ name, email, image }: Props) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className="rounded-full outline-offset-2"
        aria-label={`Account menu for ${name ?? email}`}
      >
        <UserAvatar name={name} email={email} image={image} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          className="z-50 min-w-56 rounded-panel border border-line bg-panel p-1 shadow-xl"
        >
          <div className="px-2 py-2">
            <p className="truncate text-sm font-medium">{name ?? "Unnamed artist"}</p>
            <p className="truncate text-xs text-dim">{email}</p>
          </div>
          <DropdownMenu.Separator className="my-1 h-px bg-line" />
          <DropdownMenu.Item asChild className={itemClass}>
            <Link href="/lobby">
              <LayoutGrid size={15} aria-hidden /> Lobby
            </Link>
          </DropdownMenu.Item>
          <DropdownMenu.Item asChild className={itemClass}>
            <Link href="/settings">
              <Settings size={15} aria-hidden /> Profile &amp; settings
            </Link>
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="my-1 h-px bg-line" />
          <form action={signOutAction}>
            <DropdownMenu.Item asChild className={itemClass}>
              <button type="submit" className="w-full">
                <LogOut size={15} aria-hidden /> Sign out
              </button>
            </DropdownMenu.Item>
          </form>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
