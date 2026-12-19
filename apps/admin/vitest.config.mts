import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  envDir: false,
  resolve: {
    alias: {
      "@admin": fileURLToPath(new URL("./", import.meta.url)),
      "@": fileURLToPath(new URL("../web/", import.meta.url)),
      "server-only": fileURLToPath(new URL("../web/test/stubs/server-only.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    setupFiles: [],
    globalSetup: [],
    maxWorkers: 1,
  },
});
