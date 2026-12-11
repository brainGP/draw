import { Suspense } from "react";
import { Brand } from "@/components/brand";
import { UserMenu } from "@/components/user-menu";
import { requireUser } from "@/lib/auth/session";

/** Authenticated shell. Every page below also calls requireUser() itself. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col">
      <header className="flex h-14 items-center justify-between border-b border-line bg-panel px-4 sm:px-6">
        <Brand href="/lobby" />
        <Suspense fallback={<div className="h-8 w-8 rounded-full bg-elev" aria-hidden />}>
          <HeaderUser />
        </Suspense>
      </header>
      {children}
    </div>
  );
}

async function HeaderUser() {
  const user = await requireUser();
  return <UserMenu name={user.name} email={user.email} image={user.image} />;
}
