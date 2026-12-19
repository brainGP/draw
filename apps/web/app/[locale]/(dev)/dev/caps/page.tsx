import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { CapsProbe } from "@/components/dev/caps-probe";
import { devPagesEnabled } from "@/lib/dev-pages";
import { headingClasses } from "@/components/ui/typography";

export const metadata: Metadata = {
  title: "Capability probe",
  robots: { index: false, follow: false },
};

/** Phase 3 M0: device capability probe (developer page, see lib/dev-pages.ts). */
export default function CapsPage() {
  return (
    <Suspense fallback={null}>
      <Gate />
    </Suspense>
  );
}

async function Gate() {
  await connection(); // decide at request time, not at build time
  if (!devPagesEnabled()) notFound();
  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
      <p className="text-[13px] text-dim">Developer page · not linked from the app</p>
      <h1 className={headingClasses("title", "mt-1")}>Capability probe</h1>
      <p className="mt-2 max-w-2xl text-sm text-dim">
        Measures what this browser and GPU actually support. Pen pressure, tilt and hover can only
        be learned from a real pen, so they stay “unknown” here.
      </p>
      <CapsProbe />
    </main>
  );
}
