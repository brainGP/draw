import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { COMPLETE_LOCALES, LOCALES } from "@/lib/i18n/config";
import { format, placeholders, plural } from "@/lib/i18n/format";
import { DICTIONARIES, MESSAGES } from "@/lib/i18n/messages";
import { defineMessages, withFallback } from "@/lib/i18n/messages/define";
import { en } from "@/lib/i18n/messages/en";
import { parseAcceptLanguage, pickLocale } from "@/lib/i18n/negotiate";
import {
  isUnprefixedPath,
  localeAlternates,
  localizePath,
  splitLocale,
  switchLocalePath,
} from "@/lib/i18n/paths";
import { richTags } from "@/lib/i18n/rich";
import { usernameProblem } from "@/lib/users/username";
import { proxy } from "@/proxy";

/** Every string in a messages tree with its dotted key (arrays by index). */
function leaves(node: unknown, prefix = ""): [string, string][] {
  if (typeof node === "string") return [[prefix, node]];
  if (Array.isArray(node)) return node.flatMap((v, i) => leaves(v, `${prefix}[${i}]`));
  if (node && typeof node === "object")
    return Object.entries(node).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
  return [];
}

/** Keys whose translation may drop a placeholder (see "uses the same {placeholders}"). */
const MAY_OMIT: Partial<Record<(typeof LOCALES)[number], Set<string>>> = {
  // "Ask {host} to let you in": the host's name is already on the card above the button.
  mn: new Set(["join.askHost"]),
};

describe("messages", () => {
  const english = new Map(leaves(en));

  for (const locale of LOCALES) {
    describe(locale, () => {
      const list = leaves(MESSAGES[locale]);

      it("has no empty strings", () => {
        // Whitespace alone is allowed (a separator such as the headline's " ").
        for (const [key, value] of list) expect(value.length, key).toBeGreaterThan(0);
      });

      it("uses the same {placeholders} and <tags> as English", () => {
        for (const [key, value] of list) {
          const source = english.get(key);
          // Lists (FAQ, banner lines) may differ in length; their own items are checked.
          if (source === undefined) continue;
          const used = placeholders(value);
          // A translation may leave out a name the sentence can't carry naturally (Mongolian
          // case endings), but only where listed here; it can never invent a placeholder.
          if (MAY_OMIT[locale]?.has(key))
            expect(placeholders(source), key).toEqual(expect.arrayContaining(used));
          else expect(used, key).toEqual(placeholders(source));
          expect(richTags(value), key).toEqual(richTags(source));
        }
      });
    });
  }

  it("has every string in each complete language", () => {
    for (const locale of COMPLETE_LOCALES) {
      const own = new Set(leaves(DICTIONARIES[locale]).map(([k]) => k.replace(/\[\d+\].*$/, "")));
      const missing = [...english.keys()]
        .map((k) => k.replace(/\[\d+\].*$/, ""))
        .filter((k) => !own.has(k));
      expect([...new Set(missing)], locale).toEqual([]);
    }
  });

  it("falls back to English for strings a new language hasn't translated yet", () => {
    const draft = defineMessages({ common: { cancel: "취소" }, faq: [] });
    const t = withFallback(en, draft);
    expect(t.common.cancel).toBe("취소");
    expect(t.common.save).toBe(en.common.save);
    expect(t.login.title).toBe(en.login.title);
    expect(t.faq).toEqual([]); // lists are taken whole
  });

  it("answers every FAQ question in every language", () => {
    for (const locale of LOCALES) expect(MESSAGES[locale].faq.length).toBe(en.faq.length);
  });

  it("formats placeholders and plurals in each language", () => {
    expect(format("Hi {name}", { name: "Ada" })).toBe("Hi Ada");
    expect(format("{missing}", {})).toBe("{missing}");
    expect(plural("en", en.quota.canvases, 1)).toBe("1 canvas");
    expect(plural("en", en.quota.canvases, 1200)).toBe("1,200 canvases");
    expect(plural("mn", MESSAGES.mn.quota.canvases, 3)).toContain("3");
  });

  it("explains a bad username in the reader's language", () => {
    expect(usernameProblem("ab")).toBe("At least 3 characters");
    expect(usernameProblem("ab", MESSAGES.mn.username.problems)).toBe(
      format(MESSAGES.mn.username.problems.tooShort, { min: 3 }),
    );
    expect(usernameProblem("anna")).toBeNull();
  });
});

describe("locale paths", () => {
  it("splits the language off a pathname", () => {
    expect(splitLocale("/mn/canvas")).toEqual({ locale: "mn", path: "/canvas" });
    expect(splitLocale("/en")).toEqual({ locale: "en", path: "/" });
    expect(splitLocale("/canvas")).toEqual({ locale: null, path: "/canvas" });
    expect(splitLocale("/english")).toEqual({ locale: null, path: "/english" });
  });

  it("prefixes internal page links only", () => {
    expect(localizePath("/", "mn")).toBe("/mn");
    expect(localizePath("/canvas?view=trash#top", "mn")).toBe("/mn/canvas?view=trash#top");
    expect(localizePath("/en/terms", "mn")).toBe("/en/terms");
    expect(localizePath("/api/projects", "mn")).toBe("/api/projects");
    expect(localizePath("/og/invite?code=x", "mn")).toBe("/og/invite?code=x");
    expect(localizePath("/sitemap.xml", "mn")).toBe("/sitemap.xml");
    expect(localizePath("https://example.com/x", "mn")).toBe("https://example.com/x");
    expect(localizePath("//evil.com", "mn")).toBe("//evil.com");
    expect(localizePath("#faq", "mn")).toBe("#faq");
  });

  it("switches a page to another language", () => {
    expect(switchLocalePath("/en/canvas?view=shared", "mn")).toBe("/mn/canvas?view=shared");
    expect(switchLocalePath("/mn", "en")).toBe("/en");
  });

  it("lists every language's address, English as the default", () => {
    expect(localeAlternates("/login")).toEqual({
      ...Object.fromEntries(LOCALES.map((l) => [l, `/${l}/login`])),
      "x-default": "/en/login",
    });
  });

  it("knows which paths are never prefixed", () => {
    expect(isUnprefixedPath("/api/health")).toBe(true);
    expect(isUnprefixedPath("/robots.txt")).toBe(true);
    expect(isUnprefixedPath("/canvas")).toBe(false);
  });
});

describe("language negotiation", () => {
  it("prefers the remembered choice, then the browser's list, then English", () => {
    expect(pickLocale("mn", "en-US,en;q=0.9")).toBe("mn");
    expect(pickLocale(undefined, "ru;q=0.9, mn-MN;q=0.8, en;q=0.5")).toBe("mn");
    expect(pickLocale("fr", "de-DE")).toBe("en");
    expect(pickLocale(undefined, null)).toBe("en");
  });

  it("orders Accept-Language by weight and drops q=0", () => {
    expect(parseAcceptLanguage("en;q=0.2, mn, ru;q=0")).toEqual(["mn", "en"]);
  });
});

describe("proxy language routing", () => {
  const go = (url: string, headers: Record<string, string> = {}) =>
    proxy(new NextRequest(`http://localhost:3000${url}`, { headers }));

  it("redirects the home page by Accept-Language, and by cookie first", () => {
    expect(go("/", { "accept-language": "mn-MN,mn;q=0.9" }).headers.get("location")).toBe(
      "http://localhost:3000/mn",
    );
    expect(
      go("/", { "accept-language": "mn", cookie: "NEXT_LOCALE=en" }).headers.get("location"),
    ).toBe("http://localhost:3000/en");
  });

  it("keeps old links working: path and query go to the same page in a language", () => {
    const loc = new URL(go("/privacy?from=mail").headers.get("location")!);
    expect(loc.pathname).toBe("/en/privacy");
    expect(loc.search).toBe("?from=mail");
  });

  it("remembers a language that was visited directly", () => {
    expect(go("/mn/login").headers.get("set-cookie")).toMatch(/NEXT_LOCALE=mn/);
    expect(go("/mn/login", { cookie: "NEXT_LOCALE=mn" }).headers.get("set-cookie")).toBeNull();
  });

  it("leaves the API alone", () => {
    expect(go("/api/health").headers.get("location")).toBeNull();
  });
});
