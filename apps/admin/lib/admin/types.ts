export const ADMIN_SECTIONS = [
  { id: "overview", label: "Overview", description: "A measured view of your platform." },
  { id: "users", label: "Users", description: "Accounts, effective access and deletion holds." },
  { id: "canvases", label: "Canvases", description: "Ownership and canvas lifecycle metadata." },
  {
    id: "rooms",
    label: "Rooms",
    description: "Room status and expiry, without invitation secrets.",
  },
  {
    id: "billing",
    label: "Billing",
    description: "Local subscription records and cancellation follow-up.",
  },
  {
    id: "payments",
    label: "Payments",
    description: "Provider transactions for a selected subscription.",
  },
  {
    id: "refunds",
    label: "Refunds",
    description: "Provider refund and dispute statuses; no money movement.",
  },
  {
    id: "activity",
    label: "Activity",
    description: "Recorded canvas access for a selected account.",
  },
  { id: "services", label: "Services", description: "Read-only Fly.io and Upstash observations." },
  {
    id: "audit",
    label: "Admin actions",
    description: "Committed commands and operator reasons.",
  },
  {
    id: "maintenance",
    label: "Maintenance",
    description: "The last recorded maintenance run and lease.",
  },
  {
    id: "security",
    label: "Security",
    description: "Access boundaries and operational verification gaps.",
  },
] as const;

export type AdminSection = (typeof ADMIN_SECTIONS)[number]["id"];
export type AdminQuery = { section: AdminSection; before?: string; id?: string };
export type AdminMetric = { label: string; value: string; hint: string };
export type AdminRow = {
  id: string;
  label: string;
  values: string[];
  links?: { label: string; href: string }[];
};
export type UserEditor = {
  id: string;
  name: string | null;
  username: string | null;
  updatedAt: string;
};
/** Only explicitly selected display fields cross the server/presentation boundary. */
export type AdminView = {
  section: AdminSection;
  actorId: string;
  observedAt: string;
  columns: string[];
  rows: AdminRow[];
  metrics: AdminMetric[];
  notices: string[];
  next: string | null;
  id?: string;
  editor?: UserEditor;
  roomEditor?: { id: string; updatedAt: string; rev: number };
};

export const ADMIN_PAGE_SIZE = 24;
export const ADMIN_QUERY_TIMEOUT_MS = 2500;
