import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docDbName, LocalPersistence } from "../src/doc/persistence";

// Real IndexedDB behaviour (save, reload, restore) is tested in browsers:
// apps/web/e2e/engine-doc.spec.ts on Chromium, Firefox and WebKit.
describe("local persistence without IndexedDB", () => {
  it("uses a per-project database name", () => {
    expect(docDbName("665f00000000000000000001")).toBe("dt-doc:665f00000000000000000001");
  });

  it("reports memory-only when a database open hangs (blocked)", async () => {
    const hanging = { open: () => ({}) } as unknown as IDBFactory;
    const p = new LocalPersistence(new Y.Doc(), "p3", { indexedDB: hanging, openTimeoutMs: 50 });
    expect(await p.loaded).toBe("memory-only");
  });

  it("reports memory-only, never 'saved', when IndexedDB is unavailable", async () => {
    const p = new LocalPersistence(new Y.Doc(), "p1", { indexedDB: null });
    expect(await p.loaded).toBe("memory-only");
    expect(p.status).toBe("memory-only");
    expect(await p.flush()).toBe(false);
    expect(p.status).toBe("memory-only");
  });

  it("falls back to memory-only when opening the database fails", async () => {
    const failing = {
      open() {
        const req: Partial<IDBOpenDBRequest> & { error: DOMException } = {
          error: new DOMException("denied", "SecurityError"),
        };
        setTimeout(() =>
          (req as { onerror?: (e: unknown) => void }).onerror?.({
            target: req,
            preventDefault() {},
          }),
        );
        return req;
      },
    } as unknown as IDBFactory;
    const p = new LocalPersistence(new Y.Doc(), "p2", { indexedDB: failing, openTimeoutMs: 500 });
    expect(await p.loaded).toBe("memory-only");
    expect(p.status).toBe("memory-only");
  });
});
