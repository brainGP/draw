import type { Metadata } from "next";
import { Suspense } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Lobby" };

/** Phase 1 placeholder. The project gallery arrives in Phase 2. */
export default function LobbyPage() {
  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
      <Suspense fallback={<LobbySkeleton />}>
        <LobbyContent />
      </Suspense>
    </main>
  );
}

async function LobbyContent() {
  const user = await requireUser("/lobby");
  const firstName = user.name?.split(" ")[0];
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">
            {firstName ? `Welcome, ${firstName}` : "Welcome"}
          </h1>
          <p className="mt-1 text-sm text-dim">0 / 100 canvases</p>
        </div>
        <Button disabled title="Available in the next phase">
          <Plus size={16} aria-hidden /> New canvas
        </Button>
      </div>
      <section
        aria-label="Your canvases"
        className="mt-8 flex min-h-64 flex-col items-center justify-center rounded-panel border border-dashed border-line p-8 text-center"
      >
        <p className="font-medium">Your canvases will appear here</p>
        <p className="mt-1 max-w-md text-sm text-dim">
          Creating, renaming, duplicating and sharing canvases is the next milestone. You are signed
          in, and your session is saved, so you can come back any time.
        </p>
      </section>
    </>
  );
}

function LobbySkeleton() {
  return (
    <div aria-hidden>
      <div className="h-8 w-56 animate-pulse rounded-control bg-elev" />
      <div className="mt-8 h-64 animate-pulse rounded-panel bg-panel" />
    </div>
  );
}
