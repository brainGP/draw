"use client";

import { useEffect, useState } from "react";
import { isTouchFirst } from "./pixel-ratio";

/**
 * WebGL context budget.
 *
 * Browsers keep only so many WebGL contexts alive per page: about 8 on Android Chrome, 16 on
 * desktop Chrome and iOS Safari. Past that, the **oldest** is lost, and the oldest is usually
 * the person's own canvas. A side-by-side room can show up to 15 friends' live previews, each
 * a full renderer with its own context, so previews take a slot from a small pool. A preview
 * without a slot shows the canvas's last saved thumbnail and goes live when a slot frees up
 * (another preview scrolled away or closed). Previews off screen already release theirs
 * (`WhenVisible`), so the slots go to what's on screen.
 */
export const PREVIEW_SLOTS_TOUCH = 5;
export const PREVIEW_SLOTS_DESKTOP = 12;

export function previewSlots(win: Window | undefined = globalThis.window): number {
  return isTouchFirst(win) ? PREVIEW_SLOTS_TOUCH : PREVIEW_SLOTS_DESKTOP;
}

/** First come, first served slots; a release hands the slot to the longest waiter. */
export class SlotPool {
  private held = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(readonly limit: number) {}

  get inUse() {
    return this.held;
  }

  /** Calls `onGrant` now or once a slot frees. Returns the release (or cancel) function. */
  acquire(onGrant: () => void): () => void {
    let state: "waiting" | "held" | "done" = "waiting";
    const grant = () => {
      state = "held";
      this.held++;
      onGrant();
    };
    if (this.held < this.limit) grant();
    else this.waiting.push(grant);
    return () => {
      if (state === "done") return;
      if (state === "waiting") {
        const i = this.waiting.indexOf(grant);
        if (i >= 0) this.waiting.splice(i, 1);
      } else {
        this.held--;
        this.waiting.shift()?.();
      }
      state = "done";
    };
  }
}

let pool: SlotPool | null = null;
function previewPool() {
  return (pool ??= new SlotPool(previewSlots()));
}

/** True while this preview holds a live slot. `enabled` false: always live (no budget). */
export function useLiveSlot(enabled: boolean): boolean {
  const [granted, setGranted] = useState(!enabled);
  useEffect(() => {
    if (!enabled) return;
    const release = previewPool().acquire(() => setGranted(true));
    return () => {
      release();
      setGranted(false);
    };
  }, [enabled]);
  return !enabled || granted;
}

/* ------------------------------------------------------------- telemetry */

let contexts = 0;

/** Counts a live WebGL renderer on the page; call the result when it's destroyed. */
export function trackGlContext(): () => void {
  contexts++;
  let done = false;
  return () => {
    if (!done) contexts--;
    done = true;
  };
}

/** WebGL renderers alive on the page now (drawing canvas + live previews). */
export function activeGlContexts() {
  return contexts;
}
