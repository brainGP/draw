import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { BuyProButtons, ManageProButton } from "@/components/billing/billing-buttons";
import { PageBanner } from "@/components/page-banner";
import { PageTransition } from "@/components/page-transition";
import { cardClasses } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Heading } from "@/components/ui/typography";
import { requireUser } from "@/lib/auth/session";
import {
  getPlanOverview,
  paddleProSubscription,
  paddleManagementSubscription,
} from "@/lib/billing/overview";
import { paddleConfigOrNull } from "@/lib/billing/paddle/config";
import {
  FREE_LIMITS,
  PRO_LIMITS,
  PRO_PRICES,
  REFUND_DAYS,
  type PlanLimits,
} from "@/lib/billing/plans";
import { MAX_COLLABORATORS } from "@/lib/projects/constants";
import { BANNER_BADGES } from "@/lib/site/badges";
import { contactEmail, PADDLE_LINKS } from "@/lib/site/legal";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Plan" };

/**
 * The plan page (stage C3). It shows the person's plan, what they use of each counted
 * allowance, and how Free and Pro compare (step 1). Since step 3 it sells Pro through Paddle,
 * monthly or yearly, once Paddle is set up (lib/billing/paddle/config.ts), and lets someone
 * whose Pro comes from Paddle manage or cancel it in Paddle's customer portal.
 */
export default function PlanPage({ searchParams }: PageProps<"/settings/plan">) {
  return (
    <PageTransition>
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-3 pt-3 pb-12 sm:px-6 lg:px-3">
        <PageBanner
          color="bg-sky"
          motif="classic"
          badge={BANNER_BADGES.plan}
          title="Plan"
          subtitle="What your account allows."
        />
        <Suspense fallback={<PlanSkeleton />}>
          <Plan searchParams={searchParams} />
        </Suspense>
      </main>
    </PageTransition>
  );
}

/**
 * What each plan really allows. Only limits that are enforced are shown: Pro's sharing
 * allowance isn't on yet (lib/projects/constants.ts), so sharing shows the cap everyone has.
 */
function allowed(limits: PlanLimits, key: keyof PlanLimits): number {
  return key === "collaborators" ? MAX_COLLABORATORS : limits[key];
}

const ROWS: { key: keyof PlanLimits; label: string; unit: string }[] = [
  { key: "projects", label: "Canvases", unit: "canvases you own" },
  { key: "openRooms", label: "Open rooms", unit: "rooms you host at once" },
  { key: "collaborators", label: "Sharing", unit: "people per canvas" },
  { key: "layers", label: "Layers", unit: "layers per canvas" },
];

async function Plan({
  searchParams,
}: {
  searchParams: PageProps<"/settings/plan">["searchParams"];
}) {
  const user = await requireUser("/settings/plan");
  const [overview, paddle, management, query] = await Promise.all([
    getPlanOverview(user.id),
    paddleProSubscription(user.id),
    paddleManagementSubscription(user.id),
    searchParams,
  ]);
  const forSale = paddleConfigOrNull() !== null;
  const justPaid = query.checkout === "done";
  if (!overview) {
    return (
      <section className={cardClasses({ className: "settle-in mt-3" })}>
        <p className="text-sm text-dim">We couldn&apos;t load your plan. Try again in a moment.</p>
      </section>
    );
  }
  const { pro, proUntil, limits, usage } = overview;
  const day = (d: Date) => new Intl.DateTimeFormat("en", { dateStyle: "long" }).format(d);
  const until = proUntil ? day(proUntil) : null;
  let status: string;
  if (paddle?.status === "active") {
    status = `Your Pro plan renews on ${day(paddle.endsAt)}. You can cancel any time before then.`;
  } else if (paddle?.status === "canceled") {
    status = `Your Pro plan is canceled and ends on ${day(paddle.endsAt)}. After that your account goes back to Free, and everything you made stays.`;
  } else if (pro) {
    status = `Your Pro plan runs until ${until}. After that your account goes back to Free, and everything you made stays.`;
  } else if (forSale) {
    status = "You're on Free. Pro gives you more room, below.";
  } else {
    status = "Pro isn't available to buy yet. Everything below is what you can do today.";
  }

  return (
    <>
      {justPaid && !pro && (
        <section
          className={cardClasses({ className: "settle-in mt-3" })}
          role="status"
          data-testid="plan-just-paid"
        >
          <p className="text-sm">
            Thanks! Your payment went through. Pro turns on as soon as Paddle confirms it, usually
            within a minute. Reload this page if it still says Free.
          </p>
        </section>
      )}
      <section className={cardClasses({ className: "settle-in mt-3" })}>
        <Heading as="h2" data-testid="plan-name">
          {pro ? "Pro" : "Free"}
        </Heading>
        <p className="mt-1 text-sm text-dim" data-testid="plan-status">
          {status}
        </p>
        {management && (
          <div className="mt-4">
            <ManageProButton />
          </div>
        )}
        <dl className="mt-6 space-y-5">
          <Usage label="Canvases" used={usage.projects} limit={limits.projects} testId="projects">
            Canvases in Recently deleted don&apos;t count.{" "}
            <Link href="/canvas?view=trash" className="font-semibold underline">
              Recently deleted
            </Link>
          </Usage>
          <Usage
            label="Open rooms you host"
            used={usage.openRooms}
            limit={limits.openRooms}
            testId="rooms"
          >
            A room counts until it ends or its code expires.
          </Usage>
        </dl>
        <p className="mt-6 text-sm text-dim">
          Each canvas can be shared with up to {allowed(limits, "collaborators")} people and have up
          to {limits.layers} layers.
        </p>
      </section>

      <section className={cardClasses({ className: "settle-in mt-3" })}>
        <Heading as="h2" size="section">
          Free and Pro
        </Heading>
        <div className="mt-4 overflow-x-auto">
          <table
            className="w-full table-fixed text-left text-xs sm:table-auto sm:text-sm"
            data-testid="plan-compare"
          >
            <thead>
              <tr className="text-dim">
                <th scope="col" className="w-1/2 pb-2 font-semibold sm:w-auto">
                  <span className="sr-only">Allowance</span>
                </th>
                <th
                  scope="col"
                  className={cn(
                    "px-1 pb-2 text-center font-semibold sm:text-left",
                    !pro && "text-fg",
                  )}
                >
                  Free{!pro && " (yours)"}
                </th>
                <th
                  scope="col"
                  className={cn(
                    "px-1 pb-2 text-center font-semibold sm:text-left",
                    pro && "text-fg",
                  )}
                >
                  Pro{pro && " (yours)"}
                </th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((r) => (
                <tr key={r.key} className="border-t border-elev">
                  <th scope="row" className="py-2 pr-4 font-semibold">
                    {r.label}
                    <span className="block text-xs font-normal text-dim">{r.unit}</span>
                  </th>
                  <td className="px-1 py-2 text-center tabular-nums sm:text-left">
                    {allowed(FREE_LIMITS, r.key)}
                  </td>
                  <td className="px-1 py-2 text-center tabular-nums sm:text-left">
                    {allowed(PRO_LIMITS, r.key)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-4 text-sm text-dim">
          If a plan ends, nothing is removed. You keep everything, and only adding more waits until
          you&apos;re under the limit again.
        </p>
      </section>

      {(forSale || management) && (
        <section className={cardClasses({ className: "settle-in mt-3" })} data-testid="plan-buy">
          <Heading as="h2" size="section">
            {pro ? "Paying for Pro" : "Get Pro"}
          </Heading>
          <p className="mt-1 text-sm text-dim">
            {PRO_PRICES.month.label} a {PRO_PRICES.month.per}, or {PRO_PRICES.year.label} a{" "}
            {PRO_PRICES.year.per}, in US dollars. Paddle handles the payment and shows the final
            total, with any tax, before you pay. No free trial: Free is there to try things out.
          </p>
          {!pro && forSale && (!management || management.providerCanceledAt) && (
            <div className="mt-4">
              <BuyProButtons
                options={[
                  { interval: "month", label: `${PRO_PRICES.month.label} a month` },
                  { interval: "year", label: `${PRO_PRICES.year.label} a year` },
                ]}
              />
              <p className="mt-3 text-xs text-dim" data-testid="plan-legal">
                Pro renews automatically until you cancel. By buying it you agree to the{" "}
                <Link href="/terms" className="font-semibold underline">
                  Terms
                </Link>{" "}
                and the{" "}
                <Link href="/refund" className="font-semibold underline">
                  Refund policy
                </Link>
                ; the{" "}
                <Link href="/privacy" className="font-semibold underline">
                  Privacy policy
                </Link>{" "}
                says what Paddle and we keep.
              </p>
            </div>
          )}
          <Refunds />
        </section>
      )}
    </>
  );
}

/** The refund policy, in plain words (stage C3, step 3). */
function Refunds() {
  const email = contactEmail();
  return (
    <div className="mt-6 text-sm text-dim" data-testid="plan-refunds">
      <p className="font-semibold text-fg">Refunds</p>
      <p className="mt-1">
        If you change your mind, ask within {REFUND_DAYS} days of a payment and you get all of it
        back. After {REFUND_DAYS} days payments aren&apos;t refunded, unless the law where you live
        gives you longer. You can cancel any time, and Pro stays until the end of the time you paid
        for.
      </p>
      <p className="mt-1">
        To ask for a refund, contact Paddle&apos;s order support at{" "}
        <a href={PADDLE_LINKS.support} className="underline" rel="noopener noreferrer">
          paddle.net
        </a>
        {email ? (
          <>
            {" "}
            or write to us at <a href={`mailto:${email}`}>{email}</a>.
          </>
        ) : (
          "."
        )}{" "}
        <Link href="/refund" className="font-semibold underline">
          Refund policy
        </Link>
      </p>
    </div>
  );
}

/** One counted allowance: the numbers and a bar, like the sidebar's canvas meter. */
function Usage({
  label,
  used,
  limit,
  testId,
  children,
}: {
  label: string;
  used: number;
  limit: number;
  testId: string;
  children?: ReactNode;
}) {
  const full = used >= limit;
  const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between text-sm font-semibold">
        <dt>{label}</dt>
        <dd
          className={cn("tabular-nums", full ? "text-danger" : "text-fg")}
          data-testid={`plan-usage-${testId}`}
        >
          {used} / {limit}
        </dd>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(used, limit)}
        className="h-3 overflow-hidden rounded-full bg-daylight"
      >
        <div
          className={cn("h-full rounded-full", full ? "bg-tangerine" : "bg-grass")}
          style={{ width: `${pct}%` }}
        />
      </div>
      {children && <p className="mt-2 text-xs text-dim">{children}</p>}
    </div>
  );
}

/** The plan card's shape while it loads. */
function PlanSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading your plan"
      className={cardClasses({ className: "mt-3" })}
    >
      <Skeleton className="h-7 w-24 rounded-xl" />
      <Skeleton className="mt-2 h-4 w-72 max-w-full rounded-full" />
      <Skeleton className="mt-6 h-3 w-full rounded-full" />
      <Skeleton className="mt-6 h-3 w-full rounded-full" />
    </div>
  );
}
