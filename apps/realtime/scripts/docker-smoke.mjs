/** Root-context image smoke test; only a local Docker socket and disposable fixture containers. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import { signTicket } from "../src/ticket.ts";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../..", import.meta.url));
const suffix = randomBytes(6).toString("hex");
const image = `drawtogether-realtime:smoke-${suffix}`;
const redis = `dt-smoke-redis-${suffix}`;
const app = `dt-smoke-app-${suffix}`;
const secret = randomBytes(32).toString("hex");
const origin = "http://localhost:3211";
let socket;
const containers = [];
const localSocket = [homedir() + "/.docker/run/docker.sock", "/var/run/docker.sock"].find(
  existsSync,
);
async function docker(args) {
  if (!localSocket)
    throw new Error(
      "No local Docker socket. Install/start a local engine; remote Docker contexts are not used.",
    );
  const env = { ...process.env, REALTIME_TICKET_SECRET: secret };
  for (const key of ["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH"])
    delete env[key];
  return exec("docker", ["--host", `unix://${localSocket}`, ...args], {
    cwd: root,
    maxBuffer: 16 * 1024 * 1024,
    env,
  });
}
async function main() {
  await docker(["version"]);
  console.log("Building realtime image from repository root with its lockfile");
  await docker(["build", "--file", "apps/realtime/Dockerfile", "--tag", image, "."]);
  console.log(`PASS docker build: ${image}`);
  containers.push(redis);
  await docker([
    "run",
    "--detach",
    "--name",
    redis,
    "--publish",
    "127.0.0.1::8080",
    "--tmpfs",
    "/data",
    "redis:7.4-alpine",
    "redis-server",
    "--save",
    "",
    "--appendonly",
    "no",
  ]);
  // Share only this fixture's network namespace: plaintext Redis is genuinely loopback.
  containers.push(app);
  await docker([
    "run",
    "--detach",
    "--name",
    app,
    "--network",
    `container:${redis}`,
    "--env",
    "REDIS_URL=redis://127.0.0.1:6379",
    "--env",
    "REDIS_PREFIX=smoke:",
    "--env",
    "REALTIME_TICKET_SECRET",
    "--env",
    `ALLOWED_ORIGINS=${origin}`,
    "--env",
    "PORT=8080",
    image,
  ]);
  const { stdout } = await docker(["port", redis, "8080/tcp"]);
  const match = /^127\.0\.0\.1:(\d+)\s*$/.exec(stdout.trim());
  if (!match) throw new Error("Expected loopback-only published port");
  const base = `127.0.0.1:${match[1]}`;
  let healthy = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const res = await fetch(`http://${base}/healthz`, { signal: AbortSignal.timeout(1_000) });
      if (res.ok && (await res.json()).ok === true) {
        healthy = true;
        break;
      }
    } catch {
      /* wait for Redis/app */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!healthy) throw new Error("Container health/Redis readiness failed");
  console.log("PASS container /healthz (Redis ready)");
  const room = randomBytes(12).toString("hex");
  socket = new WebSocket(
    `ws://${base}/rooms/${room}`,
    ["dt.v1", `t.${signTicket(secret, room, randomBytes(12).toString("hex"))}`],
    { origin },
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WebSocket hello timed out")), 10_000);
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    socket.once("message", (raw) => {
      clearTimeout(timer);
      try {
        if (JSON.parse(raw.toString()).t !== "hello") throw new Error("Expected hello");
        resolve();
      } catch {
        reject(new Error("Unexpected WebSocket message"));
      }
    });
  });
  console.log("PASS authenticated container WebSocket hello");
}
main()
  .catch(() => {
    console.error(
      "BLOCKED/FAIL: local Docker build/runtime smoke could not complete. Check Docker CLI/engine, registry access and container health. No secrets printed.",
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    socket?.terminate();
    // Only the random fixture names created by this invocation; never prune shared Docker data.
    for (const name of containers.reverse())
      await docker(["rm", "--force", "--volumes", name]).catch(() => {});
  });
