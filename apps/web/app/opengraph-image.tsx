import { SHARE_SIZE, shareCard } from "@/lib/og/share-card";

export const alt = "DrawTogether: draw with friends in your browser, live";
export const size = SHARE_SIZE;
export const contentType = "image/png";

export default function Image() {
  return shareCard({
    eyebrow: "Drawing studio for friends",
    title: "Draw together, live.",
    subtitle: "One canvas, side by side, or a timed relay game. Right in your browser.",
  });
}
