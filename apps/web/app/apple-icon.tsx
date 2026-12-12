import { ImageResponse } from "next/og";
import { BRAND_MARK_SVG_INNER } from "@/components/brand-mark";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/** Home-screen icon (iOS): the mark, full bleed (iOS rounds the corners itself). */
export default function AppleIcon() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${BRAND_MARK_SVG_INNER.replace('rx="16"', 'rx="0"')}</svg>`;
  return new ImageResponse(
    <img
      src={`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`}
      width={180}
      height={180}
      alt=""
    />,
    size,
  );
}
