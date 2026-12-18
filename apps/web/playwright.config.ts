import { defineConfig, devices } from "@playwright/test";

/**
 * Browser E2E against the PRODUCTION build (`npm run build` first) and an isolated
 * in-memory MongoDB replica set started by global-setup. Never touches Atlas.
 */
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: [["list"]],
  outputDir: "./test-results",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3211",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // Engine checks and the cross-device workspace checks on the other browser engines
    // (Playwright-managed builds; `npx playwright install webkit firefox` once).
    {
      name: "firefox",
      testMatch: /(engine-(probe|doc|render|draw|m4)|strokes-stress|cross-device)\.spec\.ts/,
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "webkit",
      testMatch: /(engine-(probe|doc|render|draw|m4)|strokes-stress|cross-device)\.spec\.ts/,
      use: { ...devices["Desktop Safari"] },
    },
    // Phone and tablet emulation (screen size, touch, user agent). Not a real device: Apple
    // Pencil, S Pen and real frame timing still need a try on the hardware.
    {
      name: "iphone",
      testMatch: /cross-device\.spec\.ts/,
      use: { ...devices["iPhone 15"] },
    },
    {
      name: "ipad",
      testMatch: /cross-device\.spec\.ts/,
      use: { ...devices["iPad Pro 11"] },
    },
    {
      name: "galaxy-tab",
      testMatch: /cross-device\.spec\.ts/,
      use: { ...devices["Galaxy Tab S9"] },
    },
  ],
});
