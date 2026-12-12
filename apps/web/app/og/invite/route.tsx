import { shareCard } from "@/lib/og/share-card";

/**
 * The link preview for every room invite (/room/CODE): the same image as the site, on
 * purpose. Previews are fetched by bots that aren't signed in, so they show no room data.
 */
export async function GET() {
  const res = await shareCard();
  res.headers.set("Cache-Control", "public, max-age=86400");
  return res;
}
