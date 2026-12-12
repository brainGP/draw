"use client";

import Link from "next/link";
import { LogOut, Settings, LayoutGrid } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import { SignOutDialog } from "@/components/sign-out-dialog";
import { UserAvatar } from "@/components/ui/avatar";

type Props = { name: string | null; email: string; image: string | null };

const itemClass =
  "flex h-11 cursor-default items-center gap-3 rounded-full px-4 text-sm font-semibold text-paper outline-none data-highlighted:bg-paper/15";

export function UserMenu({ name, email, image }: Props) {
  const [signingOut, setSigningOut] = useState(false);
  return (
    <>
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
            className="z-50 min-w-60 origin-(--radix-dropdown-menu-content-transform-origin) rounded-[24px] bg-midnight p-2 text-paper data-[state=closed]:animate-[pop-out_90ms_ease-in_both] data-[state=open]:animate-[pop-in_150ms_cubic-bezier(.2,.9,.3,1.15)]"
          >
            <div className="px-4 py-3">
              <p className="truncate text-sm font-medium">{name ?? "Unnamed artist"}</p>
              <p className="truncate text-xs text-paper/70">{email}</p>
            </div>
            <DropdownMenu.Separator className="mx-3 my-1 h-px bg-paper/15" />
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
            <DropdownMenu.Separator className="mx-3 my-1 h-px bg-paper/15" />
            <DropdownMenu.Item className={itemClass} onSelect={() => setSigningOut(true)}>
              <LogOut size={15} aria-hidden /> Sign out
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <SignOutDialog open={signingOut} onOpenChange={setSigningOut} />
    </>
  );
}
