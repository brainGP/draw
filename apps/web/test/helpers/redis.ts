import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

/**
 * A throw-away Redis for tests: a real `redis-server` on a random local port, no
 * persistence, its own temp folder. Never a shared or remote Redis.
 *
 * Needs the redis-server binary (brew install redis / apt install redis-server), or
 * REDIS_SERVER_BIN pointing at it.
 */
export type TestRedis = {
  url: string;
  port: number;
  /** The redis-server process (0 while stopped). */
  readonly pid: number;
  /** Stops the server (an outage); `start()` brings it back on the same port. */
  stop(): Promise<void>;
  start(): Promise<void>;
  /** Stops it for good and removes its folder. */
  dispose(): Promise<void>;
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

function ping(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect(port, "127.0.0.1");
    sock.setTimeout(300);
    sock.once("connect", () => sock.write("PING\r\n"));
    sock.once("data", (d) => {
      sock.destroy();
      resolve(d.toString().startsWith("+PONG"));
    });
    sock.once("error", () => resolve(false));
    sock.once("timeout", () => {
      sock.destroy();
      resolve(false);
    });
  });
}

export async function startTestRedis(): Promise<TestRedis> {
  const bin = process.env.REDIS_SERVER_BIN ?? "redis-server";
  const port = await freePort();
  const dir = mkdtempSync(path.join(os.tmpdir(), "dt-redis-"));
  let proc: ChildProcess | null = null;

  const start = async () => {
    const p = spawn(
      bin,
      [
        "--port",
        String(port),
        "--bind",
        "127.0.0.1",
        "--save",
        "",
        "--appendonly",
        "no",
        "--dir",
        dir,
      ],
      { stdio: "ignore" },
    );
    proc = p;
    const failed = new Promise<never>((_, reject) =>
      p.once("error", (err) =>
        reject(
          new Error(
            `Can't start ${bin} (${(err as NodeJS.ErrnoException).code}). ` +
              "Install Redis (brew install redis) or set REDIS_SERVER_BIN.",
          ),
        ),
      ),
    );
    const up = (async () => {
      for (let i = 0; i < 100; i++) {
        if (await ping(port)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error("redis-server did not start");
    })();
    await Promise.race([up, failed]);
  };

  const stop = async () => {
    const p = proc;
    proc = null;
    if (!p || p.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      p.once("exit", () => resolve());
      p.kill("SIGKILL");
    });
  };

  await start();
  return {
    url: `redis://127.0.0.1:${port}`,
    port,
    get pid() {
      return (proc as ChildProcess | null)?.pid ?? 0;
    },
    stop,
    start,
    async dispose() {
      await stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
