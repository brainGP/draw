import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** Explicit service-free scope: never imports standard web global setup. */
export default defineConfig({
  envDir: false,
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      "server-only": fileURLToPath(new URL("./test/stubs/server-only.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    setupFiles: [],
    globalSetup: [],
    include: [
      "test/payment-admission.test.ts",
      "test/payment-boundary.test.ts",
      "test/payment-api-security.test.ts",
    ],
    maxWorkers: 1,
  },
});
