import { rmSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import type { MongoMemoryReplSet } from "mongodb-memory-server";
import type { TestRedis } from "../test/helpers/redis";
import { STATE_FILE } from "./global-setup";

export default async function globalTeardown() {
  const state = (globalThis as Record<string, unknown>).__E2E__ as
    | {
        rs: MongoMemoryReplSet;
        server: ChildProcess;
        redis: TestRedis;
        realtime: ChildProcess | null;
      }
    | undefined;
  state?.server.kill("SIGTERM");
  state?.realtime?.kill("SIGTERM");
  await state?.rs.stop();
  await state?.redis.dispose();
  rmSync(STATE_FILE, { force: true });
}
