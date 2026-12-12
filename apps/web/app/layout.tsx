import type { Metadata, Viewport } from "next";
import { Inter, Outfit } from "next/font/google";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });
// Display face. DESIGN.md names Wallop, a commercial font this project has no licence or file
// for; Outfit (SIL Open Font License) is the documented temporary substitute.
const outfit = Outfit({
  variable: "--font-outfit",
  subsets: ["latin"],
  weight: ["500", "700", "800"],
});

export const metadata: Metadata = {
  title: { default: "DrawTogether", template: "%s · DrawTogether" },
  description:
    "A bright, pressure-sensitive drawing studio in your browser: brushes, layers and your own canvases.",
};

export const viewport: Viewport = {
  themeColor: "#f2f2ff",
  colorScheme: "light",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${outfit.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">{children}</body>
    </html>
  );
}
