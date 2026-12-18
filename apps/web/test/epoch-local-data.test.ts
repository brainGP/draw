import { afterEach, expect, it, vi } from "vitest";
import { deleteLocalDrawing } from "@/lib/drawing/local-data";

afterEach(() => vi.unstubAllGlobals());

it("explicit permanent purge removes only this canvas's legacy and generation databases", async () => {
  const deleted: string[] = [];
  vi.stubGlobal("indexedDB", {
    databases: async () =>
      [
        "dt-doc:p",
        "dt-doc:p:epoch:1",
        "dt-doc:p:epoch:2",
        "dt-doc:p-other:epoch:1",
        "dt-doc:p:epoch:1-extra",
        "dt-blobs",
      ].map((name) => ({ name })),
    deleteDatabase: (name: string) => {
      deleted.push(name);
      const req = {} as IDBOpenDBRequest;
      queueMicrotask(() => req.onsuccess?.({} as Event));
      return req;
    },
  });
  expect(await deleteLocalDrawing("p")).toBe(true);
  expect(deleted).toEqual(["dt-doc:p", "dt-doc:p:epoch:1", "dt-doc:p:epoch:2"]);
});

it("does not claim complete generation cleanup when the browser cannot enumerate databases", async () => {
  const deleted: string[] = [];
  vi.stubGlobal("indexedDB", {
    deleteDatabase: (name: string) => {
      deleted.push(name);
      const req = {} as IDBOpenDBRequest;
      queueMicrotask(() => req.onsuccess?.({} as Event));
      return req;
    },
  });
  expect(await deleteLocalDrawing("p")).toBe(false);
  expect(deleted).toEqual(["dt-doc:p"]);
});
