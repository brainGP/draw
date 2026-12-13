import type { Metadata } from "next";
import Link from "next/link";
import { ContactLine, LegalPage } from "@/components/legal/legal-page";

export const metadata: Metadata = {
  title: "Terms of service",
  description: "The rules for using DrawTogether: your account, your drawings, rooms and fair use.",
  alternates: { canonical: "/terms" },
};

export default function TermsPage() {
  return (
    <LegalPage
      eyebrow="Terms"
      title="Terms of service"
      intro={
        <p>
          These terms are the agreement between you and DrawTogether when you use it. Using
          DrawTogether means you accept them, so please read them. The short version: your drawings
          are yours, be kind in rooms, and don&apos;t misuse the service.
        </p>
      }
    >
      <h2>Your account</h2>
      <ul>
        <li>You need to be at least 13 to use DrawTogether.</li>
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
      <p>Don&apos;t use DrawTogether to:</p>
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
          We work to keep DrawTogether running and your drawings safe, but it is provided &quot;as
          is&quot;. It may sometimes be unavailable, and features may change. Keep exports of
          drawings that matter to you.
        </li>
        <li>
          There are limits that keep it fair for everyone, like the number of canvases per account
          and people per room.
        </li>
        <li>
          DrawTogether is free today. If paid plans are added, their price and terms are shown
          before you buy, and nothing is charged without your clear agreement.
        </li>
      </ul>

      <h2>Ending</h2>
      <p>
        You can stop any time and <Link href="/data-deletion">delete your account</Link> in Profile.
        We may end or suspend accounts that seriously or repeatedly break these terms.
      </p>

      <h2>Liability</h2>
      <p>
        As far as the law allows, DrawTogether isn&apos;t liable for indirect losses, or for losing
        drawings because of things outside our reasonable control. Nothing here limits rights you
        have by law that can&apos;t be limited.
      </p>

      <h2>Changes</h2>
      <p>
        If these terms change, we update the date at the top, and let you know before important
        changes apply. Continuing to use DrawTogether after that means you accept them.
      </p>
      <p>
        How we handle your data is in the <Link href="/privacy">privacy policy</Link>.
      </p>
      <ContactLine before="Questions? Write to " />
    </LegalPage>
  );
}
