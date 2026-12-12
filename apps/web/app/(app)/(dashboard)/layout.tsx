import { Suspense } from "react";
import { Brand } from "@/components/brand";
import { MobileNav, SidebarNav } from "@/components/dashboard/nav";
import { QuotaMeter } from "@/components/dashboard/quota-meter";
import { UserMenu } from "@/components/user-menu";
import { requireUser } from "@/lib/auth/session";

/** Lobby/profile shell: sidebar on desktop, top bar + slide-in navigation below `lg`. */
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-1">
      <aside className="sticky top-0 hidden h-dvh w-72 shrink-0 p-3 lg:flex">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[32px] bg-paper">
          <div className="flex h-20 items-center px-6">
            <Brand href="/lobby" />
          </div>
          <Suspense fallback={<div className="flex-1" />}>
            <SidebarNav />
          </Suspense>
          <div className="m-3 space-y-4 rounded-[24px] bg-daylight p-4">
            <QuotaMeter />
            <Suspense fallback={<div className="h-9" aria-hidden />}>
              <SidebarUser />
            </Suspense>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 bg-app/95 px-3 backdrop-blur lg:hidden">
          <div className="flex items-center gap-1">
            <Suspense fallback={<div className="size-10" />}>
              <MobileNav />
            </Suspense>
            <Brand href="/lobby" />
          </div>
          <Suspense fallback={<div className="size-8 rounded-full bg-elev" aria-hidden />}>
            <HeaderUser />
          </Suspense>
        </header>
        {children}
      </div>
    </div>
  );
}

async function HeaderUser() {
  const user = await requireUser();
  return <UserMenu name={user.name} email={user.email} image={user.image} />;
}

async function SidebarUser() {
  const user = await requireUser();
  return (
    <div className="flex items-center gap-3">
      <UserMenu name={user.name} email={user.email} image={user.image} />
      <div className="min-w-0 text-[13px]">
        <p className="truncate font-semibold">{user.name ?? "Unnamed artist"}</p>
        <p className="truncate text-dim">{user.email}</p>
      </div>
    </div>
  );
}
