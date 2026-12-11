import { rmSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import type { MongoMemoryReplSet } from "mongodb-memory-server";
import { STATE_FILE } from "./global-setup";

export default async function globalTeardown() {
  const state = (globalThis as Record<string, unknown>).__E2E__ as
    { rs: MongoMemoryReplSet; server: ChildProcess } | undefined;
  state?.server.kill("SIGTERM");
  await state?.rs.stop();
  rmSync(STATE_FILE, { force: true });
}
