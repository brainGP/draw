import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Under `next dev` (NODE_ENV=development) yjs deep-freezes decoded values, and freezing the
 * Uint8Array `samples` of a stroke record throws, so the server refused every canvas update.
 * instrumentation.ts fixes that; this runs yjs the way the dev server does, in a child
 * process, with and without it.
 */
const instrumentation = path.join(__dirname, "..", "instrumentation.ts");
const script = (withShim: boolean) => `
  ${withShim ? `const { register } = await import(${JSON.stringify(instrumentation)}); register();` : ""}
  const Y = await import("yjs");
  try {
    const doc = new Y.Doc();
    let update;
    doc.on("update", (x) => (update = x));
    doc.getArray("ops").push([{ id: "o1", by: "u1", k: "stroke", samples: new Uint8Array([1, 2, 3]) }]);
    Y.decodeUpdate(update);
    Y.mergeUpdates([update, update]);
    console.log("ok");
  } catch (e) {
    console.log("fail: " + e.message);
  }
`;
const run = (withShim: boolean) =>
  execFileSync(
    process.execPath,
    [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--input-type=module",
      "-e",
      script(withShim),
    ],
    {
      env: { ...process.env, NODE_ENV: "development", NEXT_RUNTIME: "nodejs" },
      cwd: path.join(__dirname, ".."),
      encoding: "utf8",
    },
  ).trim();

describe("yjs under a development server", () => {
  it("can't read stroke updates without the fix (the original bug)", () => {
    expect(run(false)).toMatch(/^fail: Cannot freeze array buffer views/);
  });
  it("reads them with instrumentation.ts", () => {
    expect(run(true)).toBe("ok");
  });
});
