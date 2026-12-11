import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { createDrawingStartedNotifier, syncDrawingStarted } from "@/lib/drawing/drawing-started";

const ok = (ts = "2026-12-12T00:00:00.000Z") => vi.fn(async () => ({ drawingStartedAt: ts }));

describe("drawing-started notifier (client)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends once on the first notify, then never again", async () => {
    const send = ok();
    const onStarted = vi.fn();
    const n = createDrawingStartedNotifier({ alreadyStarted: false, send, onStarted });
    n.notify();
    n.notify(); // while sending
    await vi.runAllTimersAsync();
    n.notify(); // after done
    expect(send).toHaveBeenCalledTimes(1);
    expect(onStarted).toHaveBeenCalledWith("2026-12-12T00:00:00.000Z");
    expect(n.state).toBe("done");
  });

  it("does nothing when the server already knows", async () => {
    const send = ok();
    const n = createDrawingStartedNotifier({ alreadyStarted: true, send });
    n.notify();
    await vi.runAllTimersAsync();
    expect(send).not.toHaveBeenCalled();
  });

  it("retries transient failures with backoff until it succeeds (safe: the server is idempotent)", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(0, "NETWORK", "offline"))
      .mockRejectedValueOnce(new ApiError(503, "SERVICE_UNAVAILABLE", "down"))
      .mockResolvedValueOnce({ drawingStartedAt: "t" });
    const n = createDrawingStartedNotifier({ alreadyStarted: false, send, backoffMs: [100, 1000] });
    n.notify();
    await vi.advanceTimersByTimeAsync(0);
    expect(n.state).toBe("waiting-retry");
    n.notify(); // ignored while a retry is scheduled
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(3);
    expect(n.state).toBe("done");
  });

  it("stops on permanent refusals (viewer, removed project, signed out)", async () => {
    for (const status of [401, 403, 404]) {
      const send = vi.fn().mockRejectedValue(new ApiError(status, "X", "no"));
      const n = createDrawingStartedNotifier({ alreadyStarted: false, send });
      n.notify();
      await vi.runAllTimersAsync();
      expect(n.state).toBe("stopped");
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it("dispose cancels a pending retry", async () => {
    const send = vi.fn().mockRejectedValue(new ApiError(500, "INTERNAL", "x"));
    const n = createDrawingStartedNotifier({ alreadyStarted: false, send, backoffMs: [50] });
    n.notify();
    await vi.advanceTimersByTimeAsync(0);
    n.dispose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("syncDrawingStarted wiring", () => {
  function fakePersistence() {
    const cbs = new Set<() => void>();
    return {
      onSaved: (cb: () => void) => (cbs.add(cb), () => cbs.delete(cb)),
      fire: () => cbs.forEach((c) => c()),
    };
  }

  it("notifies only after a confirmed save of a document with artwork", () => {
    const p = fakePersistence();
    let art = false;
    const notify = vi.fn();
    syncDrawingStarted(p, { hasArtwork: () => art }, { notify } as never, { canEdit: true });
    expect(notify).not.toHaveBeenCalled(); // empty canvas: initialization alone isn't drawing
    p.fire();
    expect(notify).not.toHaveBeenCalled();
    art = true;
    p.fire();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("catches up on load when an earlier session saved artwork but never reached the server", () => {
    const notify = vi.fn();
    syncDrawingStarted(fakePersistence(), { hasArtwork: () => true }, { notify } as never, {
      canEdit: true,
    });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("viewers never notify", () => {
    const p = fakePersistence();
    const notify = vi.fn();
    syncDrawingStarted(p, { hasArtwork: () => true }, { notify } as never, { canEdit: false });
    p.fire();
    expect(notify).not.toHaveBeenCalled();
  });
});
