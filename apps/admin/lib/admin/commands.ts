import { z } from "zod";
import { normalizeUsername, usernameProblem } from "@/lib/users/username";

const shared = {
  operationId: z.uuid(),
  targetId: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .transform((s) => s.toLowerCase()),
  confirmation: z.string(),
  reason: z.string().trim().min(10).max(500),
  expectedUpdatedAt: z.iso.datetime(),
};
export const AdminCommand = z
  .discriminatedUnion("action", [
    z
      .object({
        ...shared,
        action: z.literal("profile.update"),
        name: z.string().trim().min(1).max(200).nullable(),
        username: z
          .string()
          .max(32)
          .transform(normalizeUsername)
          .refine((s) => !usernameProblem(s), "Invalid or reserved username")
          .nullable(),
      })
      .strict(),
    z.object({ ...shared, action: z.literal("sessions.revoke") }).strict(),
    z.object({ ...shared, action: z.literal("pro.grant"), endsAt: z.iso.datetime() }).strict(),
    z
      .object({
        ...shared,
        action: z.literal("pro.revoke"),
        subscriptionId: z.string().regex(/^[a-f\d]{24}$/),
      })
      .strict(),
    z
      .object({
        ...shared,
        action: z.literal("room.end"),
        expectedRev: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({
        ...shared,
        action: z.literal("paddle.cancel"),
        subscriptionId: z.string().regex(/^sub_[a-z\d]{26}$/),
        financialConfirmation: z.string(),
      })
      .strict(),
    z
      .object({
        ...shared,
        action: z.literal("paddle.refund"),
        subscriptionId: z.string().regex(/^sub_[a-z\d]{26}$/),
        transactionId: z.string().regex(/^txn_[a-z\d]{26}$/),
        amount: z.string().regex(/^[1-9]\d{0,29}$/),
        currency: z.string().regex(/^[A-Z]{3}$/),
        financialConfirmation: z.string(),
      })
      .strict(),
  ])
  .refine(
    (s) => s.confirmation.toLowerCase() === s.targetId,
    "Type the exact target account ID to confirm",
  );
export type AdminCommandInput = z.infer<typeof AdminCommand>;
export type CommandResult = {
  operationId: string;
  action: AdminCommandInput["action"];
  targetId: string;
  changed: boolean;
  revokedSessions?: number;
  subscriptionId?: string;
  providerState?: string;
};
export const ADMIN_FRESH_SIGNIN_MS = 15 * 60 * 1000;
