import type { Metadata } from "next";
import { Suspense } from "react";
import { LobbyView } from "@/components/lobby/lobby-view";
import { requireUser } from "@/lib/auth/session";
import { PageTransition } from "@/components/page-transition";

export const metadata: Metadata = { title: "Lobby" };

export default function LobbyPage() {
  return (
    <PageTransition>
      <main className="flex-1">
        <Suspense fallback={<LobbySkeleton />}>
          <Lobby />
        </Suspense>
      </main>
    </PageTransition>
  );
}

async function Lobby() {
  const user = await requireUser("/canvas");
  const firstName = user.name?.trim().split(/\s+/)[0] ?? null;
  return <LobbyView firstName={firstName} userId={user.id} />;
}

function LobbySkeleton() {
  return (
    <div aria-hidden className="mx-auto w-full max-w-7xl px-4 pt-8 sm:px-6 lg:px-8">
      <div className="h-4 w-24 animate-pulse rounded bg-elev" />
      <div className="mt-2 h-8 w-64 animate-pulse rounded bg-elev" />
      <div className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(210px,1fr))] lg:gap-4">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="aspect-[4/3.6] animate-pulse rounded-panel bg-panel" />
        ))}
      </div>
    </div>
  );
}
