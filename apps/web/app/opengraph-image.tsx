import { SHARE_SIZE, shareCard } from "@/lib/og/share-card";

export const alt = "CanvasTogether: draw online, together";
export const size = SHARE_SIZE;
export const contentType = "image/png";

export default function Image() {
  return shareCard();
}
