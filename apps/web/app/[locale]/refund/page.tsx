import type { Metadata } from "next";
import { publicPageMetadata } from "@/lib/site/page-metadata";
import Link from "@/components/i18n/link";
import { ContactLine, LegalPage } from "@/components/legal/legal-page";
import { PRO_PRICES, REFUND_DAYS } from "@/lib/billing/plans";
import { LEGAL_ENTITY, PADDLE_LINKS } from "@/lib/site/legal";

export const metadata: Metadata = publicPageMetadata({
  title: "Refund policy",
  description: `How refunds for CanvasTogether Pro work: a full refund if you ask within ${REFUND_DAYS} days of a payment.`,
  path: "/refund",
  // English only (a translation needs legal review): every language points to /en.
  englishOnly: true,
});

/**
 * The refund policy for Pro (stage C3, step 3). Paddle's domain review wants it reachable
 * from the site's navigation. The number of days comes from REFUND_DAYS, the same value
 * the plan page shows.
 */
export default function RefundPage() {
  return (
    <LegalPage
      eyebrow="Refunds"
      title="Refund policy"
      intro={
        <p>
          If Pro isn&apos;t right for you, ask within {REFUND_DAYS} days of a payment and you get
          all of that payment back. No questions, no forms to argue with.
        </p>
      }
    >
      <h2>Who you buy from</h2>
      <p>
        CanvasTogether is run by {LEGAL_ENTITY.name}. Our order process is conducted by our online
        reseller Paddle.com. Paddle.com is the Merchant of Record for all our orders, so the
        payment, your receipt and any refund come from Paddle. Paddle&apos;s{" "}
        <a href={PADDLE_LINKS.buyerTerms} rel="noopener noreferrer">
          buyer terms
        </a>{" "}
        apply to the purchase as well.
      </p>

      <h2>What you can get back</h2>
      <ul>
        <li>
          Pro costs {PRO_PRICES.month.label} a {PRO_PRICES.month.per} or {PRO_PRICES.year.label} a{" "}
          {PRO_PRICES.year.per}, in US dollars, plus any tax Paddle shows at checkout.
        </li>
        <li>
          Ask within {REFUND_DAYS} days of any payment, the first one or a renewal, and that whole
          payment is refunded, tax included.
        </li>
        <li>
          After {REFUND_DAYS} days, that payment isn&apos;t refunded. You can still cancel any time,
          and Pro stays until the end of the time you paid for.
        </li>
        <li>
          The law where you live may give you more. For example, buyers in the EU, the EEA, the UK
          and Switzerland can withdraw from a first subscription purchase within 14 days. Those
          rights always apply, whatever this page says.
        </li>
      </ul>

      <h2>How to ask</h2>
      <ol>
        <li>
          Find the receipt Paddle emailed you when you paid. It has the order number and the email
          address you used at checkout.
        </li>
        <li>
          Ask for a refund at{" "}
          <a href={PADDLE_LINKS.support} rel="noopener noreferrer">
            paddle.net
          </a>
          , Paddle&apos;s order support.
        </li>
      </ol>
      <ContactLine before="You can also write to us, and we'll arrange it with Paddle: " />
      <p>
        Paddle sends the money back the way you paid. How long it takes to show up depends on your
        bank or card.
      </p>

      <h2>What happens after a refund</h2>
      <ul>
        <li>
          Pro ends when the approved full refund is processed. We also request immediate
          cancellation with Paddle to stop renewal. If Paddle is temporarily unavailable, we retry
          cancellation; you can still open Manage or cancel in Plan. Contact us or Paddle if you see
          another charge.
        </li>
        <li>
          Nothing you made is removed. Your account goes back to Free; you keep every canvas, and
          only adding more waits until you&apos;re under Free&apos;s limits again.
        </li>
        <li>A chargeback through your bank also ends Pro.</li>
      </ul>

      <h2>Canceling without a refund</h2>
      <p>
        You can cancel any time in <Link href="/settings/plan">Plan</Link> (Manage or cancel).
        Canceling stops the next renewal; Pro stays until the end of the time you paid for. If you
        also want your latest payment back and it&apos;s within {REFUND_DAYS} days, ask for a refund
        as above.
      </p>
      <p>
        The rest of the rules for Pro are in the <Link href="/terms">terms of service</Link>.
      </p>
    </LegalPage>
  );
}
