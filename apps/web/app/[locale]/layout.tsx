import type { Metadata, Viewport } from "next";
import { Inter, Outfit } from "next/font/google";
import { notFound } from "next/navigation";
import { SITE_NAME, siteUrl } from "@/lib/site/url";
import { SEO_KEYWORDS } from "@/lib/site/seo";
import "../globals.css";
import { OpenInBrowser } from "@/components/open-in-browser";
import { UI_VISIBILITY_SCRIPT } from "@/lib/drawing/ui-visibility";
import { I18nProvider } from "@/lib/i18n/client";
import { isLocale, LOCALES, OG_LOCALES } from "@/lib/i18n/config";
import { MESSAGES } from "@/lib/i18n/messages";
import { SHARE_IMAGE } from "@/lib/site/page-metadata";

const inter = Inter({ variable: "--font-inter", subsets: ["latin", "cyrillic", "cyrillic-ext"] });
// Display face. DESIGN.md names Wallop, a commercial font this project has no licence or file
// for; Outfit (SIL Open Font License) is the documented temporary substitute. Outfit has no
// Cyrillic, so Mongolian headings fall back to Inter (--font-display lists it second).
const outfit = Outfit({
  variable: "--font-outfit",
  subsets: ["latin"],
  weight: ["500", "700", "800"],
});

/** Both languages are built ahead of time; any other first segment is a 404. */
export function generateStaticParams() {
  return LOCALES.map((locale) => ({ locale }));
}

export async function generateMetadata({ params }: LayoutProps<"/[locale]">): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const t = MESSAGES[locale].meta;
  return {
    metadataBase: siteUrl(),
    title: { default: t.title, template: `%s · ${SITE_NAME}` },
    description: t.description,
    applicationName: SITE_NAME,
    keywords: locale === "en" ? SEO_KEYWORDS : undefined,
    category: "art",
    // Google Search Console's HTML-tag check (optional): set GOOGLE_SITE_VERIFICATION.
    verification: process.env.GOOGLE_SITE_VERIFICATION
      ? { google: process.env.GOOGLE_SITE_VERIFICATION }
      : undefined,
    formatDetection: { telephone: false, email: false, address: false },
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      title: t.title,
      description: t.description,
      url: `/${locale}`,
      locale: OG_LOCALES[locale],
      alternateLocale: LOCALES.filter((l) => l !== locale).map((l) => OG_LOCALES[l]),
    },
    twitter: {
      card: "summary_large_image",
      title: t.title,
      description: t.description,
      images: [SHARE_IMAGE.url],
    },
  };
}

export const viewport: Viewport = {
  themeColor: "#f2f2ff",
  colorScheme: "light",
};

export default async function RootLayout({ children, params }: LayoutProps<"/[locale]">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return (
    // suppressHydrationWarning: the inline script may mark <html> (data-ui) before React loads.
    <html
      lang={locale}
      className={`${inter.variable} ${outfit.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        {/* Before the first paint: the drawing screen's "Hide tools" choice (no flash). */}
        <script dangerouslySetInnerHTML={{ __html: UI_VISIBILITY_SCRIPT }} />
      </head>
      <body className="flex min-h-full flex-col font-sans">
        <I18nProvider locale={locale} messages={MESSAGES[locale]}>
          {children}
          <OpenInBrowser />
        </I18nProvider>
      </body>
    </html>
  );
}
