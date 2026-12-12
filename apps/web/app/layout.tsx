import type { Metadata, Viewport } from "next";
import { Inter, Outfit } from "next/font/google";
import { SITE_DESCRIPTION, SITE_NAME, siteUrl } from "@/lib/site/url";
import "./globals.css";
import { OpenInBrowser } from "@/components/open-in-browser";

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
  title: { default: "DrawTogether: draw with friends, live", template: "%s · DrawTogether" },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  keywords: [
    "draw together",
    "collaborative drawing",
    "online drawing with friends",
    "multiplayer drawing game",
    "drawing relay game",
    "browser paint app",
    "digital art studio",
  ],
  formatDetection: { telephone: false, email: false, address: false },
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    title: "DrawTogether: draw with friends, live",
    description: SITE_DESCRIPTION,
    url: "/",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: "DrawTogether: draw with friends, live",
    description: SITE_DESCRIPTION,
  },
};

export const viewport: Viewport = {
  themeColor: "#f2f2ff",
  colorScheme: "light",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${outfit.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        {children}
        <OpenInBrowser />
      </body>
    </html>
  );
}
