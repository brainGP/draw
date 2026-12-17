/** Sandbox-only preflight. Reads ONLY .env.local; never falls back to process env or .env. */
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export class SandboxCheckError extends Error {}

export function sandboxSettings(text) {
  const env = parseEnv(text);
  const checks = {
    PADDLE_ENVIRONMENT: env.PADDLE_ENVIRONMENT === "sandbox",
    PADDLE_API_KEY: /^pdl_sdbx_apikey_\S+$/.test(env.PADDLE_API_KEY ?? ""),
    PADDLE_CLIENT_TOKEN: /^test_[A-Za-z0-9]+$/.test(env.PADDLE_CLIENT_TOKEN ?? ""),
    PADDLE_WEBHOOK_SECRET: (env.PADDLE_WEBHOOK_SECRET?.length ?? 0) >= 16,
    PADDLE_PRO_PRODUCT_ID: /^pro_[a-z\d]{26}$/.test(env.PADDLE_PRO_PRODUCT_ID ?? ""),
    PADDLE_PRICE_PRO_MONTHLY: /^pri_[a-z\d]{26}$/.test(env.PADDLE_PRICE_PRO_MONTHLY ?? ""),
    PADDLE_PRICE_PRO_YEARLY: /^pri_[a-z\d]{26}$/.test(env.PADDLE_PRICE_PRO_YEARLY ?? ""),
  };
  const invalid = Object.keys(checks).filter((key) => !checks[key]);
  if (invalid.length)
    throw new SandboxCheckError(`Sandbox configuration missing/invalid: ${invalid.join(", ")}`);
  if (env.PADDLE_PRICE_PRO_MONTHLY === env.PADDLE_PRICE_PRO_YEARLY) {
    throw new SandboxCheckError("Sandbox monthly and yearly price IDs must differ");
  }
  return Object.fromEntries(Object.keys(checks).map((key) => [key, env[key]]));
}

export async function sandboxReadProbe(env, request = fetch) {
  if (
    env.PADDLE_ENVIRONMENT !== "sandbox" ||
    !/^pdl_sdbx_apikey_\S+$/.test(env.PADDLE_API_KEY ?? "")
  ) {
    throw new SandboxCheckError("Sandbox-only credentials required");
  }
  // Fixed host: no URL argument or environment override can send credentials to live Paddle.
  for (const entity of ["transactions", "subscriptions"]) {
    const res = await request(`https://sandbox-api.paddle.com/${entity}?per_page=1`, {
      headers: { Authorization: `Bearer ${env.PADDLE_API_KEY}`, "Paddle-Version": "1" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!res.ok) throw new SandboxCheckError(`Sandbox ${entity} read: HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.data))
      throw new SandboxCheckError(`Sandbox ${entity}: unexpected response`);
    console.log(`PASS sandbox ${entity} read`); // Never print entities, links, headers or keys.
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== "--read") || args.length > 1)
    throw new SandboxCheckError("Usage: node scripts/paddle-sandbox-check.mjs [--read]");
  let text;
  try {
    text = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
  } catch {
    throw new SandboxCheckError(
      "apps/web/.env.local is missing/unreadable; no environment fallback is allowed",
    );
  }
  const env = sandboxSettings(text);
  console.log("PASS sandbox-only local configuration (values hidden)");
  if (args.includes("--read")) await sandboxReadProbe(env);
  else
    console.log(
      "No network requests made. --read checks read permissions only; writes and E2E remain unverified.",
    );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    // Do not print raw HTTP/parser errors: they can contain credentials or response data.
    console.error(
      err instanceof SandboxCheckError
        ? `BLOCKED: ${err.message}`
        : "BLOCKED: sandbox parsing/network preflight failed. No values printed.",
    );
    process.exitCode = 1;
  });
}
