"use client";

import Link from "@/components/i18n/link";
import { ChevronsUpDown, Languages, LogOut, Settings, LayoutGrid } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import { SignOutDialog } from "@/components/sign-out-dialog";
import { UserAvatar } from "@/components/ui/avatar";
import { menuClasses } from "@/components/ui/menu";
import { cn } from "@/lib/utils";
import { goToLocale, otherLocales } from "@/components/i18n/language-switcher";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { LOCALE_NAMES } from "@/lib/i18n/config";
import { format } from "@/lib/i18n/format";

type Props = {
  name: string | null;
  email: string;
  image: string | null;
  username?: string | null;
  /** "row": the sidebar's whole profile block (avatar, name, email) opens the menu upward. */
  variant?: "avatar" | "row";
};

export function UserMenu({ name, email, image, username, variant = "avatar" }: Props) {
  const t = useMessages();
  const locale = useLocale();
  const [signingOut, setSigningOut] = useState(false);
  const label = format(t.userMenu.label, { name: name ?? email });
  return (
    <>
      <DropdownMenu.Root>
        {variant === "row" ? (
          <DropdownMenu.Trigger
            className="group -m-2 flex w-[calc(100%+1rem)] min-w-0 items-center gap-3 rounded-[18px] p-2 text-left outline-offset-2 transition-colors hover:bg-paper data-[state=open]:bg-paper"
            aria-label={label}
            data-testid="sidebar-user"
          >
            <UserAvatar name={name} email={email} image={image} />
            <span className="min-w-0 flex-1 text-[13px]">
              <span className="block truncate font-semibold">{name ?? t.common.unnamedArtist}</span>
              <span className="block truncate text-dim">{username ? `@${username}` : email}</span>
            </span>
            <ChevronsUpDown size={15} aria-hidden className="shrink-0 text-dim" />
          </DropdownMenu.Trigger>
        ) : (
          <DropdownMenu.Trigger className="rounded-full outline-offset-2" aria-label={label}>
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
              <p className="truncate text-sm font-medium">{name ?? t.common.unnamedArtist}</p>
              {username && (
                <p className="truncate text-xs font-semibold text-sunshine">@{username}</p>
              )}
              <p className="truncate text-xs text-paper/70">{email}</p>
            </div>
            <DropdownMenu.Separator className={menuClasses.separator} />
            <DropdownMenu.Item asChild className={menuClasses.item}>
              <Link href="/canvas">
                <LayoutGrid size={15} aria-hidden /> {t.common.yourCanvases}
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item asChild className={menuClasses.item}>
              <Link href="/settings">
                <Settings size={15} aria-hidden /> {t.userMenu.settings}
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Separator className={menuClasses.separator} />
            <DropdownMenu.Item className={menuClasses.item} onSelect={() => setSigningOut(true)}>
              <LogOut size={15} aria-hidden /> {t.common.signOut}
            </DropdownMenu.Item>
            <DropdownMenu.Separator className={menuClasses.separator} />
            <DropdownMenu.Label className={menuClasses.label}>
              {t.language.label}
            </DropdownMenu.Label>
            {otherLocales(locale).map((l) => (
              <DropdownMenu.Item
                key={l}
                lang={l}
                className={menuClasses.item}
                onSelect={() => goToLocale(l)}
                data-testid={`menu-locale-${l}`}
              >
                <Languages size={15} aria-hidden /> {LOCALE_NAMES[l]}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <SignOutDialog open={signingOut} onOpenChange={setSigningOut} />
    </>
  );
}
