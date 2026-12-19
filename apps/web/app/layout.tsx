import type { Metadata, Viewport } from "next";
import { Inter, Outfit } from "next/font/google";
import { SITE_DESCRIPTION, SITE_NAME, siteUrl } from "@/lib/site/url";
import { SEO_KEYWORDS, SEO_TITLE } from "@/lib/site/seo";
import { SHARE_IMAGE } from "@/lib/site/page-metadata";
import "./globals.css";
import { OpenInBrowser } from "@/components/open-in-browser";
import { UI_VISIBILITY_SCRIPT } from "@/lib/drawing/ui-visibility";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });
// Display face. DESIGN.md names Wallop, a commercial font this project has no licence or file
// for; Outfit (SIL Open Font License) is the documented temporary substitute.
const outfit = Outfit({
  variable: "--font-outfit",
  subsets: ["latin"],
  weight: ["500", "700", "800"],
});

export const metadata: Metadata = {
  metadataBase: siteUrl(),
  title: { default: SEO_TITLE, template: `%s · ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  keywords: SEO_KEYWORDS,
  category: "art",
  // Google Search Console's HTML-tag check (optional): set GOOGLE_SITE_VERIFICATION.
  verification: process.env.GOOGLE_SITE_VERIFICATION
    ? { google: process.env.GOOGLE_SITE_VERIFICATION }
    : undefined,
  formatDetection: { telephone: false, email: false, address: false },
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    title: SEO_TITLE,
    description: SITE_DESCRIPTION,
    url: "/",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: SEO_TITLE,
    description: SITE_DESCRIPTION,
    images: [SHARE_IMAGE.url],
  },
};

export const viewport: Viewport = {
  themeColor: "#f2f2ff",
  colorScheme: "light",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // suppressHydrationWarning: the inline script may mark <html> (data-ui) before React loads.
    <html
      lang="en"
      className={`${inter.variable} ${outfit.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        {/* Before the first paint: the drawing screen's "Hide tools" choice (no flash). */}
        <script dangerouslySetInnerHTML={{ __html: UI_VISIBILITY_SCRIPT }} />
      </head>
      <body className="flex min-h-full flex-col font-sans">
        {children}
        <OpenInBrowser />
      </body>
    </html>
  );
}
