/* No imports: next.config.ts reads this file. */
/**
 * Pages that must stay out of search results. They are NOT blocked in robots.txt: Google
 * can only see a noindex it is allowed to fetch, and a blocked room link that people share
 * publicly can still be listed as a bare address ("Indexed, though blocked by robots.txt").
 * Each sends `X-Robots-Tag: noindex` (next.config.ts), and the pages carry a robots meta tag.
 */
export const NOINDEX_PATHS = ["/canvas", "/lobby", "/room", "/settings", "/login", "/pay"];

/**
 * Link-preview fetchers that read only the first HTML they get, so pages send them their
 * <head> metadata up front instead of streaming it in later (next.config.ts
 * `htmlLimitedBots`). Next's own list (next/dist/shared/lib/router/utils/html-bots, copied
 * as of Next 16.5) plus the messengers and preview services it leaves out, so shared links,
 * above all room invitations, get a card in each of them. Only crawlers: in-app browsers
 * where people read the page stay streamed.
 */
const NEXT_HTML_BOTS =
  "[\\w-]-Google|Google-[\\w-]|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight";
const MORE_PREVIEW_BOTS =
  "TelegramBot|kakaotalk-scrap|Viber|Pinterestbot|Iframely|Embedly|Mastodon|Bluesky|Cardyb|Snap URL Preview";
export const HTML_LIMITED_BOTS = new RegExp(`${NEXT_HTML_BOTS}|${MORE_PREVIEW_BOTS}`, "i");
