"use client";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import type { UserEditor } from "@admin/lib/admin/types";

/** Explicit audited commands, never a generic model editor or client-side authorization. */
export function UserActions({ user, roomRev }: { user: UserEditor; roomRev?: number }) {
  const [locked, setLocked] = useState(false);
  return (
    <section className="space-y-4 rounded-card bg-paper p-5" aria-labelledby="user-actions">
      <h2 id="user-actions" className="font-display text-xl font-bold">
        {roomRev !== undefined ? "Manage this room" : "Manage this account"}
      </h2>
      <p className="text-sm text-dim">
        Target ID: <span className="font-mono select-all">{user.id}</span>. Changes require a fresh
        admin sign-in within 15 minutes and a recorded reason. Email, administrator roles and
        artwork cannot be edited here. Financial actions need a separate typed confirmation and
        dedicated provider permissions.
      </p>
      {(roomRev !== undefined
        ? (["room.end"] as const)
        : ([
            "profile.update",
            "sessions.revoke",
            "pro.grant",
            "pro.revoke",
            "paddle.cancel",
            "paddle.refund",
          ] as const)
      ).map((action) => (
        <ActionForm
          key={`${action}-${user.id}-${user.updatedAt}`}
          user={user}
          action={action}
          roomRev={roomRev}
          locked={locked}
          onSuccess={() => setLocked(true)}
        />
      ))}
    </section>
  );
}

function providerNote(state: unknown): string {
  if (state === "held")
    return "Checks failed before anything was sent to Paddle (amount, 30-day window, owner or an existing adjustment). This record stays closed; check the transaction in Paddle before acting there.";
  if (state === "submitted") return "Submitted is not approval: Paddle can still reject it.";
  if (state === "confirmed") return "Paddle confirmed the cancellation at period end.";
  return "The request may have reached Paddle. Reconcile in Paddle; do not create another refund or cancellation.";
}

function ActionForm({
  user,
  action,
  roomRev,
  locked,
  onSuccess,
}: {
  user: UserEditor;
  action:
    | "profile.update"
    | "sessions.revoke"
    | "pro.grant"
    | "pro.revoke"
    | "paddle.cancel"
    | "paddle.refund"
    | "room.end";
  roomRev?: number;
  locked: boolean;
  onSuccess: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState(false);
  const request = useRef<{ contents: string; id: string } | null>(null);
  const edit = action === "profile.update";
  const prefix = action;
  const title = {
    "profile.update": "Edit profile",
    "sessions.revoke": "Revoke existing sessions",
    "pro.grant": "Grant time-limited Pro",
    "pro.revoke": "Revoke a manual Pro grant",
    "room.end": "End room for everyone",
    "paddle.cancel": "Cancel Paddle renewal",
    "paddle.refund": "Request full Paddle refund",
  }[action];
  const financial = action.startsWith("paddle.");
  const extraFields =
    action === "pro.grant"
      ? [{ name: "endsAt", label: "Grant end (UTC ISO, e.g. 2027-01-01T00:00:00.000Z)" }]
      : action === "pro.revoke"
        ? [{ name: "subscriptionId", label: "Manual grant record ID (from Billing)" }]
        : financial
          ? [
              { name: "subscriptionId", label: "Paddle subscription ID (sub_)" },
              ...(action === "paddle.refund"
                ? [
                    { name: "transactionId", label: "Completed transaction ID (txn_)" },
                    { name: "amount", label: "Full total in minor units (integer)" },
                    { name: "currency", label: "Currency (e.g. USD)" },
                  ]
                : []),
              {
                name: "financialConfirmation",
                label:
                  action === "paddle.refund"
                    ? "Separately type: REFUND txn_… USD minor_amount"
                    : "Separately type: CANCEL sub_…",
              },
            ]
          : [];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || success || locked) return;
    const values = new FormData(event.currentTarget);
    const command = {
      action,
      targetId: user.id,
      expectedUpdatedAt: user.updatedAt,
      reason: String(values.get("reason") ?? ""),
      confirmation: String(values.get("confirmation") ?? ""),
      ...(roomRev !== undefined ? { expectedRev: roomRev } : {}),
      ...Object.fromEntries(
        extraFields.map((field) => [field.name, String(values.get(field.name) ?? "").trim()]),
      ),
      ...(edit
        ? {
            name: String(values.get("name") ?? "").trim() || null,
            username: String(values.get("username") ?? "").trim() || null,
          }
        : {}),
    };
    const contents = JSON.stringify(command);
    if (!request.current || request.current.contents !== contents)
      request.current = { contents, id: crypto.randomUUID() };
    setPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/admin/actions", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...command, operationId: request.current.id }),
      });
      const data = await response.json();
      if (!response.ok) {
        setMessage(
          data?.error?.message ?? "Change was not confirmed. Retry without changing the form.",
        );
        return;
      }
      setSuccess(true);
      onSuccess();
      setMessage(
        financial
          ? `Provider operation: ${data.providerState ?? "unconfirmed"}. ${providerNote(data.providerState)} Local access follows verified webhooks. Reload before another command.`
          : action === "sessions.revoke"
            ? `Revoked ${data.revokedSessions ?? 0} existing sessions. New sign-ins are still allowed; existing realtime connections may take time to recheck access.`
            : `${title}: confirmed.${data.subscriptionId ? ` Grant record: ${data.subscriptionId}.` : ""} Reload before another change.`,
      );
    } catch {
      setMessage(
        "Connection interrupted. Keep this form unchanged and retry: the same operation ID prevents duplicate execution.",
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <form onSubmit={submit} aria-label={title} className="space-y-3 rounded-panel bg-daylight p-4">
      <h3 className="font-semibold">{title}</h3>
      {action === "sessions.revoke" && (
        <p className="text-sm text-dim">
          Signs this account out of current web and admin sessions. This does not ban the account or
          stop a new login. Revoking your own account ends your admin session too.
        </p>
      )}
      {financial && (
        <p className="text-sm text-dim">
          Cancellation stops renewal at the current period end. Full refund requires a completed
          payment within 30 days. Refund approval and subscription cancellation are reconciled by
          the existing verified webhook/outbox. Writes are disabled until configured; this panel
          never bypasses that gate.
        </p>
      )}
      {action === "pro.revoke" && (
        <p className="text-sm text-dim">
          Revokes only the specified manual grant. Other grants and paid subscriptions remain
          effective.
        </p>
      )}
      {action === "room.end" && (
        <p className="text-sm text-dim">
          Ends this unexpired room for all participants, preserving artwork and applying the normal
          game results/permissions.
        </p>
      )}
      {extraFields.map((field) => (
        <div key={field.name}>
          <Label htmlFor={`${prefix}-${field.name}`}>{field.label}</Label>
          <Input
            id={`${prefix}-${field.name}`}
            name={field.name}
            required
            maxLength={200}
            disabled={pending || success || locked}
            autoComplete="off"
          />
        </div>
      ))}
      {edit && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="profile.update-name">Display name</Label>
            <Input
              id="profile.update-name"
              name="name"
              defaultValue={user.name ?? ""}
              maxLength={200}
              disabled={pending || success || locked}
            />
          </div>
          <div>
            <Label htmlFor="profile.update-username">Username</Label>
            <Input
              id="profile.update-username"
              name="username"
              defaultValue={user.username ?? ""}
              maxLength={20}
              disabled={pending || success || locked}
            />
          </div>
        </div>
      )}
      <div>
        <Label htmlFor={`${prefix}-reason`}>Reason (10–500 characters)</Label>
        <Input
          id={`${prefix}-reason`}
          name="reason"
          minLength={10}
          maxLength={500}
          required
          disabled={pending || success || locked}
        />
      </div>
      <div>
        <Label htmlFor={`${prefix}-confirmation`}>Type the target ID to confirm</Label>
        <Input
          id={`${prefix}-confirmation`}
          name="confirmation"
          required
          minLength={24}
          maxLength={24}
          autoComplete="off"
          disabled={pending || success || locked}
        />
      </div>
      <Button
        type="submit"
        variant={edit ? "primary" : "danger"}
        disabled={pending || success || locked}
      >
        {pending ? "Confirming…" : edit ? "Save profile" : title}
      </Button>
      {message && (
        <p role={success ? "status" : "alert"} className="text-sm">
          {message}
        </p>
      )}
      {success && (
        <Button variant="secondary" onClick={() => window.location.reload()}>
          Reload record
        </Button>
      )}
    </form>
  );
}
