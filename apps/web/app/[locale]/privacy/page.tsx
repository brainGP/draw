import type { Metadata } from "next";
import { publicPageMetadata } from "@/lib/site/page-metadata";
import Link from "@/components/i18n/link";
import { ContactLine, LegalPage } from "@/components/legal/legal-page";
import { LEGAL_ENTITY, PADDLE_LINKS } from "@/lib/site/legal";

export const metadata: Metadata = publicPageMetadata({
  title: "Privacy policy",
  description: "What CanvasTogether keeps about you, why, who sees it, and how to delete it.",
  path: "/privacy",
  // English only (a translation needs legal review): every language points to /en.
  englishOnly: true,
});

export default function PrivacyPage() {
  return (
    <LegalPage
      eyebrow="Privacy"
      title="Privacy policy"
      intro={
        <p>
          CanvasTogether is a place to draw, alone or with friends. We keep only what that needs:
          your account, your drawings and the rooms you draw in, and, if you buy Pro, a record of
          your subscription. No ads, no tracking, and we never sell your data.
        </p>
      }
    >
      <h2>Who we are</h2>
      <p>
        CanvasTogether is run by {LEGAL_ENTITY.name}, {LEGAL_ENTITY.address}. We decide how your
        data is used here, and we answer for it.
      </p>
      <ContactLine before="For anything about your data, write to " />

      <h2>What we keep</h2>
      <h3>From the account you sign in with</h3>
      <p>
        When you continue with Google, Facebook or Apple, that service tells us your name, email
        address, profile picture (Google and Facebook only) and an account id. We use them to know
        it&apos;s you next time. We never see your password, and we don&apos;t ask for your friends
        list, posts or contacts. Apple may give us a private relay address instead of your email;
        that works the same.
      </p>
      <h3>What you make here</h3>
      <ul>
        <li>Your username, which you pick and can change.</li>
        <li>
          Your canvases: their names, sizes, layers and every stroke, a small preview image of each,
          and canvases you moved to &quot;Recently deleted&quot;.
        </li>
        <li>
          Rooms you create or join: the room name, its code, who is in it, and the canvases drawn in
          it.
        </li>
        <li>
          Light activity that runs the app: when you last opened a canvas, who edited it last.
        </li>
        <li>
          Whether you want reminder emails about rooms you host going quiet. They&apos;re on until
          you turn them off in Profile.
        </li>
      </ul>
      <h3>If you buy Pro</h3>
      <p>
        Paddle, our reseller and Merchant of Record, runs the checkout and takes the payment. It
        collects what a payment needs, such as your name, email address, country, billing address
        and payment details, under its own{" "}
        <a href={PADDLE_LINKS.privacy} rel="noopener noreferrer">
          privacy notice
        </a>
        . We never see your card or bank details. We tell Paddle which CanvasTogether account the
        purchase is for, and Paddle tells us about the subscription: its plan, its Paddle reference,
        when each period starts and ends, whether it&apos;s active, canceled or past due, and
        refunds and chargebacks. We keep that as a record of your subscription.
      </p>
      <h3>When you use the site</h3>
      <p>
        Your IP address is used for a short time to slow down abuse, such as many sign-in attempts
        in a row, and appears in our hosting providers&apos; logs, which they keep for a limited
        time.
      </p>
      <h3>Cookies and your device</h3>
      <p>
        One sign-in cookie keeps you signed in (plus short-lived ones while signing in). There are
        no advertising or analytics cookies. On the checkout page, Paddle&apos;s checkout may set
        its own cookies for the payment and to prevent fraud. Your browser also keeps a copy of your
        canvases so they open fast and work offline, and a few display preferences (like sort
        order). Signing out can remove them.
      </p>

      <h2>How we use it</h2>
      <ul>
        <li>To show you your canvases and save your drawings online.</li>
        <li>To show the people you draw with your username, picture and what you draw, live.</li>
        <li>To sell you Pro and give you what it includes, and to handle renewals and refunds.</li>
        <li>
          To email you about your rooms, if you leave reminder emails on. Paddle emails receipts and
          payment notices for Pro.
        </li>
        <li>To keep the service safe: limits against abuse, and fixing problems.</li>
        <li>To keep the records that tax and accounting rules require.</li>
      </ul>
      <p>
        Where data protection law asks for a legal basis, ours are: running the service and Pro that
        you asked for (contract), keeping the service safe and working (legitimate interests), and
        keeping records the law requires (legal obligation).
      </p>
      <p>We don&apos;t use your drawings or data for advertising or to train AI models.</p>

      <h2>Who can see what</h2>
      <ul>
        <li>Your canvases are private unless you draw them in a room or share them.</li>
        <li>
          People in a room with you see your username, profile picture and the canvases drawn in
          that room.
        </li>
        <li>
          Services that run CanvasTogether for us process data on our behalf: Vercel (hosting),
          MongoDB Atlas (database), Upstash (passing live strokes and who is in a room between our
          servers) and Fly.io (the live drawing connection in rooms). Our servers are mainly in
          South Korea and Japan, so your data may be processed outside the country you live in.
        </li>
        <li>
          Paddle receives what a purchase needs, as Merchant of Record and under its own privacy
          notice. The sign-in services (Google, Facebook, Apple) handle your sign-in under their own
          privacy policies.
        </li>
        <li>We share data with authorities only when the law requires it.</li>
      </ul>

      <h2>How long we keep it</h2>
      <ul>
        <li>Your account and canvases: until you delete them.</li>
        <li>
          &quot;Recently deleted&quot; canvases stay restorable for at least 30 days unless you
          delete them for good sooner. After that retention period they can be removed by automatic
          maintenance.
        </li>
        <li>
          Sign-ins end after 30 days without use and after 90 days at the latest. Waiting rooms
          expire after 24 hours of inactivity; started rooms after 30 days of inactivity. Ended room
          records are retained for 7 days. Live drawing previews last a few minutes.
        </li>
        <li>
          Account deletion can pause while a payment settles or Paddle cancellation is confirmed.
          Once it proceeds, your account and artwork are deleted (see{" "}
          <Link href="/data-deletion">how to delete your data</Link>), except the record of a Pro
          subscription, which we keep as long as we need it for refunds, disputes, tax and
          accounting. Paddle keeps its own records of your payments. Copies in database backups, if
          any, are gone when those backups expire.
        </li>
      </ul>

      <h2>Your choices and rights</h2>
      <ul>
        <li>See and change your username in Profile.</li>
        <li>Delete canvases any time, or your whole account in Profile.</li>
        <li>
          Depending on where you live, you may also have the right to see a copy of your data, to
          correct it, to have it deleted, to take it elsewhere, to object to how we use it, and to
          complain to a data protection authority. Write to us and we&apos;ll answer.
        </li>
      </ul>

      <h2>Security</h2>
      <p>
        Everything travels over HTTPS. Sign-in cookies can&apos;t be read by scripts, every request
        is checked against who may see or change each canvas, and the database is encrypted at rest.
      </p>

      <h2>Children</h2>
      <p>
        CanvasTogether isn&apos;t meant for children under 13, and they shouldn&apos;t create an
        account. If you think a child has, contact us and we&apos;ll delete it.
      </p>

      <h2>Changes</h2>
      <p>
        If this policy changes, we update the date at the top. For important changes we&apos;ll let
        you know before they apply.
      </p>
    </LegalPage>
  );
}
