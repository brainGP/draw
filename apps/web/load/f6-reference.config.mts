/** Read committed baseline code into the test transform only; never checkout/edit source.
 * Run from apps/web: vitest run --config load/f6-reference.config.mts load/f6-audit.load.ts
 * This optional reference is not part of application or normal test configuration.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mergeConfig } from "vitest/config";
import config from "./vitest.config";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const reference = "50605b957e5e817d30a1b8b8601ccba3e5a00bd9";
const paths = [
  "apps/web/lib/sync/codec.ts",
  "apps/web/lib/sync/canvas-store.ts",
  "apps/web/lib/drawing/canvas-sync.ts",
  "packages/engine/src/doc/store.ts",
];

export default mergeConfig(config, {
  test: { cache: false, env: { F6_REFERENCE: reference } },
  plugins: [
    {
      name: "F6-read-only-baseline",
      enforce: "pre",
      transform(_source: string, id: string) {
        const path = paths.find((p) => id.split("?")[0] === root + p);
        if (!path) return;
        console.info("[F6_BASELINE_TRANSFORM]", path);
        return {
          code: execFileSync("git", ["show", `${reference}:${path}`], {
            cwd: root,
            encoding: "utf8",
          }),
          map: null,
        };
      },
    },
  ],
});
