import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { BRAND_MARK_SVG } from "@/components/brand-mark";

export const SHARE_SIZE = { width: 1200, height: 630 };

/** The site's palette (app/globals.css), spelled out: share images have no CSS variables. */
const C = {
  sky: "#59acff",
  sunshine: "#ffe359",
  bubblegum: "#ff8cbc",
  grass: "#62d962",
  tangerine: "#ff7040",
  midnight: "#101014",
  paper: "#ffffff",
};

/** The home page hero's brush strokes (components/stroke-motif.tsx), as an image. */
const STROKES_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 460">
  <path d="M40 300 C 140 120, 260 120, 330 230 S 520 360, 620 180" fill="none" stroke="${C.sunshine}" stroke-width="64" stroke-linecap="round"/>
  <path d="M120 400 C 220 300, 360 420, 460 320 S 640 240, 720 330" fill="none" stroke="${C.bubblegum}" stroke-width="52" stroke-linecap="round"/>
  <path d="M260 90 C 320 170, 420 60, 500 120 S 640 120, 700 60" fill="none" stroke="${C.grass}" stroke-width="40" stroke-linecap="round"/>
  <path d="M580 420 q 40 -60 90 -20 t 80 -30" fill="none" stroke="${C.tangerine}" stroke-width="34" stroke-linecap="round"/>
  <circle cx="660" cy="250" r="18" fill="${C.midnight}"/>
</svg>`;

const dataUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

// Outfit ExtraBold (SIL Open Font License, assets/fonts/OFL.txt): the site's headline face.
const outfit = readFile(join(process.cwd(), "assets/fonts/Outfit-ExtraBold.ttf"));

/**
 * The share image (1200×630), in the home page's style: the bright sky hero, the big
 * headline and the colourful brush strokes. One image for the site and for room invite
 * links (it shows no room data).
 */
export async function shareCard() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        position: "relative",
        background: C.sky,
        overflow: "hidden",
        fontFamily: "Outfit",
        color: C.midnight,
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={dataUri(STROKES_SVG)}
        width={900}
        height={545}
        alt=""
        style={{ position: "absolute", right: -150, bottom: -95 }}
      />
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 76px",
          width: "100%",
          height: "100%",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={dataUri(BRAND_MARK_SVG)} width={76} height={76} alt="" />
          <div style={{ fontSize: 44, letterSpacing: -1 }}>DrawTogether</div>
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            fontSize: 150,
            lineHeight: 0.92,
            letterSpacing: -6,
            marginBottom: 10,
          }}
        >
          <span>Draw big.</span>
          <span>Play loud.</span>
        </div>
      </div>
    </div>,
    {
      ...SHARE_SIZE,
      fonts: [{ name: "Outfit", data: await outfit, weight: 800, style: "normal" }],
    },
  );
}
