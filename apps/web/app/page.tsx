import { FREE_LIMITS } from "@/lib/billing/plans";
import { LEGAL_LINKS } from "@/lib/site/legal";
import type { Metadata } from "next";
import { publicPageMetadata } from "@/lib/site/page-metadata";
import Link from "next/link";
import { Suspense } from "react";
import { Brush, Layers, PenTool, Sparkles, Users } from "lucide-react";
import { Brand } from "@/components/brand";
import { StrokeMotif } from "@/components/stroke-motif";
import { buttonClasses } from "@/components/ui/button";
import { ModeArt, MODE_COPY } from "@/components/rooms/mode-art";
import { ROOM_MODES } from "@/lib/rooms/constants";
import { getCurrentUser } from "@/lib/auth/session";
import { SITE_DESCRIPTION, SITE_NAME, siteUrl } from "@/lib/site/url";
import { FAQ, SEO_TITLE } from "@/lib/site/seo";
import { headingClasses } from "@/components/ui/typography";
import { PageTransition } from "@/components/page-transition";

/** Only features that exist today. */
const features = [
  {
    icon: PenTool,
    title: "Real pen pressure",
    text: "Stylus pressure and tilt shape every stroke. No pen? The mouse draws clean, even lines.",
    color: "bg-bubblegum",
  },
  {
    icon: Brush,
    title: "Brushes that feel right",
    text: "Pencil, ink, marker, soft airbrush and more, with smoothing for steady lines.",
    color: "bg-sunshine",
  },
  {
    icon: Layers,
    title: "Layers",
    text: "Stack, hide, reorder and fade layers. Nothing gets flattened.",
    color: "bg-grass",
  },
  {
    icon: Users,
    title: "Draw together",
    text: "Share a code and draw live with friends: on one canvas, side by side, or in a timed relay game.",
    color: "bg-sky",
  },
];

export const metadata: Metadata = publicPageMetadata({
  title: SEO_TITLE,
  description: SITE_DESCRIPTION,
  path: "/",
  absoluteTitle: true,
});

const site = siteUrl().toString();

/**
 * Structured data for search engines: the site, the app (free, in the browser) and the FAQ
 * shown on the page (the same text, as Google requires).
 */
const JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    {
      // Lets Google show the site's name and logo next to its results.
      "@type": "Organization",
      "@id": `${site}#organization`,
      name: SITE_NAME,
      url: site,
      logo: {
        "@type": "ImageObject",
        url: new URL("/apple-icon", site).toString(),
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
      inLanguage: "en",
      publisher: { "@id": `${site}#organization` },
    },
    {
      "@type": "WebApplication",
      "@id": `${site}#app`,
      name: SITE_NAME,
      url: site,
      description: SITE_DESCRIPTION,
      publisher: { "@id": `${site}#organization` },
      image: new URL("/opengraph-image", site).toString(),
      applicationCategory: "DesignApplication",
      applicationSubCategory: "Online drawing canvas",
      operatingSystem: "Any (web browser)",
      browserRequirements: "Requires WebGL 2",
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      featureList: [
        "Draw online on a canvas up to 8192 px, in the browser",
        "Draw live with friends using a room code",
        "One shared canvas, side by side, or a timed relay game",
        "Pressure-sensitive brushes and layers",
        "Export drawings as full-resolution PNG, JPEG or WebP",
      ],
    },
    {
      "@type": "FAQPage",
      "@id": `${site}#faq`,
      mainEntity: FAQ.map(({ q, a }) => ({
        "@type": "Question",
        name: q,
        acceptedAnswer: { "@type": "Answer", text: a },
      })),
    },
  ],
};

export default function LandingPage() {
  return (
    <PageTransition>
      <div className="flex flex-1 flex-col bg-paper">
        <script
          type="application/ld+json"
          // Static content defined above (no user input).
          dangerouslySetInnerHTML={{ __html: JSON.stringify(JSON_LD).replace(/</g, "\\u003c") }}
        />
        <header className="mx-auto flex h-20 w-full max-w-[1440px] items-center justify-between gap-2 px-3 sm:px-10">
          <Brand />
          <Suspense fallback={<div className="h-11 w-28" aria-hidden />}>
            <HeaderAction />
          </Suspense>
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
                Free online drawing canvas
              </p>
              <h1
                className="rise relative isolate mt-6 max-w-[14ch] text-[clamp(2.75rem,8vw,7.5rem)] leading-[0.95] font-extrabold tracking-[-0.03em] text-midnight"
                style={{ "--d": "120ms" } as React.CSSProperties}
              >
                {/* Each word on a stroke of paint in the brand colours. The letters stay
                    Midnight: no brand colour reads on the sky blue (all under 2:1). */}
                <Swash color="var(--grass)" delay={520} tilt={-1.5}>
                  Draw
                </Swash>{" "}
                <Swash color="var(--sunshine)" delay={700} tilt={1}>
                  online
                </Swash>
                ,{" "}
                <Swash color="var(--bubblegum)" delay={880} tilt={-0.8}>
                  together
                </Swash>
                .
              </h1>
              <p
                className="rise relative mt-6 max-w-xl text-lg font-medium sm:text-xl"
                style={{ "--d": "240ms" } as React.CSSProperties}
              >
                A big drawing canvas right in your browser: pressure-sensitive brushes, layers and
                up to {FREE_LIMITS.projects} canvases of your own. Draw alone or with friends, live,
                on desktop, tablet or phone. Nothing to download.
              </p>
              <div
                className="rise relative mt-10 flex flex-wrap gap-3"
                style={{ "--d": "360ms" } as React.CSSProperties}
              >
                <Suspense
                  fallback={<span className={buttonClasses({ size: "lg" })}>Start drawing</span>}
                >
                  <PrimaryCta />
                </Suspense>
                <Link
                  href="/draw-together"
                  className={buttonClasses({ variant: "paper", size: "lg" })}
                >
                  How to draw together
                </Link>
              </div>
            </div>
          </section>

          <section className="mx-auto max-w-[1440px] px-3 py-6 sm:px-6">
            <ul className="grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
              {features.map(({ icon: Icon, title, text, color }) => (
                <li key={title} className={`reveal lift rounded-slab ${color} p-7 sm:p-8`}>
                  <span className="flex size-12 items-center justify-center rounded-full bg-paper">
                    <Icon size={22} aria-hidden />
                  </span>
                  <h2 className="mt-6 text-2xl leading-tight font-bold">{title}</h2>
                  <p className="mt-2 text-[15px] font-medium">{text}</p>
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
                      Draw together, live
                    </h2>
                    <p className="mt-2 max-w-2xl text-paper/80">
                      Start a room, share its code, and see your friends&apos; strokes appear as
                      they draw. Up to 16 people, right in the browser.
                    </p>
                  </div>
                </div>
                <Suspense
                  fallback={
                    <span className={buttonClasses({ size: "lg", variant: "sunshine" })}>
                      Start drawing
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
                    <h3 className="mt-4 px-2 text-lg font-bold">{MODE_COPY[m].title}</h3>
                    <p className="mt-1 px-2 pb-2 text-[15px] text-paper/75">{MODE_COPY[m].blurb}</p>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <section className="mx-auto max-w-[1440px] px-3 pb-6 sm:px-6" aria-labelledby="faq-h">
            <div className="reveal grid gap-8 rounded-slab bg-daylight px-6 py-12 sm:px-14 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <div>
                <h2 id="faq-h" className={headingClasses("page")}>
                  Drawing online, explained
                </h2>
                <p className="mt-3 max-w-md text-[15px] text-dim">
                  Everything you need to know before you pick up the pen.
                </p>
              </div>
              <div className="space-y-3">
                {FAQ.map(({ q, a }) => (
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
          <span>CanvasTogether · Draw with friends, live, in your browser.</span>
          <nav aria-label="Legal" className="flex flex-wrap gap-x-5 gap-y-2">
            {LEGAL_LINKS.map((l) => (
              <Link key={l.href} href={l.href} className="font-semibold hover:text-fg">
                {l.label}
              </Link>
            ))}
          </nav>
        </footer>
      </div>
    </PageTransition>
  );
}

async function HeaderAction() {
  const user = await getCurrentUser();
  return user ? (
    <Link
      href="/canvas"
      className={buttonClasses({ variant: "secondary", className: "px-3 sm:px-5" })}
    >
      Your canvases
    </Link>
  ) : (
    <Link
      href="/login"
      className={buttonClasses({ variant: "primary", className: "px-3 sm:px-5" })}
    >
      Sign in
    </Link>
  );
}

async function PrimaryCta({ variant }: { variant?: "primary" | "sunshine" }) {
  const user = await getCurrentUser();
  return (
    <Link href={user ? "/canvas" : "/login"} className={buttonClasses({ size: "lg", variant })}>
      {user ? "Go to your canvases" : "Start drawing"}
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
