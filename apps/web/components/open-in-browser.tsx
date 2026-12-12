"use client";

import { useState, useSyncExternalStore } from "react";
import { Check, Copy, ExternalLink, X } from "lucide-react";
import { detectInAppBrowser, openInBrowserHref } from "@/lib/site/in-app-browser";

const DISMISSED = "dt-in-app-dismissed";
const noop = () => () => {};
const readUa = () => navigator.userAgent;

/**
 * Shown only inside in-app browsers (Instagram, Facebook, TikTok…): Google won't sign in
 * there and drawing is limited, so it offers to continue in Safari or Chrome.
 */
export function OpenInBrowser() {
  const ua = useSyncExternalStore(noop, readUa, () => "");
  const dismissedAtLoad = useSyncExternalStore(
    noop,
    () => sessionStorage.getItem(DISMISSED) === "1",
    () => true,
  );
  const [hidden, setHidden] = useState(false);
  const [copied, setCopied] = useState(false);
  const inApp = ua ? detectInAppBrowser(ua) : null;
  if (!inApp || dismissedAtLoad || hidden) return null;

  const browser =
    inApp.os === "ios" ? "Safari" : inApp.os === "android" ? "Chrome" : "your browser";
  const href = openInBrowserHref(window.location.href, inApp.os);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      window.prompt("Copy this link and open it in your browser:", window.location.href);
    }
  };
  const close = () => {
    sessionStorage.setItem(DISMISSED, "1");
    setHidden(true);
  };

  return (
    <div
      role="dialog"
      aria-label={`Open in ${browser}`}
      data-testid="open-in-browser"
      className="fixed inset-x-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-[60] animate-[sheet-in_260ms_cubic-bezier(.2,.9,.3,1)] rounded-[28px] bg-midnight p-5 text-paper"
    >
      <button
        type="button"
        onClick={close}
        aria-label="Not now"
        className="absolute top-3 right-3 rounded-full p-2 text-paper/70 transition-transform active:scale-90"
      >
        <X size={18} />
      </button>
      <p className="pr-8 font-display text-xl font-bold tracking-tight">
        Open in {browser} to draw
      </p>
      <p className="mt-1 text-sm text-paper/75">
        {inApp.app}&apos;s browser can&apos;t sign in with Google, and drawing doesn&apos;t work
        well in it.
      </p>
      <div className="mt-4 flex gap-2">
        {href && (
          <a
            href={href}
            className="flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-sunshine font-semibold text-midnight transition-transform active:scale-[0.97]"
          >
            <ExternalLink size={17} aria-hidden /> Open in {browser}
          </a>
        )}
        <button
          type="button"
          onClick={copy}
          className={`flex h-12 items-center justify-center gap-2 rounded-full bg-paper/15 px-5 font-semibold transition-transform active:scale-[0.97] ${href ? "" : "flex-1"}`}
        >
          {copied ? <Check size={17} aria-hidden /> : <Copy size={17} aria-hidden />}
          {copied ? "Copied" : "Copy link"}
        </button>
      </div>
      <p className="mt-3 text-xs text-paper/60">
        If nothing happens, tap ••• at the top and choose “Open in{" "}
        {inApp.os === "ios" ? "external browser" : "browser"}”.
      </p>
    </div>
  );
}
