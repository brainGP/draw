import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      // `server-only` throws outside React Server Components; tests run in plain Node.
      "server-only": fileURLToPath(new URL("./test/stubs/server-only.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    globalSetup: ["./test/global-setup.ts"],
    include: ["test/**/*.test.ts"],
    // Test-only value for signing list page tokens; never a real secret.
    env: { AUTH_SECRET: "vitest-only-not-a-real-secret-0123456789abcdef" },
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
