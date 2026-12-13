import type { Metadata } from "next";
import Link from "next/link";
import { ContactLine, LegalPage } from "@/components/legal/legal-page";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "What DrawTogether keeps about you, why, who sees it, and how to delete it.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  return (
    <LegalPage
      eyebrow="Privacy"
      title="Privacy policy"
      intro={
        <p>
          DrawTogether is a place to draw, alone or with friends. We keep only what that needs: your
          account, your drawings and the rooms you draw in. No ads, no tracking, and we never sell
          your data.
        </p>
      }
    >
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
      </ul>
      <h3>Cookies and your device</h3>
      <p>
        One sign-in cookie keeps you signed in (plus short-lived ones while signing in). There are
        no advertising or analytics cookies. Your browser also keeps a copy of your canvases so they
        open fast and work offline, and a few display preferences (like sort order). Signing out can
        remove them.
      </p>

      <h2>How we use it</h2>
      <ul>
        <li>To show you your canvases and save your drawings online.</li>
        <li>To show the people you draw with your username, picture and what you draw, live.</li>
        <li>To keep the service safe: limits against abuse, and fixing problems.</li>
      </ul>
      <p>We don&apos;t use your drawings or data for advertising or to train AI models.</p>

      <h2>Who can see what</h2>
      <ul>
        <li>Your canvases are private unless you draw them in a room or share them.</li>
        <li>
          People in a room with you see your username, profile picture and the canvases drawn in
          that room.
        </li>
        <li>
          Services that run DrawTogether for us process data on our behalf: Vercel (hosting) and
          MongoDB Atlas (database). The sign-in services (Google, Facebook, Apple) handle your
          sign-in under their own privacy policies.
        </li>
        <li>We share data with authorities only when the law requires it.</li>
      </ul>

      <h2>How long we keep it</h2>
      <ul>
        <li>Your account and canvases: until you delete them.</li>
        <li>
          &quot;Recently deleted&quot; canvases stay restorable until you delete them for good.
        </li>
        <li>
          Sign-ins end after 30 days without use and after 90 days at the latest. Room codes stop
          working after 7 days; live drawing data lasts a few minutes.
        </li>
        <li>
          When you delete your account, everything above that is yours is deleted right away (see{" "}
          <Link href="/data-deletion">how to delete your data</Link>). Copies in database backups,
          if any, are gone when those backups expire.
        </li>
      </ul>

      <h2>Your choices and rights</h2>
      <ul>
        <li>See and change your username in Profile.</li>
        <li>Delete canvases any time, or your whole account in Profile.</li>
        <li>
          Depending on where you live, you may also have the right to a copy of your data, to
          object, or to complain to a data protection authority.
        </li>
      </ul>
      <ContactLine before="For anything about your data, write to " />

      <h2>Security</h2>
      <p>
        Everything travels over HTTPS. Sign-in cookies can&apos;t be read by scripts, every request
        is checked against who may see or change each canvas, and the database is encrypted at rest.
      </p>

      <h2>Children</h2>
      <p>
        DrawTogether isn&apos;t meant for children under 13, and they shouldn&apos;t create an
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
