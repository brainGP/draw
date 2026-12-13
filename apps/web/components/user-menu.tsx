"use client";

import Link from "next/link";
import { ChevronsUpDown, LogOut, Settings, LayoutGrid } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import { SignOutDialog } from "@/components/sign-out-dialog";
import { UserAvatar } from "@/components/ui/avatar";
import { menuClasses } from "@/components/ui/menu";
import { cn } from "@/lib/utils";

type Props = {
  name: string | null;
  email: string;
  image: string | null;
  username?: string | null;
  /** "row": the sidebar's whole profile block (avatar, name, email) opens the menu upward. */
  variant?: "avatar" | "row";
};

export function UserMenu({ name, email, image, username, variant = "avatar" }: Props) {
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
              <span className="block truncate text-dim">{username ? `@${username}` : email}</span>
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
            className={cn(menuClasses.content, "min-w-60")}
          >
            <div className="px-4 py-3">
              <p className="truncate text-sm font-medium">{name ?? "Unnamed artist"}</p>
              {username && (
                <p className="truncate text-xs font-semibold text-sunshine">@{username}</p>
              )}
              <p className="truncate text-xs text-paper/70">{email}</p>
            </div>
            <DropdownMenu.Separator className={menuClasses.separator} />
            <DropdownMenu.Item asChild className={menuClasses.item}>
              <Link href="/canvas">
                <LayoutGrid size={15} aria-hidden /> Your canvases
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item asChild className={menuClasses.item}>
              <Link href="/settings">
                <Settings size={15} aria-hidden /> Profile &amp; settings
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Separator className={menuClasses.separator} />
            <DropdownMenu.Item className={menuClasses.item} onSelect={() => setSigningOut(true)}>
              <LogOut size={15} aria-hidden /> Sign out
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <SignOutDialog open={signingOut} onOpenChange={setSigningOut} />
    </>
  );
}
