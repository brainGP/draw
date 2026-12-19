import { mergeConfig } from "vitest/config";
import base from "./vitest.config.mts";
const config = mergeConfig(base, {
  test: { include: ["test/**/*.integration.ts"], testTimeout: 30000, hookTimeout: 60000 },
});
// Vite merges array options; do not accidentally include the service-free suite here.
config.test!.include = ["test/**/*.integration.ts"];
export default config;
