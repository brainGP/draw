import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Load tests (not part of `npm test`): `npm run test:load` with LOAD_SCENARIO and friends,
 * after `npm run build`. See load/README.md.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["load/**/*.load.ts"],
    testTimeout: 30 * 60_000,
    hookTimeout: 5 * 60_000,
    fileParallelism: false,
  },
});
