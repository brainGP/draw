import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { DrawHarness } from "@/components/dev/draw-harness";
import { devPagesEnabled } from "@/lib/dev-pages";
import { headingClasses } from "@/components/ui/typography";

export const metadata: Metadata = {
  title: "Drawing harness",
  robots: { index: false, follow: false },
};

/**
 * Phase 3 M3: input → stroke → dabs on an in-memory generated document, for the E2E tests
 * (live ≡ replay, reference comparison, mouse and pen input, drawing frame times) and for
 * recording real pen traces. Nothing is saved. Not the drawing workspace (M5).
 * Developer page: 404 in production unless DRAWTOGETHER_DEV_PAGES=1 (see lib/dev-pages.ts).
 */
export default function DrawHarnessPage() {
  return (
    <Suspense fallback={null}>
      <Gate />
    </Suspense>
  );
}

async function Gate() {
  await connection();
  if (!devPagesEnabled()) notFound();
  return (
    <main className="px-4 py-6">
      <p className="text-[13px] text-dim">Developer page · not linked from the app</p>
      <h1 className={headingClasses("section", "mt-1")}>Drawing harness</h1>
      <p className="mt-1 text-[13px] text-dim">
        In-memory test document: nothing on this page is saved, and it disappears on reload.
      </p>
      <DrawHarness />
    </main>
  );
}
