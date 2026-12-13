import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { RenderHarness } from "@/components/dev/render-harness";
import { devPagesEnabled } from "@/lib/dev-pages";
import { headingClasses } from "@/components/ui/typography";

export const metadata: Metadata = {
  title: "Renderer harness",
  robots: { index: false, follow: false },
};

/**
 * Phase 3 M2: drives the renderer core on generated documents for the E2E tests (reference
 * comparison, context loss, eviction, zoom/pan timing). Not the drawing workspace (M5).
 * Developer page: 404 in production unless DRAWTOGETHER_DEV_PAGES=1 (see lib/dev-pages.ts).
 */
export default function RenderHarnessPage() {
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
      <h1 className={headingClasses("section", "mt-1")}>Renderer harness</h1>
      <RenderHarness />
    </main>
  );
}
