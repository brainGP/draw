import { ApiError } from "@/lib/api/errors";

/**
 * F8 client side: tell the server, once, that artwork has been saved on this device.
 *
 * Triggered only by a CONFIRMED local save (LocalPersistence "saved") of a document that holds
 * artwork (at least one op). Sends no artwork: the request has no body. The server treats it as
 * idempotent, so retries are always safe:
 *  - transient failures (network, 5xx, 429) retry with backoff for as long as the page is open;
 *  - permanent answers (401/403/404/400) stop: the user can't draw here or the project is gone;
 *  - if the page closes first, the next open on any device holding the artwork resends
 *    (`syncDrawingStarted` checks on load), so a failure is never silently lost.
 *
 * The meaning stays narrow: "a device saved artwork locally". It never implies the server has
 * the artwork, that it's backed up, or that it's synced.
 */

export type Send = () => Promise<{ drawingStartedAt: string }>;
type Timer = ReturnType<typeof setTimeout>;

export type NotifierOptions = {
  /** The server already knows (the project DTO's drawingStartedAt is set). */
  alreadyStarted: boolean;
  send: Send;
  onStarted?: (drawingStartedAt: string) => void;
  /** Backoff schedule in ms (last value repeats). */
  backoffMs?: readonly number[];
  setTimer?: (fn: () => void, ms: number) => Timer;
  clearTimer?: (t: Timer) => void;
};

export type NotifierState = "idle" | "sending" | "waiting-retry" | "done" | "stopped";

const PERMANENT = new Set([400, 401, 403, 404, 413]);

export function createDrawingStartedNotifier(opts: NotifierOptions) {
  const backoff = opts.backoffMs ?? [2_000, 5_000, 15_000, 30_000, 60_000, 300_000];
  const setTimer = opts.setTimer ?? setTimeout;
  const clearTimer = opts.clearTimer ?? clearTimeout;
  let state: NotifierState = opts.alreadyStarted ? "done" : "idle";
  let attempt = 0;
  let timer: Timer | null = null;
  let disposed = false;

  async function send() {
    state = "sending";
    try {
      const { drawingStartedAt } = await opts.send();
      if (disposed) return;
      state = "done";
      opts.onStarted?.(drawingStartedAt);
    } catch (err) {
      if (disposed) return;
      if (err instanceof ApiError && PERMANENT.has(err.status)) {
        state = "stopped";
        return;
      }
      state = "waiting-retry";
      const delay = backoff[Math.min(attempt, backoff.length - 1)];
      attempt++;
      timer = setTimer(() => {
        timer = null;
        if (!disposed) void send();
      }, delay);
    }
  }

  return {
    /** Call after each confirmed local save of a document that contains artwork. */
    notify() {
      if (disposed || state !== "idle") return;
      void send();
    },
    get state() {
      return state;
    },
    dispose() {
      disposed = true;
      if (timer) clearTimer(timer);
    },
  };
}

export type DrawingStartedNotifier = ReturnType<typeof createDrawingStartedNotifier>;

/** The parts of the engine this needs (kept structural so this module stays engine-agnostic). */
export type SavedSource = { onSaved(cb: () => void): () => void };
export type ArtworkSource = { hasArtwork(): boolean };

/**
 * Wires a notifier to local persistence. Call after the local document has loaded. Viewers
 * never notify (they can't draw; the server would refuse anyway).
 */
export function syncDrawingStarted(
  persistence: SavedSource,
  doc: ArtworkSource,
  notifier: DrawingStartedNotifier,
  { canEdit }: { canEdit: boolean },
): () => void {
  if (!canEdit) return () => {};
  const check = () => {
    if (doc.hasArtwork()) notifier.notify();
  };
  // A previous session may have saved artwork without reaching the server: catch up now.
  check();
  return persistence.onSaved(check);
}
