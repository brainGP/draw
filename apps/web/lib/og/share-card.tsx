import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { previewRoomCode } from "@/lib/site/invite";
import { formatRoomCode } from "@/lib/rooms/codes";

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

/**
 * Chunky brush strokes from the corners (the home page hero's strokes and colours), framing
 * the middle: link previews are often cropped to a centred square, so the text sits there.
 */
const STROKES_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630">
  <path d="M-40 150 C 60 40, 170 30, 250 90 S 360 40, 400 -40" fill="none" stroke="${C.tangerine}" stroke-width="46" stroke-linecap="round"/>
  <path d="M820 -40 C 860 60, 960 110, 1040 60 S 1180 30, 1250 110" fill="none" stroke="${C.grass}" stroke-width="54" stroke-linecap="round"/>
  <path d="M-60 560 C 60 430, 190 420, 270 520 S 400 690, 520 640" fill="none" stroke="${C.sunshine}" stroke-width="70" stroke-linecap="round"/>
  <path d="M760 690 C 840 560, 960 520, 1040 600 S 1180 560, 1260 470" fill="none" stroke="${C.bubblegum}" stroke-width="62" stroke-linecap="round"/>
  <circle cx="1110" cy="250" r="20" fill="${C.midnight}"/>
  <circle cx="110" cy="330" r="13" fill="${C.paper}"/>
</svg>`;

const dataUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

// Outfit ExtraBold (SIL Open Font License, assets/fonts/OFL.txt): the site's headline face.
const outfit = readFile(join(process.cwd(), "assets/fonts/Outfit-ExtraBold.ttf"));

/**
 * The share image (1200×630), in the home page's style: the bright sky hero, the big
 * headline and colourful brush strokes, with the site's address under it (the preview's
 * title already names the site, so the image doesn't repeat the wordmark). Invitations display only a validated URL code;
 * they never load artwork, names, participant details or room state.
 */
export async function shareCard({
  inviteCode,
  invitation = false,
}: { inviteCode?: string | null; invitation?: boolean } = {}) {
  const code = previewRoomCode(inviteCode);
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        position: "relative",
        alignItems: "center",
        justifyContent: "center",
        background: "linear-gradient(160deg, #6ab6ff 0%, #3d8ef0 100%)",
        fontFamily: "Outfit",
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={dataUri(STROKES_SVG)}
        width={1200}
        height={630}
        alt=""
        style={{ position: "absolute", left: 0, top: 0 }}
      />
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          color: C.midnight,
          gap: invitation ? 24 : 32,
          textAlign: "center",
        }}
      >
        {invitation ? (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 18 }}>
            <span style={{ fontSize: 60, letterSpacing: -1 }}>You’re invited to draw</span>
            <span style={{ fontSize: 22, letterSpacing: 3 }}>
              {code ? "ROOM CODE" : "ROOM INVITATION"}
            </span>
            <span
              style={{
                display: "flex",
                justifyContent: "center",
                minWidth: 570,
                padding: "18px 28px",
                borderRadius: 28,
                background: C.paper,
                fontSize: code ? 76 : 42,
                letterSpacing: code ? 4 : 0,
              }}
            >
              {code ? formatRoomCode(code) : "Open your invitation"}
            </span>
          </div>
        ) : (
          <span
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              fontSize: 120,
              lineHeight: 1,
              letterSpacing: -4,
            }}
          >
            <span>Draw online,</span>
            <span>together.</span>
          </span>
        )}
        <span style={{ fontSize: 28 }}>canvastogether.com</span>
      </div>
    </div>,
    {
      ...SHARE_SIZE,
      fonts: [{ name: "Outfit", data: await outfit, weight: 800, style: "normal" }],
    },
  );
}
