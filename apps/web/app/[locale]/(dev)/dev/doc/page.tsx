import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { DocHarness } from "@/components/dev/doc-harness";
import { devPagesEnabled } from "@/lib/dev-pages";
import { headingClasses } from "@/components/ui/typography";

export const metadata: Metadata = {
  title: "Document harness",
  robots: { index: false, follow: false },
};

/**
 * Phase 3 M1: exercises the drawing document (DocStore + local IndexedDB persistence) in a
 * real browser for the E2E tests. Not the drawing workspace (that is M5). Developer page:
 * proxy.ts returns 404 for it in production unless DRAWTOGETHER_DEV_PAGES=1.
 */
export default function DocHarnessPage() {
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
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <p className="text-[13px] text-dim">Developer page · not linked from the app</p>
      <h1 className={headingClasses("title", "mt-1")}>Document harness</h1>
      <DocHarness />
    </main>
  );
}
