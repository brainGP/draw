"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, Copy, ExternalLink, X } from "lucide-react";
import {
  detectInAppBrowser,
  iosVersion,
  manualSteps,
  openInBrowserHref,
} from "@/lib/site/in-app-browser";

const DISMISSED = "dt-in-app-dismissed";
const noop = () => () => {};
const readUa = () => navigator.userAgent;
/** Still here this long after the tap: the app swallowed the hand-off. */
const HANDOFF_WAIT_MS = 1200;

/**
 * Shown only inside in-app browsers (Instagram, Facebook, TikTok…): Google won't sign in
 * there and drawing is limited, so it offers to continue in Safari or Chrome.
 *
 * The automatic hand-off (`x-safari-https://`, `intent://`) is tried first, but apps may
 * swallow it: Instagram and Facebook on iOS do, without any error. When the page is still
 * showing a moment later, the sheet switches to the steps for doing it by hand, with the
 * link already copied.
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
  const [manual, setManual] = useState(false);
  const [trying, setTrying] = useState(false);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);

  const inApp = ua ? detectInAppBrowser(ua) : null;
  if (!inApp || dismissedAtLoad || hidden) return null;

  const browser =
    inApp.os === "ios" ? "Safari" : inApp.os === "android" ? "Chrome" : "your browser";
  // x-safari-https needs iOS 17; older iPhones go straight to the steps.
  const ios = iosVersion(ua);
  const href =
    inApp.os === "ios" && ios !== null && ios < 17
      ? null
      : openInBrowserHref(window.location.href, inApp.os);
  const steps = manualSteps(inApp);
  const showSteps = manual || !href;

  const copy = async (quiet = false) => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      if (!quiet)
        window.prompt("Copy this link and open it in your browser:", window.location.href);
    }
  };
  const close = () => {
    cancel.current?.();
    sessionStorage.setItem(DISMISSED, "1");
    setHidden(true);
  };
  const handOff = () => {
    if (!href) return;
    cancel.current?.();
    let left = false;
    const away = () => {
      if (document.visibilityState === "hidden") left = true;
    };
    const gone = () => (left = true);
    document.addEventListener("visibilitychange", away);
    window.addEventListener("pagehide", gone);
    const timer = setTimeout(() => {
      cleanup();
      setTrying(false);
      if (!left) setManual(true);
    }, HANDOFF_WAIT_MS);
    const cleanup = () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", away);
      window.removeEventListener("pagehide", gone);
      cancel.current = null;
    };
    cancel.current = cleanup;
    setTrying(true);
    // Copy while the tap still counts as a gesture, so the link is ready if we need the steps.
    void copy(true);
    try {
      window.location.href = href;
    } catch {
      /* the app refused it outright: the timer shows the steps */
    }
  };

  return (
    <div
      role="dialog"
      aria-label={`Open in ${browser}`}
      data-testid="open-in-browser"
      data-mode={showSteps ? "steps" : "handoff"}
      className="fixed inset-x-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-[60] animate-[sheet-in_260ms_cubic-bezier(.2,.9,.3,1)] rounded-card bg-midnight p-5 text-paper"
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
      {!showSteps ? (
        <p className="mt-1 text-sm text-paper/75">
          {inApp.app}&apos;s browser can&apos;t sign in with Google, and drawing doesn&apos;t work
          well in it.
        </p>
      ) : (
        <>
          <p className="mt-1 text-sm text-paper/75" role="status">
            {manual
              ? `${inApp.app} didn't let us switch for you. It takes two taps:`
              : `${inApp.app}'s browser can't sign in with Google. It takes two taps:`}
          </p>
          <ol className="mt-3 space-y-2 text-[15px]" data-testid="open-in-browser-steps">
            <li className="flex items-center gap-3">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-sunshine text-sm font-bold text-midnight">
                1
              </span>
              <span>
                Tap <strong>{steps.menu}</strong>
              </span>
            </li>
            <li className="flex items-center gap-3">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-sunshine text-sm font-bold text-midnight">
                2
              </span>
              <span>
                Choose <strong>{steps.item}</strong>
              </span>
            </li>
          </ol>
        </>
      )}
      <div className="mt-4 flex gap-2">
        {href && !showSteps && (
          <button
            type="button"
            onClick={handOff}
            disabled={trying}
            data-testid="open-in-browser-go"
            className="flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-sunshine font-semibold text-midnight transition-transform active:scale-[0.97] disabled:opacity-70"
          >
            <ExternalLink size={17} aria-hidden /> {trying ? "Opening…" : `Open in ${browser}`}
          </button>
        )}
        <button
          type="button"
          onClick={() => void copy()}
          className={`flex h-12 items-center justify-center gap-2 rounded-full px-5 font-semibold transition-transform active:scale-[0.97] ${
            href && !showSteps ? "bg-paper/15" : "flex-1 bg-paper/15"
          }`}
        >
          {copied ? <Check size={17} aria-hidden /> : <Copy size={17} aria-hidden />}
          {copied ? "Link copied" : "Copy link"}
        </button>
      </div>
      {!showSteps ? (
        <p className="mt-3 text-xs text-paper/60">
          If nothing happens, tap {steps.menu} and choose “{steps.item}”.
        </p>
      ) : (
        <p className="mt-3 text-xs text-paper/60">
          Or paste the link into {browser}&apos;s address bar.
        </p>
      )}
    </div>
  );
}
