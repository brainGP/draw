"use client";

import { useState } from "react";
import { z } from "zod";
import { buttonClasses } from "@/components/ui/button";
import { apiFetch } from "@/lib/api/api-fetch";
import { ApiError } from "@/lib/api/errors";
import type { BillingInterval } from "@/lib/billing/plans";

/**
 * The plan page's billing buttons (stage C3, step 3). Each asks the server first (a Paddle
 * transaction for this account, or a fresh portal link), then leaves with a full page load:
 * the checkout page needs its own security headers, and the portal is Paddle's site.
 */
function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run(key: string, go: () => Promise<string>) {
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      const to = await go();
      // A full navigation is intended (see above).
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(to);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work. Try again.");
      setBusy(null);
    }
  }
  return { busy, error, run };
}

const Checkout = z.object({ transactionId: z.string().regex(/^txn_[a-z\d]{26}$/) });
const Portal = z.object({ url: z.url({ protocol: /^https$/ }) });

/** One button per price; the chosen one opens Paddle's checkout on /pay. */
export function BuyProButtons({
  options,
}: {
  options: { interval: BillingInterval; label: string; note?: string }[];
}) {
  const { busy, error, run } = useAction();
  return (
    <div>
      <div className="flex flex-wrap gap-3">
        {options.map((o, i) => (
          <button
            key={o.interval}
            type="button"
            disabled={busy !== null}
            data-testid={`buy-pro-${o.interval}`}
            className={buttonClasses({ variant: i === 0 ? "primary" : "secondary" })}
            onClick={() =>
              void run(o.interval, async () => {
                const { transactionId } = await apiFetch("/api/billing/checkout", {
                  schema: Checkout,
                  method: "POST",
                  body: { interval: o.interval },
                });
                return `/pay?_ptxn=${transactionId}`;
              })
            }
          >
            {busy === o.interval ? "Opening checkout…" : o.label}
            {o.note && <span className="font-normal opacity-75">{o.note}</span>}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** Opens Paddle's customer portal: cancel, change the card, invoices. */
export function ManageProButton() {
  const { busy, error, run } = useAction();
  return (
    <div>
      <button
        type="button"
        disabled={busy !== null}
        data-testid="manage-pro"
        className={buttonClasses({ variant: "secondary" })}
        onClick={() =>
          void run("portal", async () => {
            const { url } = await apiFetch("/api/billing/portal", {
              schema: Portal,
              method: "POST",
            });
            return url;
          })
        }
      >
        {busy ? "Opening…" : "Manage or cancel"}
      </button>
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
