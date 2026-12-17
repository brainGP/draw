import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { PaddleCheckout } from "@/components/billing/paddle-checkout";
import { cardClasses } from "@/components/ui/card";
import { Heading } from "@/components/ui/typography";
import { paddlePublicConfig } from "@/lib/billing/paddle/config";

export const metadata: Metadata = { title: "Checkout", robots: { index: false, follow: false } };

/**
 * /pay: the checkout page and Paddle's default payment link (stage C3, step 3). It loads
 * Paddle.js, which opens the checkout for `?_ptxn=`. The only page whose security headers
 * allow Paddle (next.config.ts), so it is always reached by a full page load. Open to
 * signed-out visitors: Paddle's emails (a card to update) link here too, and the
 * transaction in the address already says who it is for.
 */
export default function PayPage() {
  return (
    <main className="mx-auto w-full max-w-xl flex-1 px-4 py-12">
      <section className={cardClasses({ className: "settle-in" })}>
        <Heading as="h1" size="section">
          Checkout
        </Heading>
        <div className="mt-3">
          <Suspense fallback={<p className="text-sm text-dim">Opening the secure checkout…</p>}>
            <Pay />
          </Suspense>
        </div>
      </section>
    </main>
  );
}

async function Pay() {
  // The settings are read when the page is requested, not at build time.
  await connection();
  const config = paddlePublicConfig();
  if (!config) return <p className="text-sm text-dim">Payments aren&apos;t set up yet.</p>;
  return <PaddleCheckout environment={config.environment} token={config.clientToken} />;
}
