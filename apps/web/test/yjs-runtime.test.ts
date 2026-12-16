import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createDocStore, createInspectionDoc, inspectDocument } from "@drawtogether/engine";
import nextConfig from "../next.config";

describe("shared Yjs runtime", () => {
  it("uses native Node resolution across production server bundles", () => {
    // Without this, SSR and route handlers can embed distinct constructors even
    // when npm has deduplicated the physical dependency. Browser bundles are separate.
    expect(nextConfig.serverExternalPackages).toContain("yjs");
  });

  it("shares document and container constructors across the app and engine", () => {
    const store = createDocStore();
    const inspected = createInspectionDoc();
    try {
      store.initialize(
        {
          width: 100,
          height: 80,
          background: { color: 0xffffff, transparent: false },
          createdAt: 0,
        },
        { name: "Layer 1", createdBy: "u1" },
      );
      expect(store.doc).toBeInstanceOf(Y.Doc);
      expect(inspected).toBeInstanceOf(Y.Doc);
      Y.applyUpdate(inspected, store.encodeDiff());
      expect(inspected.getMap("layers")).toBeInstanceOf(Y.Map);
      expect(inspected.getArray("layerOrder")).toBeInstanceOf(Y.Array);
      expect(inspectDocument(inspected)).toMatchObject({ status: "valid", layers: 1 });
    } finally {
      store.destroy();
      inspected.destroy();
    }
  });
});
