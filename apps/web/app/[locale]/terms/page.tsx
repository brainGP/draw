import type { Metadata } from "next";
import { publicPageMetadata } from "@/lib/site/page-metadata";
import Link from "@/components/i18n/link";
import { ContactLine, LegalPage } from "@/components/legal/legal-page";
import { FREE_LIMITS, PRO_LIMITS, PRO_PRICES, REFUND_DAYS } from "@/lib/billing/plans";
import { LEGAL_ENTITY, PADDLE_LINKS } from "@/lib/site/legal";

export const metadata: Metadata = publicPageMetadata({
  title: "Terms of service",
  description:
    "The rules for using CanvasTogether: your account, your drawings, rooms, fair use and paying for Pro.",
  path: "/terms",
  // English only (a translation needs legal review): every language points to /en.
  englishOnly: true,
});

export default function TermsPage() {
  return (
    <LegalPage
      eyebrow="Terms"
      title="Terms of service"
      intro={
        <p>
          These terms are the agreement between you and {LEGAL_ENTITY.name}{" "}
          (&quot;CanvasTogether&quot;, &quot;we&quot;), which runs CanvasTogether. Using
          CanvasTogether means you accept them, so please read them. The short version: your
          drawings are yours, be kind in rooms, don&apos;t misuse the service, and Pro is paid
          through Paddle.
        </p>
      }
    >
      <h2>Your account</h2>
      <ul>
        <li>You need to be at least 13 to use CanvasTogether.</li>
        <li>
          You sign in with Google, Facebook or Apple, and you&apos;re responsible for what happens
          with your account. Tell us if you think someone else is using it.
        </li>
        <li>
          Pick a username that isn&apos;t offensive, doesn&apos;t pretend to be someone else, and
          doesn&apos;t infringe anyone&apos;s rights. We may change or remove usernames that do.
        </li>
      </ul>

      <h2>Your drawings</h2>
      <ul>
        <li>What you draw is yours. We don&apos;t claim ownership of it.</li>
        <li>
          So we can run the service, you allow us to store your drawings, make preview images of
          them, and show them to you and to the people you draw with or share them with. This
          permission ends when you delete them, except for copies other people already have (for
          example a canvas from a room you drew in together).
        </li>
        <li>
          In a room, strokes you add to someone else&apos;s canvas become part of their drawing.
        </li>
        <li>Only upload or draw what you have the right to use.</li>
      </ul>

      <h2>Fair use</h2>
      <p>Don&apos;t use CanvasTogether to:</p>
      <ul>
        <li>
          harass, threaten or bully anyone, or draw hateful, sexual or violent content in rooms;
        </li>
        <li>share illegal content or content that infringes someone&apos;s rights;</li>
        <li>
          break or overload the service: scraping, automated sign-ups, guessing room codes, or
          getting around limits and access checks;
        </li>
        <li>pretend to be someone else.</li>
      </ul>
      <p>
        We may remove content or suspend accounts that break these rules. When we can, we&apos;ll
        tell you why.
      </p>

      <h2>The service</h2>
      <ul>
        <li>
          We work to keep CanvasTogether running and your drawings safe, but it is provided &quot;as
          is&quot;. It may sometimes be unavailable, and features may change. Keep exports of
          drawings that matter to you.
        </li>
        <li>
          There are limits that keep it fair for everyone, like the number of canvases per account
          and people per room.
        </li>
      </ul>

      <h2>Free and Pro</h2>
      <ul>
        <li>
          CanvasTogether is free to use. Free lets you keep {FREE_LIMITS.projects} canvases and host{" "}
          {FREE_LIMITS.openRooms} rooms at once.
        </li>
        <li>
          Pro raises that to {PRO_LIMITS.projects} canvases and {PRO_LIMITS.openRooms} rooms. It
          costs {PRO_PRICES.month.label} a {PRO_PRICES.month.per} or {PRO_PRICES.year.label} a{" "}
          {PRO_PRICES.year.per} in US dollars, plus any tax, and the checkout shows the full total
          before you pay. There is no free trial.
        </li>
        <li>
          Our order process is conducted by our online reseller Paddle.com. Paddle.com is the
          Merchant of Record for all our orders. Paddle provides all customer service inquiries and
          handles returns. Paddle&apos;s{" "}
          <a href={PADDLE_LINKS.buyerTerms} rel="noopener noreferrer">
            buyer terms
          </a>{" "}
          cover the payment itself; these terms cover what Pro gives you.
        </li>
        <li>
          If you&apos;re under 18, you need a parent or guardian&apos;s permission to buy Pro.
        </li>
      </ul>

      <h3>Renewal and canceling</h3>
      <ul>
        <li>
          Pro renews automatically every month or every year, depending on what you chose, and
          Paddle charges the payment method you have on file with it each time until you cancel.
        </li>
        <li>
          You can cancel any time in <Link href="/settings/plan">Plan</Link> (Manage or cancel). Pro
          then stays until the end of the time you paid for and doesn&apos;t renew.
        </li>
        <li>
          If a renewal payment fails, Paddle may retry it. Pro can stay for up to 30 days after the
          payment was due, limited by the billing period, and can end sooner if Paddle cancels the
          subscription.
        </li>
        <li>
          If the price of Pro changes, we tell you before your next renewal at the new price, so you
          can cancel first if you want to.
        </li>
        <li>
          When Pro ends without deleting your account, nothing you made is removed. Your account
          goes back to Free, and only adding more waits until you&apos;re under Free&apos;s limits
          again.
        </li>
      </ul>

      <h3>Refunds</h3>
      <p>
        Ask within {REFUND_DAYS} days of a payment and you get all of it back. A refund or a
        chargeback ends Pro. The details, and how to ask, are in the{" "}
        <Link href="/refund">refund policy</Link>. Rights you have under the law where you live,
        such as a 14-day right to withdraw in the EU or the UK, always apply.
      </p>

      <h2>Ending</h2>
      <p>
        You can stop any time and <Link href="/data-deletion">delete your account</Link> in Profile.
        Deleting your account cancels Pro immediately. We confirm cancellation with Paddle before
        starting artwork cleanup. If a payment is still processing or cancellation cannot be
        confirmed, deletion pauses; keep your account and retry later. Deleting an account does not
        itself request a refund: use the <Link href="/refund">refund policy</Link> if you want a
        payment returned. We may end or suspend accounts that seriously or repeatedly break these
        terms.
      </p>

      <h2>Liability</h2>
      <p>
        As far as the law allows, CanvasTogether isn&apos;t liable for indirect losses, or for
        losing drawings because of things outside our reasonable control. Nothing here limits rights
        you have by law that can&apos;t be limited.
      </p>

      <h2>The law that applies</h2>
      <p>
        These terms are governed by the laws of {LEGAL_ENTITY.governingLaw}. If you live somewhere
        whose consumer law gives you more protection, that protection still applies, and you can
        bring a claim where you live.
      </p>

      <h2>Changes</h2>
      <p>
        If these terms change, we update the date at the top, and let you know before important
        changes apply. Continuing to use CanvasTogether after that means you accept them.
      </p>
      <p>
        How we handle your data is in the <Link href="/privacy">privacy policy</Link>.
      </p>
      <h2>Who we are</h2>
      <p>
        CanvasTogether is run by {LEGAL_ENTITY.name}, {LEGAL_ENTITY.address}.
      </p>
      <ContactLine before="Questions? Write to " />
    </LegalPage>
  );
}
