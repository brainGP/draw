import { describe, expect, it } from "vitest";
import {
  detectInAppBrowser,
  iosVersion,
  manualSteps,
  openInBrowserHref,
} from "@/lib/site/in-app-browser";

const IG_IOS =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101 (iPhone15,2; iOS 18_1; en_US; en; scale=3.00; 1179x2556; 667466580)";
const IG_ANDROID =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/129.0.6668.100 Mobile Safari/537.36 Instagram 352.0.0.38.100 Android";
const FB_IOS =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.40.98;FBBV/123]";
const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

describe("in-app browsers", () => {
  it("recognises Instagram, Facebook and friends, with the OS", () => {
    expect(detectInAppBrowser(IG_IOS)).toEqual({ app: "Instagram", os: "ios" });
    expect(detectInAppBrowser(IG_ANDROID)).toEqual({ app: "Instagram", os: "android" });
    expect(detectInAppBrowser(FB_IOS)).toEqual({ app: "Facebook", os: "ios" });
  });
  it("leaves real browsers alone", () => {
    expect(detectInAppBrowser(SAFARI)).toBeNull();
    expect(detectInAppBrowser(CHROME)).toBeNull();
  });
  it("builds the hand-off links", () => {
    const url = "https://draw.example/room/K7MQ2XDP?x=1";
    expect(openInBrowserHref(url, "ios")).toBe("x-safari-https://draw.example/room/K7MQ2XDP?x=1");
    expect(openInBrowserHref(url, "android")).toBe(
      "intent://draw.example/room/K7MQ2XDP?x=1#Intent;scheme=https;S.browser_fallback_url=https%3A%2F%2Fdraw.example%2Froom%2FK7MQ2XDP%3Fx%3D1;end",
    );
    expect(openInBrowserHref("http://localhost:3000/", "ios")).toBeNull();
    expect(openInBrowserHref(url, "other")).toBeNull();
  });
  it("reads the iOS version (x-safari-https needs 17)", () => {
    expect(iosVersion(IG_IOS)).toBe(18);
    expect(iosVersion(FB_IOS)).toBe(17);
    expect(iosVersion(IG_IOS.replace("OS 18_1", "OS 16_7"))).toBe(16);
    expect(iosVersion(IG_ANDROID)).toBeNull();
  });
  it("names the menu and item to leave each app by hand", () => {
    expect(manualSteps({ app: "Instagram", os: "ios" })).toEqual({
      menu: "••• at the top right",
      item: "Open in external browser",
    });
    expect(manualSteps({ app: "TikTok", os: "android" }).item).toBe("Open in browser");
    expect(manualSteps({ app: "LinkedIn", os: "ios" }).item).toBe("Open in Safari");
  });
});
