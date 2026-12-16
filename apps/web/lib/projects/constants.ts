/** Project limits and presets shared by client, API and database layers. */

import { FREE_LIMITS } from "@/lib/billing/plans";

/** Free plan canvas limit. Pro allows more: enforce with the owner's plan (lib/billing). */
export const MAX_PROJECTS_PER_USER = FREE_LIMITS.projects;
/**
 * Collaborators on one canvas (Free plan). Today only rooms add collaborators, and a room
 * holds at most 16 people, so no canvas gets near this. The Pro allowance (lib/billing/plans)
 * needs a sharing feature that adds people through the owner gate; until then this stays
 * the schema's hard cap.
 */
export const MAX_COLLABORATORS = FREE_LIMITS.collaborators;

/**
 * Days a deleted canvas stays in "Recently deleted". The daily maintenance job deletes it for
 * good once this has passed (lib/maintenance/run.ts), so it is kept *at least* this long.
 */
export const TRASH_KEEP_DAYS = 30;

export const CANVAS_MIN_SIDE = 16;
export const CANVAS_MAX_SIDE = 8192;
/** 50 megapixels (docs/DATABASE_DESIGN.md §3.7). */
export const CANVAS_MAX_PIXELS = 50_000_000;

export const NAME_MAX = 120;
export const DESCRIPTION_MAX = 1000;
export const SEARCH_MAX = 100;

export const PAGE_SIZE_DEFAULT = 24;
export const PAGE_SIZE_MAX = 100;

export const THUMBNAIL_MAX_BYTES = 256 * 1024;

export const DEFAULT_BACKGROUND = "#ffffff";

export type CanvasPreset = {
  id: string;
  label: string;
  group: "square" | "portrait" | "landscape";
  width: number;
  height: number;
};

export const CANVAS_PRESETS: CanvasPreset[] = [
  { id: "square-2048", label: "Square", group: "square", width: 2048, height: 2048 },
  { id: "square-1080", label: "Social post", group: "square", width: 1080, height: 1080 },
  { id: "portrait-a4", label: "A4 (300 dpi)", group: "portrait", width: 2480, height: 3508 },
  { id: "portrait-story", label: "Phone / story", group: "portrait", width: 1080, height: 1920 },
  { id: "landscape-hd", label: "Full HD", group: "landscape", width: 1920, height: 1080 },
  { id: "landscape-4k", label: "4K UHD", group: "landscape", width: 3840, height: 2160 },
];

export const BACKGROUND_SWATCHES = [
  "#ffffff",
  "#f4efe6",
  "#d9d4cc",
  "#8a8f98",
  "#2b2d31",
  "#000000",
] as const;

export const SORT_OPTIONS = {
  updated: "Last modified",
  name: "Name",
  created: "Date created",
} as const;
export type SortKey = keyof typeof SORT_OPTIONS;
/** API sort keys: the user-facing ones plus "opened" (most recently opened, for "Recent"). */
export const API_SORTS = ["updated", "name", "created", "opened"] as const;
export type ApiSortKey = (typeof API_SORTS)[number];

export const PROJECT_SCOPES = ["all", "owned", "shared", "trash"] as const;
export type ProjectScope = (typeof PROJECT_SCOPES)[number];
