/**
 * In-app browsers: the web views Instagram, Facebook, TikTok and others open links in.
 * Google refuses to sign in inside them ("disallowed_useragent"), and they limit storage
 * and other features, so CanvasTogether asks people to continue in their real browser.
 */
export type InAppBrowser = { app: string; os: "ios" | "android" | "other" };

const APPS: [RegExp, string][] = [
  [/Instagram/i, "Instagram"],
  [/FBAN|FBAV|FB_IAB|FBIOS|FB4A/i, "Facebook"],
  [/Messenger|MessengerForiOS|Orca-Android/i, "Messenger"],
  [/musical_ly|BytedanceWebview|TikTok/i, "TikTok"],
  [/Snapchat/i, "Snapchat"],
  [/LinkedInApp/i, "LinkedIn"],
  [/\bLine\//i, "LINE"],
  [/Twitter|TwitterAndroid/i, "X"],
  [/Pinterest/i, "Pinterest"],
  [/KAKAOTALK/i, "KakaoTalk"],
  [/MicroMessenger/i, "WeChat"],
];

export function detectInAppBrowser(ua: string): InAppBrowser | null {
  const hit = APPS.find(([re]) => re.test(ua));
  if (!hit) return null;
  const os = /iPhone|iPad|iPod/i.test(ua) ? "ios" : /Android/i.test(ua) ? "android" : "other";
  return { app: hit[1], os };
}

/** The iOS major version from a user agent ("CPU iPhone OS 18_1"), or null. */
export function iosVersion(ua: string): number | null {
  const m = /\bOS (\d+)[_.]\d+.* like Mac OS X/i.exec(ua);
  return m ? Number(m[1]) : null;
}

/**
 * How to leave this app's browser by hand: the menu to tap, then the item to choose. The
 * automatic hand-off is unreliable: Instagram and Facebook on iOS now swallow
 * `x-safari-https://` links without doing anything.
 */
export function manualSteps(b: InAppBrowser): { menu: string; item: string } {
  const browser = b.os === "ios" ? "Safari" : b.os === "android" ? "Chrome" : "your browser";
  switch (b.app) {
    case "Instagram":
    case "Facebook":
    case "Messenger":
      return { menu: "••• at the top right", item: "Open in external browser" };
    case "TikTok":
      return { menu: "••• at the top right", item: "Open in browser" };
    case "LinkedIn":
    case "X":
    case "Pinterest":
      return { menu: "the ••• or share button", item: `Open in ${browser}` };
    default:
      return { menu: "the ••• menu", item: `Open in ${browser}` };
  }
}

/**
 * A link that leaves the in-app browser for the real one, or null if there's no reliable
 * way: iOS 17+ opens `x-safari-https://` in Safari; Android opens an `intent://` link in
 * the default browser (falling back to the page itself).
 */
export function openInBrowserHref(url: string, os: InAppBrowser["os"]): string | null {
  const u = new URL(url);
  if (u.protocol !== "https:") return null;
  if (os === "ios") return `x-safari-${u.href}`; // iOS 17+ only; callers check iosVersion
  if (os === "android")
    return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;S.browser_fallback_url=${encodeURIComponent(u.href)};end`;
  return null;
}
