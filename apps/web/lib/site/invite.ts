import type { Metadata } from "next";
import { formatRoomCode, normalizeRoomCode } from "@/lib/rooms/codes";
import { siteUrl } from "./url";
import { DEFAULT_LOCALE, OG_LOCALES, type Locale } from "@/lib/i18n/config";
import { format } from "@/lib/i18n/format";
import { MESSAGES } from "@/lib/i18n/messages";
import { localizePath } from "@/lib/i18n/paths";

/** Only the code already present in the URL; never a room lookup or proof of availability. */
export function previewRoomCode(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 32 || !/^[a-z\d\s-]+$/i.test(raw)) return null;
  return normalizeRoomCode(raw);
}

/** The invite's title, text and preview image, in the reader's language. */
export function inviteMetadata(raw: string, locale: Locale = DEFAULT_LOCALE): Metadata {
  const t = MESSAGES[locale].invite;
  const code = previewRoomCode(raw);
  const display = code ? formatRoomCode(code) : null;
  const vars = { code: display ?? "" };
  const title = format(display ? t.metaTitleCode : t.metaTitle, vars);
  const description = format(display ? t.metaTextCode : t.metaText, vars);
  const image = code ? `/og/invite?code=${code}` : "/og/invite";
  const path = localizePath(code ? `/room/${code}` : "/draw-together", locale);
  const url = new URL(path, siteUrl()).toString();
  return {
    title: { absolute: title },
    description,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
    openGraph: {
      type: "website",
      siteName: "CanvasTogether",
      locale: OG_LOCALES[locale],
      title,
      description,
      url,
      images: [
        {
          url: image,
          width: 1200,
          height: 630,
          alt: format(display ? t.imageAltCode : t.imageAlt, vars),
        },
      ],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}
