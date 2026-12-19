import "server-only";
import { trusted, Types } from "mongoose";
import { connectAdminDB } from "@admin/lib/db/connect";
import { entitlementsFor } from "@/lib/billing/entitlements";
import { User } from "@/models/User";
import { Project } from "@/models/Project";
import { Room } from "@/models/Room";
import { Subscription } from "@/models/Subscription";
import { Job } from "@/models/Job";
import { ProjectOpen } from "@/models/ProjectOpen";
import { addFinance } from "./finance";
import { addInfrastructure } from "./infrastructure";
import { adminHref } from "./query";
import { AdminPaymentOperation } from "@admin/models/AdminPaymentOperation";
import { AdminAudit } from "@admin/models/AdminAudit";
import { requireAdmin } from "./access";
import { adminReadLimiter } from "./rate-limit";
import { adminDate, countLabel, maskEmail, roomExpiry } from "./display";
import { parseAdminQuery, type AdminParams } from "./query";
import { ADMIN_PAGE_SIZE, ADMIN_QUERY_TIMEOUT_MS, type AdminView } from "./types";

/**
 * Read-only control plane. Authorize before parsing or querying any administrative data.
 * No artwork or business writes. Optional fixed-origin provider GETs return explicit DTOs.
 */
export async function getAdminView(params: AdminParams): Promise<AdminView> {
  const actor = await requireAdmin();
  adminReadLimiter.check(actor.id);
  const query = parseAdminQuery(params);
  const now = new Date();
  const view: AdminView = {
    section: query.section,
    actorId: actor.id,
    observedAt: now.toISOString(),
    columns: [],
    rows: [],
    metrics: [],
    notices: [],
    next: null,
    id: query.id,
  };
  if (query.section === "services") {
    await addInfrastructure(view);
    return view;
  }
  if (["activity", "payments", "refunds"].includes(query.section) && !query.id) {
    view.notices = [
      query.section === "activity"
        ? "Select Activity on a user record, or enter the account ID below. This view shows recorded canvas opens, not a complete security audit log."
        : "Select Payments or Refunds on a local billing record, or enter its record ID below. Provider reads are scoped to that subscription.",
    ];
    return view;
  }
  if (query.section === "security") {
    view.metrics = [
      {
        label: "Access",
        value: "ID allowlist",
        hint: "Database session checked on every request.",
      },
      {
        label: "Permissions",
        value: "Scoped actions",
        hint: "Profile/session commands require fresh sign-in, confirmation and an atomic audit record.",
      },
      {
        label: "Private data",
        value: "Minimized",
        hint: "Emails masked; artwork and credentials excluded.",
      },
      {
        label: "Live services",
        value: "Not probed",
        hint: "This page does not test production connectivity.",
      },
    ];
    view.notices = [
      "Only admin-issued sessions are accepted. Public-site sessions are refused even for an allowlisted account. The server enforces an absolute eight-hour session lifetime.",
      "Read requests have a per-instance runaway-client limit. Distributed rate limiting and edge access policy still require operational configuration.",
      "Admin access uses existing Auth.js authentication. Application-level MFA / step-up authentication is not implemented; use an identity-provider MFA policy before granting access.",
      "No account impersonation, role editor or artwork deletion is enabled. Audited commands require fresh admin sign-in and typed confirmation. Changing a user ID allowlist requires server configuration access.",
      "Committed profile/session commands have a durable audit trail. Ordinary page reads and provider observations are not access-audited; arrange protected access logging separately.",
      "F6 production resource budgets and deployed Redis / Fly.io / Vercel health are not verified by this dashboard.",
    ];
    return view;
  }
  await connectAdminDB();
  if (query.section === "audit") {
    const rows = await AdminAudit.find(query.id ? { targetId: new Types.ObjectId(query.id) } : {})
      .select("_id actorId targetId action reason createdAt")
      .sort({ createdAt: -1, _id: -1 })
      .limit(25)
      .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS)
      .lean();
    const financial = rows.filter((row) => row.action.startsWith("paddle.")).map((row) => row._id);
    const operations = financial.length
      ? await AdminPaymentOperation.find({ operationId: trusted({ $in: financial }) })
          .select("operationId state providerId updatedAt")
          .limit(25)
          .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS)
          .lean()
      : [];
    const states = new Map(
      operations.map((row) => [
        row.operationId,
        `${row.state}${row.providerId ? ` / ${row.providerId}` : ""}`,
      ]),
    );
    view.columns = [
      "Action",
      "Operator ID",
      "Target ID",
      "Committed (UTC)",
      "Reason",
      "Provider operation",
    ];
    view.rows = rows.map((row) => ({
      id: row._id,
      label: row.action,
      values: [
        String(row.actorId),
        String(row.targetId),
        adminDate(row.createdAt),
        typeof row.reason === "string" ? row.reason.slice(0, 500) : "Not recorded",
        row.action.startsWith("paddle.")
          ? (states.get(row._id) ?? "Unconfirmed - reconcile before retry")
          : "Not applicable",
      ],
    }));
    view.notices = [
      "Latest 25 committed admin commands. Failed/rejected attempts are not reported as successful changes. Financial rows record intent, not payment success; submitted can still be pending or rejected in Paddle. Held means checks failed before anything was sent to Paddle. Sending/uncertain means a request may have reached Paddle: reconcile manually and never resend. Page-read audit logging is separate. Audit retention is not automatically truncated.",
    ];
    return view;
  }
  if (query.section === "activity") {
    const rows = await ProjectOpen.find({ userId: new Types.ObjectId(query.id) })
      .select("_id userId projectId openedAt")
      .sort({ openedAt: -1, projectId: -1 })
      .limit(25)
      .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS)
      .lean();
    view.columns = ["Activity record", "Account ID", "Canvas ID", "Last opened (UTC)"];
    view.rows = rows.map((row) => ({
      id: String(row._id),
      label: "Canvas opened",
      values: [String(row.userId), String(row.projectId), adminDate(row.openedAt)],
    }));
    view.notices = [
      "Latest 25 last-open records for this account, using the existing per-user index. Repeated opens replace the same record; records expire after the existing retention period. This is not a complete event timeline, login history or proof of current access. Artwork is never loaded.",
    ];
    return view;
  }
  if (query.section === "payments" || query.section === "refunds") {
    const subscription = await Subscription.findById(query.id)
      .select("_id provider externalId source")
      .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS)
      .lean();
    if (
      !subscription ||
      subscription.source !== "provider" ||
      subscription.provider !== "paddle" ||
      !subscription.externalId
    ) {
      view.notices = [
        "No Paddle subscription is bound to this local record. No provider request was sent.",
      ];
      return view;
    }
    await addFinance(view, subscription.externalId);
    return view;
  }
  if (query.section === "overview") {
    const counts = await Promise.all([
      User.estimatedDocumentCount().maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
      Project.estimatedDocumentCount().maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
      Room.estimatedDocumentCount().maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
      Subscription.estimatedDocumentCount().maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
    ]);
    view.metrics = [
      "Account records",
      "Canvas records",
      "Room records",
      "Subscription records",
    ].map((label, i) => ({
      label,
      value: countLabel(counts[i]),
      hint: "Estimated collection total, including retained records.",
    }));
    view.notices = [
      "These approximate totals are not active users, live connections, paid customers or revenue. TTL deletion can lag behind expiry. Counts are independent reads, not one transactional snapshot.",
      "Use the sections below to investigate individual records. Live infrastructure health and storage capacity are not measured here.",
    ];
    return view;
  }
  if (query.section === "maintenance") {
    const job = await Job.findById("maintenance")
      .select("_id leaseUntil lastRunAt lastResult")
      .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS)
      .lean();
    const leaseKnown = job?.leaseUntil instanceof Date && Number.isFinite(job.leaseUntil.getTime());
    view.metrics = [
      {
        label: "Last recorded run",
        value: adminDate(job?.lastRunAt),
        hint: "A recorded result does not prove the next cron will run.",
      },
      {
        label: "Lease",
        value: !leaseKnown ? "Not recorded" : job!.leaseUntil > now ? "Held" : "Not held",
        hint: `Lease expiry: ${adminDate(job?.leaseUntil)}`,
      },
    ];
    const result = job?.lastResult;
    const fields = [
      "emptyCanvasesDeleted",
      "canvasesClosed",
      "roomCanvasesPacked",
      "soloCanvasesPacked",
      "bytesSaved",
      "trashDeleted",
      "remindersSent",
      "emailsSent",
      "errors",
      "ms",
    ];
    view.columns = ["Counter", "Last recorded value"];
    if (result && typeof result === "object") {
      view.rows = fields.map((key) => ({
        id: key,
        label: key,
        values: [countLabel(Object.hasOwn(result, key) ? result[key] : undefined)],
      }));
    }
    view.notices = [
      "No scheduler or service probe is performed. The maintenance route remains protected by CRON_SECRET; the admin cannot trigger it here.",
      "Unknown or absent results are shown as not recorded. Raw job payloads and error strings are never exposed.",
    ];
    return view;
  }
  // Both filters are validated scalars. trusted marks only this server-built $lt operator.
  const filter = query.id
    ? { _id: new Types.ObjectId(query.id) }
    : query.before
      ? { _id: trusted({ $lt: new Types.ObjectId(query.before) }) }
      : {};
  const options = { _id: -1 as const };
  const page = <T extends { _id: unknown }>(rows: T[]) => {
    if (rows.length > ADMIN_PAGE_SIZE && !query.id)
      view.next = String(rows[ADMIN_PAGE_SIZE - 1]._id);
    return rows.slice(0, ADMIN_PAGE_SIZE);
  };
  if (query.section === "users") {
    const rows = await User.find(filter)
      .select(
        "_id name username email createdAt updatedAt projectCount billing billingDeletionRequested",
      )
      .sort(options)
      .limit(ADMIN_PAGE_SIZE + 1)
      .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS)
      .lean();
    view.columns = [
      "Account / record ID",
      "Email",
      "Effective plan",
      "Owned active canvases",
      "Created (UTC)",
      "Deletion hold",
    ];
    view.rows = page(rows).map((row) => ({
      id: String(row._id),
      label: row.username ? `@${row.username}` : "Unnamed account",
      links: [
        { label: "Activity", href: adminHref("activity", { id: String(row._id) }) },
        { label: "Manage", href: adminHref("users", { id: String(row._id) }) },
        { label: "Admin actions", href: adminHref("audit", { id: String(row._id) }) },
      ],
      values: [
        maskEmail(row.email),
        entitlementsFor(row.billing, now).pro ? "Pro" : "Free",
        countLabel(row.projectCount),
        adminDate(row.createdAt),
        row.billingDeletionRequested ? "Yes" : "No",
      ],
    }));
    if (
      query.id &&
      rows[0] &&
      rows[0].updatedAt instanceof Date &&
      Number.isFinite(rows[0].updatedAt.getTime())
    ) {
      const row = rows[0];
      view.editor = {
        id: String(row._id),
        name: row.name ?? null,
        username: row.username ?? null,
        updatedAt: row.updatedAt.toISOString(),
      };
    }
  } else if (query.section === "canvases") {
    const rows = await Project.find(filter)
      .select(
        "_id name ownerId canvasWidth canvasHeight roomId deletedAt archivedAt canvasEpoch updatedAt",
      )
      .sort(options)
      .limit(ADMIN_PAGE_SIZE + 1)
      .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS)
      .lean();
    view.columns = [
      "Canvas / record ID",
      "Owner ID",
      "Size",
      "Kind",
      "Lifecycle",
      "Last metadata update (UTC)",
    ];
    view.rows = page(rows).map((row) => ({
      id: String(row._id),
      label: row.name,
      values: [
        String(row.ownerId),
        `${row.canvasWidth} × ${row.canvasHeight}`,
        row.roomId ? "Room canvas" : "Solo canvas",
        row.deletedAt ? "In trash" : row.archivedAt ? "Archived" : "Active",
        adminDate(row.updatedAt),
      ],
    }));
    view.notices = [
      "Metadata only. Artwork, thumbnails, history and checkpoint recovery bytes are never loaded or modified. Metadata timestamps do not prove durable artwork is present.",
    ];
  } else if (query.section === "rooms") {
    const rows = await Room.find(filter)
      .select("_id name hostId mode status expiresAt updatedAt rev")
      .sort(options)
      .limit(ADMIN_PAGE_SIZE + 1)
      .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS)
      .lean();
    view.columns = [
      "Room / record ID",
      "Host ID",
      "Mode",
      "Stored status",
      "Expiry",
      "Expires (UTC)",
    ];
    view.rows = page(rows).map((row) => ({
      id: String(row._id),
      label: row.name,
      links: [{ label: "Manage", href: adminHref("rooms", { id: String(row._id) }) }],
      values: [
        String(row.hostId),
        row.mode,
        row.status,
        roomExpiry(row.expiresAt, now),
        adminDate(row.expiresAt),
      ],
    }));
    view.notices = [
      "Stored room status is not connection presence. Expired rows may remain until MongoDB TTL cleanup. Invitation codes, passcodes, participants and game answers are excluded.",
    ];
    if (
      query.id &&
      rows[0] &&
      rows[0].updatedAt instanceof Date &&
      Number.isFinite(rows[0].updatedAt.getTime()) &&
      Number.isSafeInteger(rows[0].rev)
    )
      view.roomEditor = {
        id: String(rows[0]._id),
        updatedAt: rows[0].updatedAt.toISOString(),
        rev: rows[0].rev,
      };
  } else {
    const rows = await Subscription.find(filter)
      .select(
        "_id userId plan status source provider externalId startsAt endsAt providerEventAt updatedAt providerCancellationPending providerCanceledAt",
      )
      .sort(options)
      .limit(ADMIN_PAGE_SIZE + 1)
      .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS)
      .lean();
    view.columns = [
      "Subscription / record ID",
      "Account ID",
      "Paddle subscription",
      "Local status",
      "Source",
      "Ends (UTC)",
      "Cancellation follow-up",
      "Provider event (UTC)",
      "Local update (UTC)",
    ];
    view.rows = page(rows).map((row) => ({
      id: String(row._id),
      label: row.plan,
      links:
        row.source === "provider"
          ? [
              { label: "Manage account", href: adminHref("users", { id: String(row.userId) }) },
              { label: "Payments", href: adminHref("payments", { id: String(row._id) }) },
              { label: "Refunds", href: adminHref("refunds", { id: String(row._id) }) },
            ]
          : [{ label: "Manage account", href: adminHref("users", { id: String(row.userId) }) }],
      values: [
        String(row.userId),
        row.source === "provider" &&
        row.provider === "paddle" &&
        typeof row.externalId === "string" &&
        /^sub_[a-z\d]{26}$/.test(row.externalId)
          ? row.externalId
          : "Not applicable",
        row.status,
        row.source,
        adminDate(row.endsAt),
        row.providerCancellationPending
          ? "Pending provider confirmation"
          : row.providerCanceledAt
            ? "Cancellation recorded"
            : "None recorded",
        adminDate(row.providerEventAt),
        adminDate(row.updatedAt),
      ],
    }));
    view.notices = [
      "Local subscription evidence only: no Paddle API is called. An active row is not proof of a successful payment or current Pro entitlement. Refunds, cancellations, checkout and manual grants remain in their existing trusted services.",
    ];
  }
  return view;
}
