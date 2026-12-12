import { ImageResponse } from "next/og";
import { BRAND_MARK_SVG } from "@/components/brand-mark";

export const SHARE_SIZE = { width: 1200, height: 630 };

const svg = (s: string) => `data:image/svg+xml;base64,${Buffer.from(s).toString("base64")}`;

/** A paper sheet with a squiggle, as a sticker (for share images). */
function sheet(color: string, rotate: number, path: string) {
  return svg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 150">
    <g transform="rotate(${rotate} 60 75)">
      <rect x="16" y="18" width="92" height="118" rx="16" fill="rgba(16,16,20,0.16)"/>
      <rect x="10" y="10" width="92" height="118" rx="16" fill="#fff" stroke="#101014" stroke-width="5"/>
      <path d="${path}" fill="none" stroke="${color}" stroke-width="11" stroke-linecap="round"/>
    </g></svg>`);
}

/**
 * The static share image (1200×630): the brand, a headline and three sticker canvases.
 * Used for the site and, with invite wording, for room invite links. It shows no room data.
 */
export function shareCard({
  eyebrow,
  title,
  subtitle,
}: {
  eyebrow: string;
  title: string;
  subtitle: string;
}) {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        background: "#f2f2ff",
        padding: 40,
      }}
    >
      <div
        style={{
          flex: 1,
          display: "flex",
          borderRadius: 48,
          background: "#ffffff",
          padding: "56px 64px",
          justifyContent: "space-between",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", width: 600 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={svg(BRAND_MARK_SVG)} width={72} height={72} alt="" />
            <div style={{ fontSize: 38, fontWeight: 800, color: "#101014" }}>DrawTogether</div>
          </div>
          <div
            style={{
              display: "flex",
              marginTop: 56,
              alignSelf: "flex-start",
              background: "#ffe359",
              borderRadius: 999,
              padding: "8px 22px",
              fontSize: 26,
              fontWeight: 700,
              color: "#101014",
            }}
          >
            {eyebrow}
          </div>
          <div
            style={{
              marginTop: 22,
              fontSize: 70,
              lineHeight: 1.04,
              fontWeight: 800,
              letterSpacing: -2,
              color: "#101014",
            }}
          >
            {title}
          </div>
          <div style={{ marginTop: 22, fontSize: 30, lineHeight: 1.35, color: "#55556b" }}>
            {subtitle}
          </div>
        </div>
        <div
          style={{
            display: "flex",
            width: 380,
            alignItems: "center",
            justifyContent: "center",
            position: "relative",
          }}
        >
          <div
            style={{
              position: "absolute",
              width: 340,
              height: 340,
              borderRadius: 999,
              background: "#59acff",
              opacity: 0.22,
            }}
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={sheet("#ff7a3d", -12, "M28 92c12-26 30-30 44-12")}
            width={170}
            height={212}
            alt=""
            style={{ position: "absolute", left: 0, top: 150 }}
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={sheet("#d6409f", 12, "M30 88c12-26 26-4 46-22")}
            width={170}
            height={212}
            alt=""
            style={{ position: "absolute", right: 0, top: 150 }}
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={sheet("#3b8ef0", 0, "M30 80c12-22 32-22 50 0")}
            width={190}
            height={236}
            alt=""
            style={{ position: "absolute", left: 95, top: 70 }}
          />
        </div>
      </div>
    </div>,
    SHARE_SIZE,
  );
}
