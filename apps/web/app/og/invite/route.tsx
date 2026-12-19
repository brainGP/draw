import { shareCard } from "@/lib/og/share-card";
import { previewRoomCode } from "@/lib/site/invite";

/**
 * Only echoes a validated URL code. No auth/DB reads, room existence or private room data.
 */
export async function GET(req: Request) {
  const values = new URL(req.url).searchParams.getAll("code");
  const code = values.length === 1 ? previewRoomCode(values[0]) : null;
  const res = await shareCard({ inviteCode: code, invitation: true });
  res.headers.set("Cache-Control", "public, max-age=86400");
  res.headers.set("X-Robots-Tag", "noindex, nofollow");
  return res;
}
