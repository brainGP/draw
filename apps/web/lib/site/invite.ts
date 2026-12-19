import type { Metadata } from "next";
import { formatRoomCode, normalizeRoomCode } from "@/lib/rooms/codes";
import { siteUrl } from "./url";

/** Only the code already present in the URL; never a room lookup or proof of availability. */
export function previewRoomCode(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 32 || !/^[a-z\d\s-]+$/i.test(raw)) return null;
  return normalizeRoomCode(raw);
}

export function inviteMetadata(raw: string): Metadata {
  const code = previewRoomCode(raw);
  const display = code ? formatRoomCode(code) : null;
  const title = display
    ? `Room ${display} · CanvasTogether`
    : "Drawing invitation · CanvasTogether";
  const description = display
    ? `You're invited to draw together. Room code: ${display}. Open the link and sign in to continue.`
    : "Open your invitation link and sign in to continue. Room availability is checked after sign-in.";
  const image = code ? `/og/invite?code=${code}` : "/og/invite";
  const url = new URL(code ? `/room/${code}` : "/draw-together", siteUrl()).toString();
  return {
    title: { absolute: title },
    description,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
    openGraph: {
      type: "website",
      siteName: "CanvasTogether",
      title,
      description,
      url,
      images: [
        {
          url: image,
          width: 1200,
          height: 630,
          alt: display
            ? `Drawing invitation — room ${display}`
            : "CanvasTogether drawing invitation",
        },
      ],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}
