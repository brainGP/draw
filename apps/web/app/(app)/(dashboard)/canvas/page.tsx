import type { Metadata } from "next";
import { Suspense } from "react";
import { CanvasesPageSkeleton } from "@/components/canvases/canvases-skeleton";
import { CanvasesView } from "@/components/canvases/canvases-view";
import { requireUser } from "@/lib/auth/session";
import { PageTransition } from "@/components/page-transition";

export const metadata: Metadata = { title: "Your canvases" };

export default function CanvasesPage() {
  return (
    <PageTransition>
      <main className="flex-1">
        <Suspense fallback={<CanvasesPageSkeleton />}>
          <Canvases />
        </Suspense>
      </main>
    </PageTransition>
  );
}

async function Canvases() {
  const user = await requireUser("/canvas");
  const firstName = user.name?.trim().split(/\s+/)[0] ?? null;
  return <CanvasesView firstName={firstName} userId={user.id} />;
}
