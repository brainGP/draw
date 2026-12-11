import { defineConfig } from "vitest/config";

// Engine unit tests run in Node: pure logic only. Anything that needs a real GPU is
// tested in a browser through Playwright (apps/web/e2e/engine).
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
