import type { Metadata } from "next";
import { Suspense } from "react";
import { Providers } from "@/components/providers";
import { UsernameGate } from "@/components/username-gate";

/** Signed-in pages are private: never indexed (link previews still work). */
export const metadata: Metadata = { robots: { index: false, follow: false } };

/** Authenticated area. Every page below calls requireUser() itself. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <Providers>
      {children}
      <Suspense>
        <UsernameGate />
      </Suspense>
    </Providers>
  );
}
