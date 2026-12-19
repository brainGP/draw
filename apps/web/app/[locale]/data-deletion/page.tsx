import type { Metadata } from "next";
import { publicPageMetadata } from "@/lib/site/page-metadata";
import Link from "@/components/i18n/link";
import { ContactLine, LegalPage } from "@/components/legal/legal-page";
import { PADDLE_LINKS } from "@/lib/site/legal";

export const metadata: Metadata = publicPageMetadata({
  title: "Delete your data",
  description:
    "How to delete your CanvasTogether account and data, including data from signing in with Facebook, Google or Apple.",
  path: "/data-deletion",
  // English only (a translation needs legal review): every language points to /en.
  englishOnly: true,
});

/** Also the "data deletion instructions URL" given to Facebook and Apple. */
export default function DataDeletionPage() {
  return (
    <LegalPage
      eyebrow="Your data"
      title="Delete your data"
      intro={
        <p>
          You can delete your CanvasTogether account and everything in it yourself, any time. It
          takes a few seconds when billing is settled; an unfinished payment or provider outage can
          pause deletion.
        </p>
      }
    >
      <h2>Pro and payments</h2>
      <p>
        Deleting your account first cancels Pro immediately and confirms with Paddle that it
        won&apos;t renew. If a payment is still processing or cancellation cannot be confirmed,
        deletion pauses before artwork cleanup: keep your account and retry later. You can also
        manage Pro without deleting your account in <Link href="/settings/plan">Plan</Link>. For an
        account deleted before this safeguard was added, contact{" "}
        <a href={PADDLE_LINKS.support} rel="noopener noreferrer">
          paddle.net
        </a>{" "}
        with the email address on your Paddle receipt to check any remaining subscription.
      </p>

      <h2>Delete your account</h2>
      <ol>
        <li>
          <Link href="/login?callbackUrl=%2Fsettings">Sign in</Link> the way you usually do (Google,
          Facebook or Apple).
        </li>
        <li>
          Open <strong>Profile</strong> (in the menu, or go to{" "}
          <Link href="/settings">/settings</Link>).
        </li>
        <li>
          At the bottom, choose <strong>Delete account</strong>, type the word it asks for, and
          confirm.
        </li>
      </ol>

      <h2>What gets deleted</h2>
      <ul>
        <li>Your account: name, email, picture, username and your sign-in links.</li>
        <li>
          All your canvases, including &quot;Recently deleted&quot; ones and canvases from rooms,
          with their drawings and preview images.
        </li>
        <li>Your place in every room; rooms you host end.</li>
        <li>Your sessions: you&apos;re signed out everywhere.</li>
      </ul>
      <p>
        Strokes you drew on other people&apos;s canvases in a room stay part of their drawing,
        without your name. If you bought Pro, we keep the record of that subscription for refunds,
        disputes, tax and accounting. Copies in database backups, if any, are gone when those
        backups expire. Deleting can&apos;t be undone.
      </p>

      <h2>Signed in with Facebook?</h2>
      <p>
        Deleting your account here removes everything CanvasTogether got from Facebook. To also stop
        Facebook from sharing with us, open Facebook →{" "}
        <strong>Settings &amp; privacy → Settings → Apps and websites</strong>, find CanvasTogether,
        and remove it.
      </p>

      <h2>Signed in with Apple or Google?</h2>
      <p>
        After deleting your account, you can also remove CanvasTogether from your Apple ID (Settings
        → your name → Sign in with Apple) or your Google account (Security → Your connections to
        third-party apps &amp; services).
      </p>

      <h2>Can&apos;t sign in anymore?</h2>
      <p>
        If you lost access to the account you signed in with, sign in with the same email through
        another provider if you connected one.
      </p>
      <ContactLine before="Or write to " />
      <p>
        More about what we keep is in the <Link href="/privacy">privacy policy</Link>.
      </p>
    </LegalPage>
  );
}
