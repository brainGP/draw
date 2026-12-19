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
export type AdminRow = { id: string; label: string; values: string[] };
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
};

export const ADMIN_PAGE_SIZE = 24;
export const ADMIN_QUERY_TIMEOUT_MS = 2500;
