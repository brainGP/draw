"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Home, Menu, Plus, Trash2, UserRound, Users, X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import { Brand } from "@/components/brand";
import { QuotaMeter } from "@/components/dashboard/quota-meter";
import { buttonClasses } from "@/components/ui/button";
import { useQuota } from "@/lib/projects/client";
import { cn } from "@/lib/utils";

const ITEMS = [
  { href: "/lobby", view: null, label: "Home", icon: Home },
  { href: "/lobby?view=shared", view: "shared", label: "Shared with me", icon: Users },
  { href: "/lobby?view=trash", view: "trash", label: "Recently deleted", icon: Trash2 },
  { href: "/settings", view: null, label: "Profile", icon: UserRound },
] as const;

function useIsActive() {
  const pathname = usePathname();
  const view = useSearchParams().get("view");
  return (item: (typeof ITEMS)[number]) => {
    const path = item.href.split("?")[0];
    if (path !== pathname) return false;
    return path === "/lobby" ? (view ?? null) === item.view : true;
  };
}

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const isActive = useIsActive();
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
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
              "flex h-10 items-center gap-3 rounded-control px-3 text-sm transition-colors",
              active ? "bg-elev font-medium text-fg" : "text-dim hover:bg-elev/60 hover:text-fg",
            )}
          >
            <Icon size={17} aria-hidden className={active ? "text-accent" : undefined} />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

function NewCanvasLink({ onNavigate }: { onNavigate?: () => void }) {
  const { data } = useQuota();
  if (data && data.used >= data.limit) {
    return (
      <button
        type="button"
        disabled
        title="You've reached the 100-canvas limit. Delete a canvas to create another."
        className={buttonClasses({ className: "w-full" })}
      >
        <Plus size={16} aria-hidden /> New canvas
      </button>
    );
  }
  return (
    <Link
      href="/lobby?new=1"
      scroll={false}
      onClick={onNavigate}
      className={buttonClasses({ className: "w-full" })}
    >
      <Plus size={16} aria-hidden /> New canvas
    </Link>
  );
}

export function SidebarNav() {
  return (
    <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 pt-2">
      <NewCanvasLink />
      <NavList />
    </div>
  );
}

/** Below `lg`: a menu button that opens the same navigation in a slide-in panel. */
export function MobileNav() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <D.Root open={open} onOpenChange={setOpen}>
      <D.Trigger
        aria-label="Open navigation"
        className="flex size-10 items-center justify-center rounded-control text-dim hover:bg-elev hover:text-fg"
      >
        <Menu size={20} />
      </D.Trigger>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-[fade-in_150ms_ease-out]" />
        <D.Content className="fixed inset-y-0 left-0 z-50 flex w-[min(84vw,300px)] flex-col border-r border-line bg-panel pt-[env(safe-area-inset-top)] shadow-2xl outline-none data-[state=open]:animate-[fade-in_150ms_ease-out]">
          <D.Title className="sr-only">Navigation</D.Title>
          <D.Description className="sr-only">Main navigation and quota</D.Description>
          <div className="flex h-14 items-center justify-between px-4">
            <Brand href="/lobby" />
            <D.Close
              aria-label="Close navigation"
              className="flex size-10 items-center justify-center rounded-control text-dim hover:bg-elev hover:text-fg"
            >
              <X size={20} />
            </D.Close>
          </div>
          <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 pt-2">
            <NewCanvasLink onNavigate={close} />
            <NavList onNavigate={close} />
          </div>
          <div className="border-t border-line p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <QuotaMeter />
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
