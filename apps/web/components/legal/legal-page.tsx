import Link from "@/components/i18n/link";
import { pageBar, pageWidth, readingWidth } from "@/components/ui/page-width";
import type { ReactNode } from "react";
import { BackHome } from "@/components/back-home";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { Brand } from "@/components/brand";
import { PageTransition } from "@/components/page-transition";
import { cardClasses } from "@/components/ui/card";
import { Eyebrow, headingClasses, textClasses } from "@/components/ui/typography";
import { contactEmail, LEGAL_LINKS, LEGAL_UPDATED } from "@/lib/site/legal";
import { cn } from "@/lib/utils";
import { getLocale, getMessages } from "@/lib/i18n/server";

/**
 * The privacy policy, terms, refund policy and data-deletion pages: one readable column on
 * a card, the brand on top and links between them at the bottom. Text styles come from the shared
 * typography; `prose` rules below only space out headings, paragraphs and lists.
 *
 * The policies themselves are English only (a translation would need the owner's legal
 * review first): on other languages' pages the frame is translated, a notice says the text is
 * in English, and the article is marked lang="en" for screen readers and search engines.
 */
export async function LegalPage({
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
  const [locale, t] = await Promise.all([getLocale(), getMessages()]);
  return (
    <PageTransition>
      <div className="flex min-h-dvh flex-col bg-daylight">
        <header className={cn(pageBar, "flex h-20 items-center justify-between gap-3")}>
          <Brand />
          <BackHome />
        </header>
        <main className={cn(pageWidth, "flex-1 pb-12")}>
          {locale !== "en" && (
            <p
              role="note"
              className="mb-3 rounded-panel bg-sunshine/40 px-5 py-3 text-[15px] font-medium"
              data-testid="legal-english-only"
            >
              {t.legal.englishOnly}
            </p>
          )}
          <article
            lang="en"
            className={cardClasses({ className: "settle-in p-6 sm:p-10 lg:p-14" })}
          >
            <div className={readingWidth}>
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
            </div>
          </article>
        </main>
        <LegalFooter />
      </div>
    </PageTransition>
  );
}

export async function LegalFooter({
  className,
  home = true,
}: {
  className?: string;
  home?: boolean;
}) {
  const t = await getMessages();
  return (
    <footer
      className={cn(
        pageBar,
        "flex flex-wrap items-center justify-between gap-4 py-8 text-sm text-dim",
        className,
      )}
    >
      <nav aria-label={t.common.legalNav} className="flex flex-wrap gap-x-5 gap-y-2">
        {home && (
          <Link href="/" className="font-semibold hover:text-fg">
            {t.common.home}
          </Link>
        )}
        {LEGAL_LINKS.map((l) => (
          <Link key={l.href} href={l.href} className="font-semibold hover:text-fg">
            {t.legalLinks[l.key]}
          </Link>
        ))}
      </nav>
      <LanguageSwitcher />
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
