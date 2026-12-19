import { FREE_LIMITS } from "@/lib/billing/plans";
import { LEGAL_LINKS } from "@/lib/site/legal";
import type { Metadata } from "next";
import { publicPageMetadata } from "@/lib/site/page-metadata";
import Link from "@/components/i18n/link";
import { Suspense } from "react";
import { Brush, Layers, PenTool, Sparkles, Users } from "lucide-react";
import { Brand } from "@/components/brand";
import { StrokeMotif } from "@/components/stroke-motif";
import { buttonClasses } from "@/components/ui/button";
import { ModeArt } from "@/components/rooms/mode-art";
import { ROOM_MODES } from "@/lib/rooms/constants";
import { getCurrentUser } from "@/lib/auth/session";
import { SITE_NAME, siteUrl } from "@/lib/site/url";
import { faq } from "@/lib/site/seo";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { isLocale, type Locale } from "@/lib/i18n/config";
import { format } from "@/lib/i18n/format";
import { MESSAGES, type Messages } from "@/lib/i18n/messages";
import { getMessages } from "@/lib/i18n/server";
import { headingClasses } from "@/components/ui/typography";
import { PageTransition } from "@/components/page-transition";

/** Only features that exist today. */
const features = [
  { key: "pressure", icon: PenTool, color: "bg-bubblegum" },
  { key: "brushes", icon: Brush, color: "bg-sunshine" },
  { key: "layers", icon: Layers, color: "bg-grass" },
  { key: "together", icon: Users, color: "bg-sky" },
] as const;

export async function generateMetadata({ params }: PageProps<"/[locale]">): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const t = MESSAGES[locale];
  return publicPageMetadata({
    title: t.meta.title,
    description: t.meta.description,
    path: "/",
    absoluteTitle: true,
    locale,
  });
}

/**
 * Structured data for search engines: the site, the app (free, in the browser) and the FAQ
 * shown on the page (the same text, as Google requires).
 */
function jsonLd(locale: Locale, t: Messages) {
  const root = siteUrl().toString();
  const site = new URL(`/${locale}`, root).toString();
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        // Lets Google show the site's name and logo next to its results (one per site).
        "@type": "Organization",
        "@id": `${root}#organization`,
        name: SITE_NAME,
        url: root,
        logo: {
          "@type": "ImageObject",
          url: new URL("/apple-icon", root).toString(),
          width: 180,
          height: 180,
        },
      },
      {
        "@type": "WebSite",
        "@id": `${site}#website`,
        name: SITE_NAME,
        alternateName: ["Canvas Together", "CanvasTogether online drawing"],
        url: site,
        inLanguage: locale,
        publisher: { "@id": `${root}#organization` },
      },
      {
        "@type": "WebApplication",
        "@id": `${site}#app`,
        name: SITE_NAME,
        url: site,
        description: t.meta.description,
        inLanguage: locale,
        publisher: { "@id": `${root}#organization` },
        image: new URL("/opengraph-image", root).toString(),
        applicationCategory: "DesignApplication",
        applicationSubCategory: "Online drawing canvas",
        operatingSystem: "Any (web browser)",
        browserRequirements: "Requires WebGL 2",
        isAccessibleForFree: true,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        featureList: t.landing.jsonLdFeatures,
      },
      {
        "@type": "FAQPage",
        "@id": `${site}#faq`,
        inLanguage: locale,
        mainEntity: faq(t).map(({ q, a }) => ({
          "@type": "Question",
          name: q,
          acceptedAnswer: { "@type": "Answer", text: a },
        })),
      },
    ],
  };
}

export default async function LandingPage({ params }: PageProps<"/[locale]">) {
  const { locale } = await params;
  if (!isLocale(locale)) return null;
  const t = MESSAGES[locale];
  const h = t.landing.headline;
  return (
    <PageTransition>
      <div className="flex flex-1 flex-col bg-paper">
        <script
          type="application/ld+json"
          // Static content defined above (no user input).
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(jsonLd(locale, t)).replace(/</g, "\\u003c"),
          }}
        />
        <header className="mx-auto flex h-20 w-full max-w-[1440px] items-center justify-between gap-2 px-3 sm:px-10">
          <Brand />
          <div className="flex items-center gap-3 sm:gap-5">
            <LanguageSwitcher compact className="text-sm text-dim" />
            <Suspense fallback={<div className="h-11 w-28" aria-hidden />}>
              <HeaderAction />
            </Suspense>
          </div>
        </header>

        <main className="flex-1">
          <section className="px-3 sm:px-6">
            <div className="relative mx-auto max-w-[1440px] overflow-hidden rounded-slab bg-sky px-6 pt-14 pb-16 sm:px-14 sm:pt-20 sm:pb-24 lg:px-20">
              <StrokeMotif
                brush
                className="pointer-events-none absolute -right-24 -bottom-10 w-[min(70vw,760px)] opacity-95 max-sm:-right-32 max-sm:opacity-60"
              />
              <p className="rise relative inline-flex items-center gap-1.5 rounded-full bg-paper px-4 py-1.5 text-sm font-semibold">
                <Sparkles size={15} aria-hidden className="text-tangerine" />
                {t.landing.badge}
              </p>
              <h1
                className="rise relative isolate mt-6 max-w-[14ch] text-[clamp(2.75rem,8vw,7.5rem)] leading-[0.95] font-extrabold tracking-[-0.03em] text-midnight"
                style={{ "--d": "120ms" } as React.CSSProperties}
              >
                {/* Each word on a stroke of paint in the brand colours. The letters stay
                    Midnight: no brand colour reads on the sky blue (all under 2:1). */}
                <Swash color="var(--grass)" delay={520} tilt={-1.5}>
                  {h.draw}
                </Swash>{" "}
                <Swash color="var(--sunshine)" delay={700} tilt={1}>
                  {h.online}
                </Swash>
                {h.sep}
                <Swash color="var(--bubblegum)" delay={880} tilt={-0.8}>
                  {h.together}
                </Swash>
                {h.end}
              </h1>
              <p
                className="rise relative mt-6 max-w-xl text-lg font-medium sm:text-xl"
                style={{ "--d": "240ms" } as React.CSSProperties}
              >
                {format(t.landing.lead, { count: FREE_LIMITS.projects })}
              </p>
              <div
                className="rise relative mt-10 flex flex-wrap gap-3"
                style={{ "--d": "360ms" } as React.CSSProperties}
              >
                <Suspense
                  fallback={
                    <span className={buttonClasses({ size: "lg" })}>{t.landing.startDrawing}</span>
                  }
                >
                  <PrimaryCta />
                </Suspense>
                <Link
                  href="/draw-together"
                  className={buttonClasses({ variant: "paper", size: "lg" })}
                >
                  {t.landing.howToTogether}
                </Link>
              </div>
            </div>
          </section>

          <section className="mx-auto max-w-[1440px] px-3 py-6 sm:px-6">
            <ul className="grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
              {features.map(({ key, icon: Icon, color }) => (
                <li key={key} className={`reveal lift rounded-slab ${color} p-7 sm:p-8`}>
                  <span className="flex size-12 items-center justify-center rounded-full bg-paper">
                    <Icon size={22} aria-hidden />
                  </span>
                  <h2 className="mt-6 text-2xl leading-tight font-bold">
                    {t.landing.features[key].title}
                  </h2>
                  <p className="mt-2 text-[15px] font-medium">{t.landing.features[key].text}</p>
                </li>
              ))}
            </ul>
          </section>

          <section
            className="mx-auto max-w-[1440px] px-3 pb-6 sm:px-6"
            aria-labelledby="together-h"
          >
            <div className="reveal rounded-slab bg-midnight px-6 py-12 text-paper sm:px-14">
              <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
                <div className="flex items-start gap-4">
                  <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-sunshine text-midnight">
                    <Users size={22} aria-hidden />
                  </span>
                  <div>
                    <h2 id="together-h" className="text-3xl font-bold">
                      {t.landing.togetherTitle}
                    </h2>
                    <p className="mt-2 max-w-2xl text-paper/80">{t.landing.togetherText}</p>
                  </div>
                </div>
                <Suspense
                  fallback={
                    <span className={buttonClasses({ size: "lg", variant: "sunshine" })}>
                      {t.landing.startDrawing}
                    </span>
                  }
                >
                  <PrimaryCta variant="sunshine" />
                </Suspense>
              </div>
              <ul className="mt-10 grid gap-3 sm:grid-cols-3">
                {ROOM_MODES.map((m) => (
                  <li key={m} className="group reveal rounded-panel bg-paper/[0.06] p-3">
                    <div className="rounded-[18px] bg-paper px-4 py-3 transition-transform duration-300 group-hover:scale-[1.03] group-hover:-rotate-1">
                      <ModeArt mode={m} className="mx-auto max-w-[200px]" />
                    </div>
                    <h3 className="mt-4 px-2 text-lg font-bold">{t.modes[m].title}</h3>
                    <p className="mt-1 px-2 pb-2 text-[15px] text-paper/75">{t.modes[m].blurb}</p>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <section className="mx-auto max-w-[1440px] px-3 pb-6 sm:px-6" aria-labelledby="faq-h">
            <div className="reveal grid gap-8 rounded-slab bg-daylight px-6 py-12 sm:px-14 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <div>
                <h2 id="faq-h" className={headingClasses("page")}>
                  {t.landing.faqTitle}
                </h2>
                <p className="mt-3 max-w-md text-[15px] text-dim">{t.landing.faqLead}</p>
              </div>
              <div className="space-y-3">
                {faq(t).map(({ q, a }) => (
                  <details key={q} className="faq group rounded-panel bg-paper px-5 sm:px-6">
                    <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 py-3 text-[17px] font-bold [&::-webkit-details-marker]:hidden">
                      <h3>{q}</h3>
                      <span
                        aria-hidden
                        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-elev text-lg transition-transform duration-300 group-open:rotate-45"
                      >
                        +
                      </span>
                    </summary>
                    <p className="pb-5 text-[15px] leading-relaxed text-dim">{a}</p>
                  </details>
                ))}
              </div>
            </div>
          </section>
        </main>

        <footer className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-4 px-5 py-10 text-sm text-dim sm:px-10">
          <span>{t.landing.footer}</span>
          <nav aria-label={t.common.legalNav} className="flex flex-wrap gap-x-5 gap-y-2">
            {LEGAL_LINKS.map((l) => (
              <Link key={l.href} href={l.href} className="font-semibold hover:text-fg">
                {t.legalLinks[l.key]}
              </Link>
            ))}
          </nav>
        </footer>
      </div>
    </PageTransition>
  );
}

async function HeaderAction() {
  const [user, t] = await Promise.all([getCurrentUser(), getMessages()]);
  return user ? (
    <Link
      href="/canvas"
      className={buttonClasses({ variant: "secondary", className: "px-3 sm:px-5" })}
    >
      {t.common.yourCanvases}
    </Link>
  ) : (
    <Link
      href="/login"
      className={buttonClasses({ variant: "primary", className: "px-3 sm:px-5" })}
    >
      {t.common.signIn}
    </Link>
  );
}

async function PrimaryCta({ variant }: { variant?: "primary" | "sunshine" }) {
  const [user, t] = await Promise.all([getCurrentUser(), getMessages()]);
  return (
    <Link href={user ? "/canvas" : "/login"} className={buttonClasses({ size: "lg", variant })}>
      {user ? t.landing.goToCanvases : t.landing.startDrawing}
    </Link>
  );
}

/**
 * A word with a stroke of paint behind its lower half, painted in from left to right on
 * load (in turn, after the headline rises in). Decoration only: the text is the word.
 */
function Swash({
  color,
  delay,
  tilt,
  children,
}: {
  color: string;
  delay: number;
  tilt: number;
  children: string;
}) {
  return (
    <span className="relative inline-block whitespace-nowrap">
      <svg
        viewBox="0 0 300 60"
        preserveAspectRatio="none"
        aria-hidden
        className="swash absolute bottom-[0.02em] -left-[0.08em] -z-10 h-[0.52em] w-[calc(100%+0.18em)]"
        style={{ "--d": `${delay}ms`, transform: `rotate(${tilt}deg)` } as React.CSSProperties}
      >
        {/* A flat brush: rounded, a little uneven, thinner where the stroke lifts off. */}
        <path
          d="M8 30 C 6 14, 22 8, 46 9 C 110 11, 190 6, 262 10 C 286 11, 296 20, 293 32 C 290 44, 274 50, 250 50 C 180 52, 110 55, 44 52 C 20 51, 9 44, 8 30 Z"
          fill={color}
        />
      </svg>
      {children}
    </span>
  );
}
