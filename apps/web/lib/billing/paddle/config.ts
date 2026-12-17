import "server-only";
import { assertLegalEntity } from "@/lib/site/legal";
import { z } from "zod";
import type { BillingInterval } from "@/lib/billing/plans";

/**
 * Paddle settings (stage C3, step 3), all from the environment and read on use, so a build
 * needs none of them and a missing one fails only the billing routes, naming the variable,
 * never its value. Nothing here is a real key: the owner sets them in `.env.local` and on
 * Vercel (HANDOFF.md, C3).
 *
 * The environment decides everything else: `sandbox` talks to Paddle's test system
 * (sandbox-api.paddle.com, test cards, no real money) and `production` to the live one. Keys
 * and tokens carry their environment in their prefix, and a mismatch is refused, so a
 * sandbox key can't be paired with live prices by mistake.
 */
const ENVIRONMENTS = ["sandbox", "production"] as const;
export type PaddleEnvironment = (typeof ENVIRONMENTS)[number];

const id = (prefix: string, name: string) =>
  z
    .string({ error: `${name} is not set` })
    .trim()
    .regex(new RegExp(`^${prefix}_[a-z\\d]{26}$`), `${name} must be a Paddle ${prefix}_ id`);

const PaddleEnv = z.object({
  PADDLE_ENVIRONMENT: z.enum(ENVIRONMENTS, {
    error: "PADDLE_ENVIRONMENT must be sandbox or production",
  }),
  /** Server-side API key (Paddle > Developer tools > Authentication). Never sent to a browser. */
  PADDLE_API_KEY: z
    .string({ error: "PADDLE_API_KEY is not set" })
    .trim()
    .regex(/^pdl_(sdbx|live)_apikey_\S+$/, "PADDLE_API_KEY must be a Paddle API key"),
  /** The notification destination's secret key, for webhook signatures. */
  PADDLE_WEBHOOK_SECRET: z
    .string({ error: "PADDLE_WEBHOOK_SECRET is not set" })
    .trim()
    .min(16, "PADDLE_WEBHOOK_SECRET looks too short"),
  /** Client-side token for Paddle.js. Public by design: it can only open checkouts. */
  PADDLE_CLIENT_TOKEN: z
    .string({ error: "PADDLE_CLIENT_TOKEN is not set" })
    .trim()
    .regex(/^(test|live)_[A-Za-z0-9]+$/, "PADDLE_CLIENT_TOKEN must be a Paddle client-side token"),
  /** The Pro product; every subscription for it counts as Pro, whichever of its prices. */
  PADDLE_PRO_PRODUCT_ID: id("pro", "PADDLE_PRO_PRODUCT_ID"),
  /** The two prices checkout sells: $5 a month and $48 a year. */
  PADDLE_PRICE_PRO_MONTHLY: id("pri", "PADDLE_PRICE_PRO_MONTHLY"),
  PADDLE_PRICE_PRO_YEARLY: id("pri", "PADDLE_PRICE_PRO_YEARLY"),
});

export type PaddleConfig = {
  environment: PaddleEnvironment;
  apiBase: string;
  apiKey: string;
  webhookSecret: string;
  clientToken: string;
  productId: string;
  prices: Record<BillingInterval, string>;
};

/** A Paddle setting is missing or wrong. Routes answer 503; the message names variables only. */
export class PaddleConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaddleConfigError";
  }
}

/** The full server-side configuration, or a PaddleConfigError. Parsed on every call (cheap). */
export function paddleConfig(env: NodeJS.ProcessEnv = process.env): PaddleConfig {
  const parsed = PaddleEnv.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => i.message);
    throw new PaddleConfigError(`Paddle isn't set up: ${problems.join("; ")}`);
  }
  const e = parsed.data;
  const sandbox = e.PADDLE_ENVIRONMENT === "sandbox";
  if (e.PADDLE_API_KEY.startsWith("pdl_sdbx_") !== sandbox) {
    throw new PaddleConfigError(
      "Paddle isn't set up: PADDLE_API_KEY is for the other environment than PADDLE_ENVIRONMENT",
    );
  }
  if (e.PADDLE_CLIENT_TOKEN.startsWith("test_") !== sandbox) {
    throw new PaddleConfigError(
      "Paddle isn't set up: PADDLE_CLIENT_TOKEN is for the other environment than PADDLE_ENVIRONMENT",
    );
  }
  if (e.PADDLE_PRICE_PRO_MONTHLY === e.PADDLE_PRICE_PRO_YEARLY) {
    throw new PaddleConfigError("Paddle isn't set up: the monthly and yearly prices are the same");
  }
  if (!sandbox) {
    try {
      assertLegalEntity();
    } catch {
      throw new PaddleConfigError("Legal identity is incomplete; live payments are disabled.");
    }
  }
  return {
    environment: e.PADDLE_ENVIRONMENT,
    apiBase: sandbox ? "https://sandbox-api.paddle.com" : "https://api.paddle.com",
    apiKey: e.PADDLE_API_KEY,
    webhookSecret: e.PADDLE_WEBHOOK_SECRET,
    clientToken: e.PADDLE_CLIENT_TOKEN,
    productId: e.PADDLE_PRO_PRODUCT_ID,
    prices: { month: e.PADDLE_PRICE_PRO_MONTHLY, year: e.PADDLE_PRICE_PRO_YEARLY },
  };
}

/** The configuration, or null when Paddle isn't set up (the plan page then sells nothing). */
export function paddleConfigOrNull(env: NodeJS.ProcessEnv = process.env): PaddleConfig | null {
  try {
    return paddleConfig(env);
  } catch (err) {
    if (err instanceof PaddleConfigError) return null;
    throw err;
  }
}

/** What a browser may know: the environment and the public client-side token. */
export type PaddlePublicConfig = { environment: PaddleEnvironment; clientToken: string };

export function paddlePublicConfig(
  env: NodeJS.ProcessEnv = process.env,
): PaddlePublicConfig | null {
  const c = paddleConfigOrNull(env);
  return c && { environment: c.environment, clientToken: c.clientToken };
}
