"use client";

import Link from "next/link";
import { ChevronsUpDown, LogOut, Settings, LayoutGrid } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import { SignOutDialog } from "@/components/sign-out-dialog";
import { UserAvatar } from "@/components/ui/avatar";

type Props = {
  name: string | null;
  email: string;
  image: string | null;
  /** "row": the sidebar's whole profile block (avatar, name, email) opens the menu upward. */
  variant?: "avatar" | "row";
};

const itemClass =
  "flex h-11 cursor-default items-center gap-3 rounded-full px-4 text-sm font-semibold text-paper outline-none data-highlighted:bg-paper/15";

export function UserMenu({ name, email, image, variant = "avatar" }: Props) {
  const [signingOut, setSigningOut] = useState(false);
  return (
    <>
      <DropdownMenu.Root>
        {variant === "row" ? (
          <DropdownMenu.Trigger
            className="group -m-2 flex w-[calc(100%+1rem)] min-w-0 items-center gap-3 rounded-[18px] p-2 text-left outline-offset-2 transition-colors hover:bg-paper data-[state=open]:bg-paper"
            aria-label={`Account menu for ${name ?? email}`}
            data-testid="sidebar-user"
          >
            <UserAvatar name={name} email={email} image={image} />
            <span className="min-w-0 flex-1 text-[13px]">
              <span className="block truncate font-semibold">{name ?? "Unnamed artist"}</span>
              <span className="block truncate text-dim">{email}</span>
            </span>
            <ChevronsUpDown size={15} aria-hidden className="shrink-0 text-dim" />
          </DropdownMenu.Trigger>
        ) : (
          <DropdownMenu.Trigger
            className="rounded-full outline-offset-2"
            aria-label={`Account menu for ${name ?? email}`}
          >
            <UserAvatar name={name} email={email} image={image} />
          </DropdownMenu.Trigger>
        )}
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align={variant === "row" ? "start" : "end"}
            side={variant === "row" ? "top" : "bottom"}
            sideOffset={8}
            className="z-50 min-w-60 origin-(--radix-dropdown-menu-content-transform-origin) rounded-[24px] bg-midnight p-2 text-paper data-[state=closed]:animate-[pop-out_90ms_ease-in_both] data-[state=open]:animate-[pop-in_150ms_cubic-bezier(.2,.9,.3,1.15)]"
          >
            <div className="px-4 py-3">
              <p className="truncate text-sm font-medium">{name ?? "Unnamed artist"}</p>
              <p className="truncate text-xs text-paper/70">{email}</p>
            </div>
            <DropdownMenu.Separator className="mx-3 my-1 h-px bg-paper/15" />
            <DropdownMenu.Item asChild className={itemClass}>
              <Link href="/canvas">
                <LayoutGrid size={15} aria-hidden /> Your canvases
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
