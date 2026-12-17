import "server-only";
import { randomUUID } from "node:crypto";
import { trusted, Types } from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { connectDB } from "@/lib/db/connect";
import { gateOwner } from "@/lib/billing/gate";
import type { BillingInterval } from "@/lib/billing/plans";
import { Subscription } from "@/models/Subscription";
import { User } from "@/models/User";
import {
  cancelPaddleSubscription,
  cancelPaddleTransaction,
  createCheckoutTransaction,
  getPaddleTransaction,
} from "./api";
import { paddleConfigOrNull, type PaddleConfig } from "./config";

type Intent = {
  token: string;
  interval: BillingInterval;
  environment: string;
  transactionId?: string | null;
};
const busy = () =>
  new ApiError(
    409,
    "BILLING_PENDING",
    "A payment is pending. Retry the same checkout or contact support; don't buy again.",
  );

/** One reservation per user document, shared by all server instances. No provider I/O in a transaction. */
export async function checkoutForUser(
  config: PaddleConfig,
  userId: string,
  interval: BillingInterval,
) {
  const m = await connectDB();
  const id = new Types.ObjectId(userId);
  const token = randomUUID();
  const intent = await m.connection.transaction(async (session) => {
    if (!(await gateOwner(id, session))) throw ApiError.notFound();
    const user = await User.findById(id).session(session).lean();
    if (user!.billingDeletionRequested) throw ApiError.conflict("Account deletion is in progress.");
    // A revoked/expired local row is not proof that recurring provider charges stopped.
    if (
      await Subscription.exists({
        userId: id,
        provider: "paddle",
        providerCanceledAt: trusted({ $not: { $type: "date" } }),
      }).session(session)
    ) {
      throw ApiError.conflict("Manage or cancel your existing subscription before buying again.");
    }
    if (user!.billingCheckout) return user!.billingCheckout as Intent;
    const next = { token, interval, environment: config.environment, transactionId: null };
    await User.updateOne({ _id: id }, { $set: { billingCheckout: next } }, { session });
    return next;
  });
  if (intent.environment !== config.environment) throw busy();
  if (intent.token !== token) {
    if (!intent.transactionId) throw busy(); // Ambiguous creation never expires into another charge.
    const txn = await getPaddleTransaction(config, intent.transactionId);
    if (txn.status === "draft" || txn.status === "ready") {
      if (intent.interval === interval) return txn.id;
      // Changing the price cannot leave an older payable checkout open in another tab.
      await cancelPaddleTransaction(config, txn.id);
    } else if (txn.status !== "canceled") {
      throw busy();
    }
    if (txn.status === "canceled" || intent.interval !== interval) {
      await User.updateOne(
        { _id: id, "billingCheckout.token": intent.token },
        { $set: { billingCheckout: null } },
      );
    }
    throw new ApiError(
      409,
      "BILLING_CHECKOUT_CANCELED",
      "The previous checkout was canceled. Choose your plan again to start a new checkout.",
    );
  }
  const transactionId = await createCheckoutTransaction(config, userId, interval, token);
  const saved = await User.updateOne(
    { _id: id, "billingCheckout.token": token },
    { $set: { "billingCheckout.transactionId": transactionId } },
  );
  if (!saved.matchedCount) throw busy();
  return transactionId;
}

/** Verified, irreversible provider cancellation proof; entitlement status is a separate concern. */
export async function finishPaddleCancellation(config: PaddleConfig, subscriptionId: string) {
  if (
    await Subscription.exists({
      provider: "paddle",
      externalId: subscriptionId,
      providerCanceledAt: trusted({ $type: "date" }),
    })
  ) {
    await Subscription.updateOne(
      { provider: "paddle", externalId: subscriptionId },
      { $set: { providerCancellationPending: false } },
    );
    return;
  }
  await cancelPaddleSubscription(config, subscriptionId);
  await Subscription.updateOne(
    { provider: "paddle", externalId: subscriptionId },
    {
      $set: { providerCanceledAt: new Date(), providerCancellationPending: false },
    },
  );
}

/**
 * Start before deleting any artwork. A durable fence blocks new purchases across retries.
 * Provider failures preserve login and artwork. An in-flight/unknown payment blocks deletion.
 */
export async function prepareAccountBillingDeletion(userId: Types.ObjectId) {
  const m = await connectDB();
  const intent = await m.connection.transaction(async (session) => {
    if (!(await gateOwner(userId, session))) return null;
    const user = await User.findById(userId).session(session).lean();
    await User.updateOne(
      { _id: userId },
      { $set: { billingDeletionRequested: true } },
      { session },
    );
    return user!.billingCheckout as Intent | null;
  });
  const rows = await Subscription.find({
    userId,
    provider: "paddle",
    providerCanceledAt: trusted({ $not: { $type: "date" } }),
  })
    .select({ externalId: 1 })
    .lean();
  if (!intent && !rows.length) return;
  const config = paddleConfigOrNull();
  if (!config)
    throw new ApiError(
      503,
      "BILLING_PENDING",
      "Billing must be available before deleting this account.",
    );
  if (intent) {
    if (intent.environment !== config.environment || !intent.transactionId) throw busy();
    const txn = await getPaddleTransaction(config, intent.transactionId);
    if (["draft", "ready", "billed"].includes(txn.status)) {
      await cancelPaddleTransaction(config, txn.id);
    } else if (txn.status === "completed" && txn.subscriptionId) {
      await finishPaddleCancellation(config, txn.subscriptionId);
    } else if (txn.status !== "canceled") {
      throw busy();
    }
    await User.updateOne(
      { _id: userId, "billingCheckout.token": intent.token },
      { $set: { billingCheckout: null } },
    );
  }
  for (const row of rows) await finishPaddleCancellation(config, row.externalId!);
}

/** The final deletion transaction rechecks records created by concurrently arriving webhooks. */
export async function assertBillingDeletionReady(
  userId: Types.ObjectId,
  session: import("mongoose").ClientSession,
) {
  const user = await User.findById(userId).session(session).lean();
  if (
    user?.billingCheckout ||
    (await Subscription.exists({
      userId,
      provider: "paddle",
      providerCanceledAt: trusted({ $not: { $type: "date" } }),
    }).session(session))
  ) {
    throw busy();
  }
}

/** Bounded maintenance retry of the cancellation outbox; failures rotate behind other entries. */
export async function retryPaddleCancellations(deadline: number, batch: number): Promise<number> {
  const config = paddleConfigOrNull();
  const rows = await Subscription.find({ provider: "paddle", providerCancellationPending: true })
    .sort({ updatedAt: 1, _id: 1 })
    .limit(batch)
    .select({ externalId: 1 })
    .lean();
  let errors = 0;
  for (const row of rows) {
    if (Date.now() >= deadline) break;
    try {
      if (!config) throw new Error("Billing not configured");
      await finishPaddleCancellation(config, row.externalId!);
    } catch {
      errors++;
      await Subscription.updateOne({ _id: row._id }, { $currentDate: { updatedAt: true } });
    }
  }
  return errors;
}

/** Recover a lost create response from a signed transaction event, never create a replacement. */
export async function recoverCheckoutTransaction(raw: unknown) {
  const t = raw as {
    id?: unknown;
    custom_data?: { userId?: unknown; checkoutId?: unknown };
  } | null;
  if (
    !t ||
    typeof t.id !== "string" ||
    !/^txn_[a-z\d]{26}$/.test(t.id) ||
    typeof t.custom_data?.userId !== "string" ||
    !/^[a-f\d]{24}$/i.test(t.custom_data.userId) ||
    typeof t.custom_data.checkoutId !== "string"
  )
    return;
  await User.updateOne(
    {
      _id: new Types.ObjectId(t.custom_data.userId),
      "billingCheckout.token": t.custom_data.checkoutId,
      "billingCheckout.transactionId": null,
    },
    { $set: { "billingCheckout.transactionId": t.id } },
  );
}
