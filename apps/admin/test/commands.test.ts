import { describe, expect, it } from "vitest";
import { AdminCommand } from "../lib/admin/commands";
const id = "a".repeat(24);
const command = {
  action: "profile.update",
  operationId: "00000000-0000-4000-8000-000000000001",
  targetId: id,
  confirmation: id,
  expectedUpdatedAt: "2026-12-19T00:00:00.000Z",
  reason: "Owner requested a profile correction",
  name: "Artist",
  username: "artist_one",
};
describe("strict admin command contracts", () => {
  it("accepts explicit profile/session commands and canonicalizes usernames", () => {
    expect(AdminCommand.parse({ ...command, username: "@Artist.One" })).toMatchObject({
      username: "artist.one",
    });
    const { name, username, ...revoke } = command;
    void name;
    void username;
    expect(AdminCommand.parse({ ...revoke, action: "sessions.revoke" }).action).toBe(
      "sessions.revoke",
    );
  });
  it("rejects mass assignment, money movement and role changes", () => {
    for (const extra of [
      { email: "other@example.com" },
      { billing: { plan: "pro_yearly" } },
      { actorId: id },
      { admin: true },
    ])
      expect(AdminCommand.safeParse({ ...command, ...extra }).success).toBe(false);
    for (const action of ["refund", "user.delete", "grant", "room.end"])
      expect(AdminCommand.safeParse({ ...command, action }).success).toBe(false);
  });
  it("requires a version, reason, exact target confirmation and safe username", () => {
    for (const patch of [
      { expectedUpdatedAt: "bad" },
      { reason: "" },
      { confirmation: "yes" },
      { username: "admin" },
      { username: "invalid..name" },
      { operationId: "not-a-uuid" },
      { targetId: '{"$ne":null}' },
    ])
      expect(AdminCommand.safeParse({ ...command, ...patch }).success).toBe(false);
  });
});

it("requires action-specific fields without permitting unrelated keys", () => {
  const base = {
    operationId: command.operationId,
    targetId: id,
    confirmation: id,
    expectedUpdatedAt: command.expectedUpdatedAt,
    reason: command.reason,
  };
  for (const action of ["pro.grant", "pro.revoke", "room.end", "paddle.cancel", "paddle.refund"])
    expect(AdminCommand.safeParse({ ...base, action }).success).toBe(false);
  const valid = [
    { action: "pro.grant", endsAt: "2027-01-01T00:00:00.000Z" },
    { action: "pro.revoke", subscriptionId: "b".repeat(24) },
    { action: "room.end", expectedRev: 3 },
    {
      action: "paddle.cancel",
      subscriptionId: "sub_" + "a".repeat(26),
      financialConfirmation: "CANCEL sub_" + "a".repeat(26),
    },
    {
      action: "paddle.refund",
      subscriptionId: "sub_" + "a".repeat(26),
      transactionId: "txn_" + "b".repeat(26),
      amount: "500",
      currency: "USD",
      financialConfirmation: "REFUND txn_" + "b".repeat(26) + " USD 500",
    },
  ];
  for (const fields of valid) {
    expect(AdminCommand.safeParse({ ...base, ...fields }).success).toBe(true);
    expect(
      AdminCommand.safeParse({ ...base, ...fields, billing: { plan: "pro_yearly" } }).success,
    ).toBe(false);
  }
  expect(AdminCommand.safeParse({ ...base, ...valid[4], amount: "5.00" }).success).toBe(false);
});
