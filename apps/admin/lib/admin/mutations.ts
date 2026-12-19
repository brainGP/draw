import "server-only";
import { createHash } from "node:crypto";
import { Types, type ClientSession } from "mongoose";
import { connectAdminDB } from "@admin/lib/db/connect";
import { AdminAudit } from "@admin/models/AdminAudit";
import { Subscription } from "@/models/Subscription";
import { Room } from "@/models/Room";
import { recordSubscription, revokeSubscription } from "@/lib/billing/subscriptions";
import { endRoomInSession } from "@/lib/rooms/service";
import { AdminPaymentOperation } from "@admin/models/AdminPaymentOperation";
import { paymentConfig, sendPaymentIntent } from "./payment-actions";
import { User } from "@/models/User";
import { Session } from "@/models/Session";
import { renameInRooms } from "@/lib/rooms/rename";
import { ApiError } from "@/lib/api/errors";
import { isAdminId } from "./policy";
import { isAdminSessionToken } from "@admin/lib/auth/session-policy";
import { AdminCommand, ADMIN_FRESH_SIGNIN_MS, type CommandResult } from "./commands";

/** Actor/token come from server auth only. External sends never run inside a retrying transaction. */
export async function executeUserCommand(
  actorId: string,
  token: string,
  raw: unknown,
): Promise<CommandResult> {
  const result = await executeTransactionCommand(actorId, token, raw);
  if (result.action === "paddle.cancel" || result.action === "paddle.refund")
    return { ...result, providerState: await sendPaymentIntent(result.operationId) };
  return result;
}

async function executeTransactionCommand(
  actorId: string,
  token: string,
  raw: unknown,
): Promise<CommandResult> {
  if (!isAdminId(actorId) || !isAdminSessionToken(token)) throw ApiError.forbidden();
  const input = AdminCommand.parse(raw);
  const financial = input.action === "paddle.cancel" || input.action === "paddle.refund";
  const config = financial ? paymentConfig() : null;
  if (financial) {
    const expected =
      input.action === "paddle.refund"
        ? `REFUND ${input.transactionId} ${input.currency} ${input.amount}`
        : `CANCEL ${input.subscriptionId}`;
    if (input.financialConfirmation !== expected)
      throw ApiError.badRequest(
        "Financial confirmation does not match the displayed transaction/subscription and amount.",
      );
  }
  const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const m = await connectAdminDB();
  if (
    !(await m.connection.db!.listCollections({ name: "adminaudit" }, { nameOnly: true }).hasNext())
  )
    throw new ApiError(
      503,
      "AUDIT_NOT_READY",
      "Admin audit storage must be provisioned before changes are enabled. Nothing was changed.",
    );
  if (
    financial &&
    !(await m.connection
      .db!.listCollections({ name: "adminpaymentoperations" }, { nameOnly: true })
      .hasNext())
  )
    throw new ApiError(
      503,
      "AUDIT_NOT_READY",
      "Financial operation storage must be provisioned. Nothing was sent.",
    );
  let attempts = 0;
  const replay = (row: {
    actorId: Types.ObjectId;
    requestHash: string;
    result: unknown;
  }): CommandResult => {
    if (String(row.actorId) !== actorId || row.requestHash !== hash)
      throw ApiError.conflict(
        "Operation ID already used for another command. Refresh and try again.",
      );
    return row.result as CommandResult;
  };
  try {
    return await m.connection.transaction(
      async (session: ClientSession) => {
        if (++attempts > 3)
          throw new ApiError(503, "RETRY_LATER", "Concurrent update. Retry the same operation.");
        const now = new Date();
        if (!isAdminId(actorId)) throw ApiError.forbidden();
        const auth = await Session.findOne({ sessionToken: token })
          .session(session)
          .select("userId expires createdAt")
          .lean();
        if (
          !auth ||
          String(auth.userId) !== actorId ||
          !(auth.expires instanceof Date) ||
          auth.expires.getTime() <= now.getTime() ||
          !Number.isFinite(auth.expires.getTime())
        )
          throw ApiError.unauthorized();
        if (
          !(auth.createdAt instanceof Date) ||
          !Number.isFinite(auth.createdAt.getTime()) ||
          auth.createdAt.getTime() > now.getTime() ||
          auth.createdAt.getTime() + ADMIN_FRESH_SIGNIN_MS <= now.getTime()
        )
          throw new ApiError(
            403,
            "REAUTHENTICATE",
            "Sign out of admin and sign in again before making changes (15-minute fresh sign-in required).",
          );
        // A concurrent session revoke conflicts with this write, forcing re-authorization on retry.
        await Session.updateOne(
          { _id: auth._id },
          { $set: { updatedAt: now } },
          { session, timestamps: false },
        );
        const previous = await AdminAudit.findById(input.operationId).session(session).lean();
        if (previous) return replay(previous);
        if (input.action === "room.end") {
          const room = await Room.findById(input.targetId)
            .select("rev status")
            .session(session)
            .lean();
          if (!room) throw ApiError.notFound("Room not found");
          const changed = await endRoomInSession(
            new Types.ObjectId(input.targetId),
            input.expectedRev,
            session,
          );
          const result: CommandResult = {
            operationId: input.operationId,
            targetId: input.targetId,
            action: input.action,
            changed,
          };
          await AdminAudit.create(
            [
              {
                _id: input.operationId,
                actorId: new Types.ObjectId(actorId),
                targetId: room._id,
                action: input.action,
                requestHash: hash,
                reason: input.reason,
                before: { status: room.status, rev: room.rev },
                after: { status: "ended" },
                result,
                createdAt: now,
              },
            ],
            { session },
          );
          return result;
        }
        const target = await User.findById(input.targetId)
          .session(session)
          .select("name username email updatedAt billingDeletionRequested")
          .lean();
        if (!target) throw ApiError.notFound("Account no longer exists.");
        if (
          !(target.updatedAt instanceof Date) ||
          target.updatedAt.toISOString() !== input.expectedUpdatedAt
        )
          throw ApiError.conflict("Account changed since you opened it. Refresh before editing.");
        const before = { name: target.name ?? null, username: target.username ?? null };
        let after = { ...before };
        const result: CommandResult = {
          operationId: input.operationId,
          action: input.action,
          targetId: input.targetId,
          changed: false,
        };
        if (input.action === "profile.update") {
          if (target.billingDeletionRequested)
            throw ApiError.conflict("Account deletion is pending. Profile was not changed.");
          if (before.username && !input.username)
            throw ApiError.badRequest("An existing username cannot be cleared here.");
          after = { name: input.name, username: input.username };
          result.changed = JSON.stringify(before) !== JSON.stringify(after);
          if (result.changed) {
            const update = await User.updateOne(
              { _id: target._id, updatedAt: target.updatedAt },
              { $set: after },
              { session, runValidators: true },
            );
            if (update.matchedCount !== 1)
              throw ApiError.conflict("Account changed. Refresh before editing.");
            const display =
              (after.username ?? after.name ?? target.email.split("@")[0] ?? "Someone")
                .trim()
                .slice(0, 40) || "Someone";
            await renameInRooms(input.targetId, display, session);
          }
        } else if (input.action === "sessions.revoke") {
          const deleted = await Session.deleteMany({ userId: target._id }, { session });
          result.revokedSessions = deleted.deletedCount;
          result.changed = deleted.deletedCount > 0;
        }
        if (input.action === "pro.grant") {
          if (target.billingDeletionRequested)
            throw ApiError.conflict("Account deletion is pending.");
          const endsAt = new Date(input.endsAt);
          if (endsAt <= now) throw ApiError.badRequest("Grant must end in the future.");
          const grant = await recordSubscription(
            {
              userId: target._id,
              plan: "pro_monthly",
              source: "manual",
              status: "active",
              startsAt: now,
              endsAt,
            },
            session,
          );
          if (!grant) throw ApiError.notFound();
          result.subscriptionId = String(grant.subscriptionId);
          result.changed = true;
        } else if (input.action === "pro.revoke") {
          const grant = await Subscription.findById(input.subscriptionId).session(session).lean();
          if (!grant || String(grant.userId) !== input.targetId || grant.source !== "manual")
            throw ApiError.badRequest("Only this account's manual grant can be revoked here.");
          await revokeSubscription(grant._id, session);
          result.subscriptionId = String(grant._id);
          result.changed = grant.status !== "revoked";
        } else if (input.action === "paddle.cancel" || input.action === "paddle.refund") {
          const sub = await Subscription.findOne({
            userId: target._id,
            source: "provider",
            provider: "paddle",
            externalId: input.subscriptionId,
          })
            .session(session)
            .lean();
          if (!sub)
            throw ApiError.notFound("No matching Paddle subscription belongs to this account.");
          await AdminPaymentOperation.create(
            [
              {
                _id: `${config!.environment}:${input.action}:${input.action === "paddle.refund" ? input.transactionId : input.subscriptionId}`,
                operationId: input.operationId,
                userId: target._id,
                environment: config!.environment,
                action: input.action,
                subscriptionId: input.subscriptionId,
                ...(input.action === "paddle.refund"
                  ? {
                      transactionId: input.transactionId,
                      amount: input.amount,
                      currency: input.currency,
                    }
                  : {}),
                reason: input.reason,
                state: "ready",
                createdAt: now,
                updatedAt: now,
              },
            ],
            { session },
          );
          result.changed = true;
          result.providerState = "ready";
        }
        await AdminAudit.create(
          [
            {
              _id: input.operationId,
              actorId: new Types.ObjectId(actorId),
              targetId: target._id,
              action: input.action,
              requestHash: hash,
              reason: input.reason,
              before,
              after: {
                ...after,
                ...(result.subscriptionId ? { subscriptionId: result.subscriptionId } : {}),
                ...(input.action === "pro.grant" ? { endsAt: input.endsAt } : {}),
                ...(financial ? { providerState: "ready" } : {}),
              },
              result,
              createdAt: now,
            },
          ],
          { session },
        );
        return result;
      },
      {
        readConcern: { level: "snapshot" },
        writeConcern: { w: "majority" },
        maxCommitTimeMS: 5000,
      },
    );
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // A duplicate/ambiguous retry is successful only with matching committed audit proof.
    const confirmed = await AdminAudit.findById(input.operationId)
      .lean()
      .catch(() => null);
    if (confirmed) return replay(confirmed);
    if ((error as { code?: number })?.code === 11000)
      throw ApiError.conflict(
        "Username or financial resource already has a committed operation. Check the audit and refresh; no duplicate operation was created.",
      );
    throw error;
  }
}
