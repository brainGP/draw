import Link from "next/link";
import type { ReactNode } from "react";
import { BackHome } from "@/components/back-home";
import { Brand } from "@/components/brand";
import { PageTransition } from "@/components/page-transition";
import { cardClasses } from "@/components/ui/card";
import { Eyebrow, headingClasses, textClasses } from "@/components/ui/typography";
import { contactEmail, LEGAL_LINKS, LEGAL_UPDATED } from "@/lib/site/legal";
import { cn } from "@/lib/utils";

/**
 * The privacy policy, terms, refund policy and data-deletion pages: one readable column on
 * a card, the brand on top and links between them at the bottom. Text styles come from the shared
 * typography; `prose` rules below only space out headings, paragraphs and lists.
 */
export function LegalPage({
  eyebrow,
  title,
  intro,
  children,
}: {
  eyebrow: string;
  title: string;
  intro: ReactNode;
  children: ReactNode;
}) {
  return (
    <PageTransition>
      <div className="flex min-h-dvh flex-col bg-daylight">
        <header className="mx-auto flex h-20 w-full max-w-3xl items-center justify-between gap-3 px-5">
          <Brand />
          <BackHome />
        </header>
        <main className="mx-auto w-full max-w-3xl flex-1 px-3 pb-12 sm:px-5">
          <article className={cardClasses({ className: "settle-in p-6 sm:p-10" })}>
            <Eyebrow>{eyebrow}</Eyebrow>
            <h1 className={headingClasses("page", "mt-2")}>{title}</h1>
            <p className={textClasses({ size: "sm", className: "mt-2" })}>
              Last updated {LEGAL_UPDATED}
            </p>
            <div className={textClasses({ size: "lg", tone: "fg", className: "mt-6" })}>
              {intro}
            </div>
            <div
              className={cn(
                "mt-8 space-y-4 text-[15px] leading-relaxed text-fg",
                "[&_h2]:mt-10 [&_h2]:font-display [&_h2]:text-xl [&_h2]:font-extrabold [&_h2]:tracking-tight",
                "[&_h3]:mt-6 [&_h3]:font-bold",
                "[&_ol]:list-decimal [&_ol]:space-y-2 [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5",
                "[&_a]:font-semibold [&_a]:underline [&_a]:underline-offset-2",
              )}
            >
              {children}
            </div>
          </article>
        </main>
        <LegalFooter />
      </div>
    </PageTransition>
  );
}

export function LegalFooter({ className, home = true }: { className?: string; home?: boolean }) {
  return (
    <footer className={cn("mx-auto w-full max-w-3xl px-5 py-8 text-sm text-dim", className)}>
      <nav aria-label="Legal" className="flex flex-wrap gap-x-5 gap-y-2">
        {home && (
          <Link href="/" className="font-semibold hover:text-fg">
            Home
          </Link>
        )}
        {LEGAL_LINKS.map((l) => (
          <Link key={l.href} href={l.href} className="font-semibold hover:text-fg">
            {l.label}
          </Link>
        ))}
      </nav>
    </footer>
  );
}

/** "write to us at …" when CONTACT_EMAIL is set, otherwise nothing. */
export function ContactLine({ before = "You can also write to us at " }: { before?: string }) {
  const email = contactEmail();
  if (!email) return null;
  return (
    <p>
      {before}
      <a href={`mailto:${email}`}>{email}</a>.
    </p>
  );
}
