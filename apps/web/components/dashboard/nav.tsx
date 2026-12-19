"use client";

import Link from "@/components/i18n/link";
import { useSearchParams } from "next/navigation";
import { useRoutePath } from "@/lib/i18n/navigation";
import { useState } from "react";
import { Gem, Home, Menu, Plus, Trash2, UserRound, Users, X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import { Brand } from "@/components/brand";
import { QuotaMeter } from "@/components/dashboard/quota-meter";
import { buttonClasses } from "@/components/ui/button";
import { useQuota } from "@/lib/projects/client";
import { canvasLimitHint } from "@/lib/projects/quota-copy";
import { cn } from "@/lib/utils";
import { useLocale, useMessages } from "@/lib/i18n/client";

const ITEMS = [
  { href: "/canvas", view: null, label: "home", icon: Home },
  { href: "/canvas?view=shared", view: "shared", label: "shared", icon: Users },
  { href: "/canvas?view=trash", view: "trash", label: "trash", icon: Trash2 },
  { href: "/settings", view: null, label: "profile", icon: UserRound },
  { href: "/settings/plan", view: null, label: "plan", icon: Gem },
] as const;

function useIsActive() {
  const pathname = useRoutePath();
  const view = useSearchParams().get("view");
  return (item: (typeof ITEMS)[number]) => {
    const path = item.href.split("?")[0];
    if (path !== pathname) return false;
    return path === "/canvas" ? (view ?? null) === item.view : true;
  };
}

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const isActive = useIsActive();
  const t = useMessages();
  return (
    <nav aria-label={t.nav.main} className="flex flex-col gap-1">
      {ITEMS.map((item) => {
        const active = isActive(item);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-12 items-center gap-3 rounded-full px-4 text-[15px] font-semibold transition-colors",
              active ? "bg-midnight text-paper" : "text-fg hover:bg-elev",
            )}
          >
            <Icon size={18} aria-hidden className={active ? "text-sunshine" : undefined} />
            {t.nav[item.label]}
          </Link>
        );
      })}
    </nav>
  );
}

function NewCanvasLink({ onNavigate }: { onNavigate?: () => void }) {
  const { data } = useQuota();
  const t = useMessages();
  const locale = useLocale();
  if (data && data.used >= data.limit) {
    return (
      <button
        type="button"
        disabled
        title={canvasLimitHint(data.used, data.limit, { locale, t }) ?? undefined}
        className={buttonClasses({ variant: "sunshine", size: "lg", className: "w-full" })}
      >
        <Plus size={18} aria-hidden /> {t.nav.newCanvas}
      </button>
    );
  }
  return (
    <Link
      href="/canvas?new=1"
      scroll={false}
      onClick={onNavigate}
      className={buttonClasses({ variant: "sunshine", size: "lg", className: "lift w-full" })}
    >
      <Plus size={18} aria-hidden /> {t.nav.newCanvas}
    </Link>
  );
}

export function SidebarNav() {
  return (
    <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-4 pt-2">
      <NewCanvasLink />
      <NavList />
    </div>
  );
}

/** Below `lg`: a menu button that opens the same navigation in a slide-in panel. */
export function MobileNav() {
  const t = useMessages();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <D.Root open={open} onOpenChange={setOpen}>
      <D.Trigger
        aria-label={t.nav.open}
        className="flex size-11 items-center justify-center rounded-full bg-elev text-fg hover:bg-[#dcdcf0]"
      >
        <Menu size={20} />
      </D.Trigger>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-midnight/45 data-[state=closed]:animate-[fade-out_140ms_ease-in_both] data-[state=open]:animate-[fade-in_150ms_ease-out]" />
        <D.Content className="fixed inset-y-2 left-2 z-50 flex w-[min(84vw,300px)] flex-col rounded-slab bg-paper pt-[env(safe-area-inset-top)] outline-none data-[state=closed]:animate-[drawer-out_160ms_ease-in_both] data-[state=open]:animate-[drawer-in_220ms_cubic-bezier(.2,.9,.3,1)]">
          <D.Title className="sr-only">{t.nav.title}</D.Title>
          <D.Description className="sr-only">{t.nav.description}</D.Description>
          <div className="flex h-20 items-center justify-between px-5">
            <Brand href="/canvas" />
            <D.Close
              aria-label={t.nav.close}
              className="flex size-11 items-center justify-center rounded-full bg-elev text-fg hover:bg-[#dcdcf0]"
            >
              <X size={20} />
            </D.Close>
          </div>
          <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 pt-2">
            <NewCanvasLink onNavigate={close} />
            <NavList onNavigate={close} />
          </div>
          <div className="m-3 rounded-panel bg-daylight p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <QuotaMeter />
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
