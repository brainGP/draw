"use client";

import Link from "@/components/i18n/link";
import Script from "next/script";
import { useEffect, useRef, useState } from "react";
import { buttonClasses } from "@/components/ui/button";

/** The part of Paddle.js (https://cdn.paddle.com/paddle/v2/paddle.js) this page uses. */
type PaddleJs = {
  Environment: { set(environment: "sandbox" | "production"): void };
  Initialize(options: {
    token: string;
    checkout?: { settings?: Record<string, unknown> };
    eventCallback?: (event: { name?: string }) => void;
  }): void;
  Checkout: { open(options: { transactionId: string }): void };
};
declare global {
  interface Window {
    Paddle?: PaddleJs;
  }
}

const TRANSACTION_ID = /^txn_[a-z\d]{26}$/;

type State = "loading" | "open" | "closed" | "failed" | "nothing";

/**
 * Paddle's checkout (stage C3, step 3), on /pay: Paddle's default payment link. Paddle.js,
 * once initialized, opens the checkout for the transaction in `?_ptxn=` by itself (the plan
 * page sends people here after creating one; Paddle's own emails link here too). Paddle takes
 * the card in its own frame; this page never sees payment details. On success Paddle goes to
 * the plan page, where Pro shows once Paddle's webhook has arrived.
 */
export function PaddleCheckout({
  environment,
  token,
}: {
  environment: "sandbox" | "production";
  token: string;
}) {
  const [state, setState] = useState<State>("loading");
  const transactionId = useRef<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("_ptxn");
    transactionId.current = id && TRANSACTION_ID.test(id) ? id : null;
    if (!transactionId.current) setState("nothing");
  }, []);

  function start() {
    const paddle = window.Paddle;
    // Paddle.Initialize may run only once per page.
    if (!paddle || started.current) return;
    started.current = true;
    let completed = false;
    if (environment === "sandbox") paddle.Environment.set("sandbox");
    paddle.Initialize({
      token,
      checkout: {
        settings: {
          displayMode: "overlay",
          successUrl: `${window.location.origin}/settings/plan?checkout=done`,
        },
      },
      eventCallback(event) {
        if (event.name === "checkout.loaded") setState("open");
        else if (event.name === "checkout.completed") completed = true;
        else if (event.name === "checkout.closed" && !completed) setState("closed");
      },
    });
  }

  function reopen() {
    if (!window.Paddle || !transactionId.current) return;
    setState("loading");
    window.Paddle.Checkout.open({ transactionId: transactionId.current });
  }

  return (
    <>
      <Script
        src="https://cdn.paddle.com/paddle/v2/paddle.js"
        strategy="afterInteractive"
        onReady={start}
        onError={() => setState("failed")}
      />
      <div aria-live="polite" className="text-sm" data-testid="pay-state" data-state={state}>
        {state === "loading" && <p className="text-dim">Opening the secure checkout…</p>}
        {state === "open" && (
          <p className="text-dim">
            Finish paying in the checkout window. Paddle handles the payment.
          </p>
        )}
        {state === "closed" && (
          <div className="space-y-4">
            <p>The checkout was closed, and nothing was charged.</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" className={buttonClasses()} onClick={reopen}>
                Open the checkout again
              </button>
              <Link href="/settings/plan" className={buttonClasses({ variant: "secondary" })}>
                Back to your plan
              </Link>
            </div>
          </div>
        )}
        {state === "failed" && (
          <div className="space-y-4">
            <p>
              The checkout couldn&apos;t load. Check your connection, or turn off a content blocker
              for this page, then reload.
            </p>
            <Link href="/settings/plan" className={buttonClasses({ variant: "secondary" })}>
              Back to your plan
            </Link>
          </div>
        )}
        {state === "nothing" && (
          <div className="space-y-4">
            <p>There&apos;s nothing to pay here.</p>
            <Link href="/settings/plan" className={buttonClasses({ variant: "secondary" })}>
              See your plan
            </Link>
          </div>
        )}
      </div>
    </>
  );
}
