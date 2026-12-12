import { shareCard } from "@/lib/og/share-card";

/**
 * The link preview for every room invite (/room/CODE). The same image for all rooms on
 * purpose: previews are fetched by bots that aren't signed in, so they show no room data.
 */
export function GET() {
  const res = shareCard({
    eyebrow: "You're invited",
    title: "Come draw with me!",
    subtitle: "Open the link, sign in with Google, and we'll draw on the same canvas, live.",
  });
  res.headers.set("Cache-Control", "public, max-age=86400, immutable");
  return res;
}
