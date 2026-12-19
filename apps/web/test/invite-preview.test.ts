import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inviteMetadata, previewRoomCode } from "@/lib/site/invite";
import sitemap from "@/app/sitemap";
import { LOCALES } from "@/lib/i18n/config";
import { GET } from "@/app/og/invite/route";

const image = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock("@/lib/og/share-card", () => ({ shareCard: image.render }));
beforeEach(() => {
  vi.clearAllMocks();
  image.render.mockImplementation(
    async () => new Response("fixture", { headers: { "Content-Type": "image/png" } }),
  );
});
afterEach(() => vi.unstubAllEnvs());

describe("private room invitation previews", () => {
  it("normalizes only a bounded code, not an arbitrary URL or untrusted display name", () => {
    expect(previewRoomCode(" k7mq-2xdp ")).toBe("K7MQ2XDP");
    for (const value of [
      null,
      undefined,
      "",
      "https://example.com/room/K7MQ2XDP",
      "<script>",
      "K7MQ2XD0",
      "a".repeat(1000),
      "Host name",
      "K7MQ2XDP?name=private",
    ])
      expect(previewRoomCode(value)).toBeNull();
  });
  it("gives each invitation its own code image and matching OG/Twitter text without a room lookup", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const metadata = inviteMetadata("k7mq-2xdp");
    expect(metadata).toMatchObject({
      title: { absolute: "Room K7MQ-2XDP · CanvasTogether" },
      robots: { index: false, follow: false },
      referrer: "no-referrer",
      openGraph: {
        title: "Room K7MQ-2XDP · CanvasTogether",
        url: "https://canvastogether.com/en/room/K7MQ2XDP",
        images: [{ url: "/og/invite?code=K7MQ2XDP" }],
      },
      twitter: { images: ["/og/invite?code=K7MQ2XDP"] },
    });
    expect(JSON.stringify(metadata)).not.toMatch(/hostId|participants|passcode/);
    expect(JSON.stringify(inviteMetadata("ABCD2345"))).not.toContain("K7MQ2XDP");
  });
  it("speaks the reader's language and links the invitation in it", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const metadata = inviteMetadata("k7mq-2xdp", "mn");
    expect(metadata.title).toEqual({ absolute: "Өрөө K7MQ-2XDP · CanvasTogether" });
    expect(metadata.openGraph).toMatchObject({
      url: "https://canvastogether.com/mn/room/K7MQ2XDP",
      locale: "mn_MN",
    });
  });
  it("falls back without reflecting invalid input or implying an existing open room", () => {
    const metadata = inviteMetadata("<private-title>");
    expect(metadata.title).toEqual({ absolute: "Drawing invitation · CanvasTogether" });
    expect(JSON.stringify(metadata)).not.toContain("private-title");
    expect(metadata.description).toContain("checked after sign-in");
  });
  it("passes only the validated URL code to the invitation image renderer", async () => {
    const response = await GET(new Request("https://fixture.test/og/invite?code=k7mq-2xdp"));
    expect(image.render).toHaveBeenCalledWith({ inviteCode: "K7MQ2XDP", invitation: true });
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
  });
  it("does not echo malformed or ambiguous image query input", async () => {
    for (const query of [
      "",
      "?code=invalid",
      "?code=K7MQ2XDP&code=ABCD2345",
      "?code=%3Cscript%3E",
      "?code=https://evil.test/room/K7MQ2XDP",
    ]) {
      await GET(new Request(`https://fixture.test/og/invite${query}`));
      expect(image.render).toHaveBeenLastCalledWith({ inviteCode: null, invitation: true });
    }
  });
});

describe("public sitemap", () => {
  it("lists real public pages on the canonical domain, never private codes, APIs or login", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const urls = sitemap().map((entry) => entry.url);
    expect(urls).toEqual([
      ...LOCALES.map((l) => `https://canvastogether.com/${l}`),
      ...LOCALES.map((l) => `https://canvastogether.com/${l}/draw-together`),
      // English only (legal text): one address each.
      "https://canvastogether.com/en/data-deletion",
      "https://canvastogether.com/en/privacy",
      "https://canvastogether.com/en/terms",
      "https://canvastogether.com/en/refund",
    ]);
    expect(urls.map((url) => new URL(url).pathname).join(" ")).not.toMatch(
      /\/room\/|\/api\/|\/canvas|\/login|\/settings/,
    );
  });
});

describe("invitation links get a preview in every messenger", () => {
  const ua = {
    facebook: "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    telegram: "TelegramBot (like TwitterBot)",
    kakao: "facebookexternalhit/1.1;kakaotalk-scrap/1.0;",
    viber: "Viber",
    imessage:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0",
  };

  it("serves /room/CODE in place (no redirect a preview fetcher could stop at)", async () => {
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("@/proxy");
    for (const [name, agent] of Object.entries(ua)) {
      const res = proxy(
        new NextRequest("https://canvastogether.com/room/K7MQ2XDP", {
          headers: { "user-agent": agent, "accept-language": "mn-MN,mn;q=0.9" },
        }),
      );
      expect(res.headers.get("location"), name).toBeNull();
      expect(res.headers.get("x-middleware-rewrite"), name).toBe(
        "https://canvastogether.com/mn/room/K7MQ2XDP",
      );
      expect(res.headers.get("vary"), name).toMatch(/Accept-Language/);
    }
    // Other old addresses still redirect, so the address bar shows the language.
    const old = proxy(new NextRequest("https://canvastogether.com/canvas"));
    expect(old.status).toBe(307);
    expect(proxy(new NextRequest("https://canvastogether.com/room/K7MQ2XDP/x")).status).toBe(307);
  });

  it("sends preview fetchers the page's metadata up front, not streamed in later", async () => {
    const { HTML_LIMITED_BOTS } = await import("@/lib/site/crawl");
    for (const [name, agent] of Object.entries(ua))
      expect(HTML_LIMITED_BOTS.test(agent), name).toBe(true);
    expect(HTML_LIMITED_BOTS.test("Slackbot-LinkExpanding 1.0")).toBe(true);
    expect(
      HTML_LIMITED_BOTS.test(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      ),
    ).toBe(false);
    const { default: nextConfig } = await import("../next.config");
    expect(nextConfig.htmlLimitedBots).toBe(HTML_LIMITED_BOTS);
  });
});
