import { ApiError } from "@/lib/api/errors";
import { ADMIN_SECTIONS, type AdminQuery, type AdminSection } from "./types";

export type AdminParams = Record<string, string | string[] | undefined>;

export function parseAdminQuery(params: AdminParams): AdminQuery {
  for (const key of ["section", "before", "id"])
    if (Array.isArray(params[key])) throw ApiError.badRequest("Use each admin filter only once.");
  const section = params.section ?? "overview";
  if (!ADMIN_SECTIONS.some((item) => item.id === section))
    throw ApiError.badRequest("Unknown admin section.");
  const query: AdminQuery = { section: section as AdminSection };
  if (
    params.before &&
    ["activity", "payments", "refunds", "services", "audit"].includes(query.section)
  )
    throw ApiError.badRequest("This observation view does not accept a page cursor.");
  for (const key of ["before", "id"] as const) {
    const value = params[key];
    if (!value) continue;
    if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value))
      throw ApiError.badRequest("Record ID and page cursor must be 24 hexadecimal characters.");
    query[key] = value.toLowerCase();
  }
  return query;
}

export function adminHref(section: AdminSection, options: { before?: string; id?: string } = {}) {
  const params = new URLSearchParams({ section });
  if (options.id) params.set("id", options.id);
  if (options.before) params.set("before", options.before);
  return `/?${params}`;
}
