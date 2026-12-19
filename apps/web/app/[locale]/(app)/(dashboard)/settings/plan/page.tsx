import type { Metadata } from "next";
import Link from "@/components/i18n/link";
import {
  Check,
  Clapperboard,
  Image as ImageIcon,
  Sparkles,
  Layers,
  ArrowUpRight,
} from "lucide-react";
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
import { getMessages } from "@/lib/i18n/server";
import { contactEmail, PADDLE_LINKS } from "@/lib/site/legal";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Plan" };

/**
 * The plan page (stage C3). It shows the person's plan, what they use of each counted
 * allowance, and how Free and Pro compare (step 1). Since step 3 it sells Pro through Paddle,
 * monthly or yearly, once Paddle is set up (lib/billing/paddle/config.ts), and lets someone
 * whose Pro comes from Paddle manage or cancel it in Paddle's customer portal.
 */
export default async function PlanPage({ searchParams }: PageProps<"/[locale]/settings/plan">) {
  const { badges } = await getMessages();
  return (
    <PageTransition>
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-3 pt-3 pb-12 sm:px-6 lg:px-3">
        <PageBanner
          color="bg-sky"
          motif="classic"
          badge={badges.plan}
          title="Plan"
          subtitle="A little space to start. More room to make something great."
        />
        <Suspense fallback={<PlanSkeleton />}>
          <Plan searchParams={searchParams} />
        </Suspense>
      </main>
    </PageTransition>
  );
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
  searchParams: PageProps<"/[locale]/settings/plan">["searchParams"];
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
        <div className="mb-3 flex items-center gap-2 text-xs font-bold tracking-widest text-dim uppercase">
          <span className="size-2 rounded-full bg-grass" /> Your creative space
        </div>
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
        <dl className="mt-6 grid gap-6 md:grid-cols-2">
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
          Each canvas can be shared with up to {limits.collaborators} people and have up to{" "}
          {limits.layers} layers.
        </p>
      </section>

      <div className="mt-3 grid gap-3 lg:grid-cols-2" data-testid="plan-cards">
        <section className={cardClasses({ className: "flex flex-col" })}>
          <div className="flex items-center justify-between">
            <span className="rounded-full bg-sky px-3 py-1 text-xs font-bold">
              For everyday ideas
            </span>
            {!pro && <span className="text-xs font-semibold">Your plan</span>}
          </div>
          <h2 className="mt-6 text-3xl font-bold tracking-tight">Free</h2>
          <p className="mt-2 text-5xl font-bold tracking-tight">
            $0<span className="text-sm font-medium tracking-normal text-dim"> / forever</span>
          </p>
          <p className="mt-3 text-sm text-dim">Sketch an idea, find your people, make a start.</p>
          <PlanPerks limits={FREE_LIMITS} />
          <p className="mt-6 rounded-panel bg-daylight p-4 text-sm">
            Standard image exports. Watch your timelapses in the app.
          </p>
        </section>
        <section
          className={cardClasses({
            className: "relative flex flex-col overflow-hidden bg-sunshine",
          })}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 rounded-full bg-midnight px-3 py-1 text-xs font-bold text-paper">
              <Sparkles size={14} /> More room to create
            </span>
            {pro && <span className="text-xs font-semibold">Your plan</span>}
          </div>
          <h2 className="mt-6 text-3xl font-bold tracking-tight">Pro</h2>
          <p className="mt-2 text-5xl font-bold tracking-tight">
            {PRO_PRICES.month.label}
            <span className="text-sm font-medium tracking-normal"> / month</span>
          </p>
          <p className="mt-3 text-sm">
            Or {PRO_PRICES.year.label} a year. Final total and any tax shown at checkout.
          </p>
          <PlanPerks limits={PRO_LIMITS} />
          <p className="mt-6 rounded-panel bg-paper/60 p-4 text-sm font-medium">
            Up to 4K images, transparent PNG/WebP and timelapse video downloads.
          </p>
          <a
            href="#plan-checkout"
            className="mt-5 flex min-h-11 items-center justify-center gap-2 rounded-full bg-midnight px-5 py-3 text-sm font-bold text-paper"
          >
            {pro ? "Manage your plan" : forSale ? "Choose Pro" : "Availability & details"}
            <ArrowUpRight size={16} />
          </a>
        </section>
      </div>
      <section className={cardClasses({ className: "settle-in mt-3" })}>
        <div className="flex items-center gap-3">
          <Layers size={24} />
          <Heading as="h2" size="section">
            Free and Pro
          </Heading>
        </div>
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
                    {FREE_LIMITS[r.key]}
                  </td>
                  <td className="px-1 py-2 text-center tabular-nums sm:text-left">
                    {PRO_LIMITS[r.key]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-5 grid gap-3 md:grid-cols-3">
          <Feature
            icon={<ImageIcon size={22} />}
            title="Export your artwork"
            text="Free: PNG, JPEG and WebP up to 2048 px. Pro: up to 4096 px at native resolution, plus transparent PNG/WebP."
          />
          <Feature
            icon={<Clapperboard size={22} />}
            title="Play it back"
            text="Watch room timelapses for free. Pro can save and share the MP4 video (WebM fallback where needed)."
          />
          <Feature
            icon={<Sparkles size={22} />}
            title="On the drawing board"
            text="Larger room capacity, GIF and SVG/PDF export are coming soon. They are not included as available features today."
            soon
          />
        </div>
        <p className="mt-4 text-sm text-dim">
          Sharing excludes the owner. Rooms hold up to 16 people; each canvas must also fit its
          owner&apos;s sharing allowance.
        </p>
        <p className="mt-4 text-sm text-dim">
          If a plan ends, nothing is removed. You keep everything, and only adding more waits until
          you&apos;re under the limit again.
        </p>
      </section>

      <div id="plan-checkout" className="scroll-mt-6" />
      {!forSale && !management && (
        <p className="mt-3 rounded-slab bg-paper p-6 text-sm text-dim">
          Pro checkout is not available yet. Free is ready whenever inspiration strikes.
        </p>
      )}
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

function PlanPerks({ limits }: { limits: PlanLimits }) {
  return (
    <ul className="mt-6 grid gap-3">
      {ROWS.map((row) => (
        <li key={row.key} className="flex items-center gap-3 text-sm">
          <Check size={17} aria-hidden className="shrink-0" />
          <strong className="tabular-nums">{limits[row.key]}</strong>{" "}
          {row.key === "collaborators"
            ? "people shared per canvas"
            : row.key === "layers"
              ? "layers per canvas"
              : row.label.toLowerCase()}
        </li>
      ))}
    </ul>
  );
}
function Feature({
  icon,
  title,
  text,
  soon = false,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  soon?: boolean;
}) {
  return (
    <div className="rounded-panel bg-daylight p-4">
      <div className="mb-3 flex items-center justify-between">
        {icon}
        {soon && (
          <span className="rounded-full bg-bubblegum px-2 py-1 text-[11px] font-bold">
            Coming soon
          </span>
        )}
      </div>
      <h3 className="text-sm font-bold">{title}</h3>
      <p className="mt-2 text-xs leading-relaxed text-dim">{text}</p>
    </div>
  );
}
