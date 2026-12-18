import { z } from "zod";
import "@/lib/zod-browser";
import {
  CANVAS_MAX_PIXELS,
  CANVAS_MAX_SIDE,
  CANVAS_MIN_SIDE,
  DESCRIPTION_MAX,
  NAME_MAX,
  PAGE_SIZE_DEFAULT,
  PAGE_SIZE_MAX,
  PROJECT_SCOPES,
  SEARCH_MAX,
  API_SORTS,
} from "./constants";

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export const projectName = z
  .string({ error: "Name is required" })
  .trim()
  .min(1, "Name is required")
  .max(NAME_MAX, `Name must be at most ${NAME_MAX} characters`)
  .refine((v) => !CONTROL_CHARS.test(v), "Name contains invalid characters");

export const projectDescription = z
  .string()
  .trim()
  .max(DESCRIPTION_MAX, `Description must be at most ${DESCRIPTION_MAX} characters`);

export const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Use a 6-digit hex color like #ffffff")
  .transform((v) => v.toLowerCase());

const side = z
  .number({ error: "Must be a number" })
  .int("Must be a whole number of pixels")
  .min(CANVAS_MIN_SIDE, `At least ${CANVAS_MIN_SIDE} px`)
  .max(CANVAS_MAX_SIDE, `At most ${CANVAS_MAX_SIDE} px`);

export const objectIdString = z.string().regex(/^[a-f0-9]{24}$/i, "Invalid id");

export const CreateProjectInput = z
  .object({
    name: projectName,
    description: projectDescription.optional().default(""),
    canvasWidth: side,
    canvasHeight: side,
    backgroundColor: hexColor.optional().default("#ffffff"),
    backgroundTransparent: z.boolean().optional().default(false),
  })
  .strict()
  .refine((v) => v.canvasWidth * v.canvasHeight <= CANVAS_MAX_PIXELS, {
    message: `Canvas is too large (max ${CANVAS_MAX_PIXELS / 1_000_000} megapixels)`,
    path: ["canvasWidth"],
  });
export type CreateProjectInput = z.input<typeof CreateProjectInput>;

/** General update. Canvas size changes are owner-only (checked in the service). */
export const UpdateProjectInput = z
  .object({
    name: projectName.optional(),
    description: projectDescription.optional(),
    backgroundColor: hexColor.optional(),
    backgroundTransparent: z.boolean().optional(),
    canvasWidth: side.optional(),
    canvasHeight: side.optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to update")
  .refine((v) => (v.canvasWidth === undefined) === (v.canvasHeight === undefined), {
    message: "Width and height must be changed together",
    path: ["canvasWidth"],
  })
  .refine(
    (v) =>
      v.canvasWidth === undefined || v.canvasWidth * (v.canvasHeight ?? 0) <= CANVAS_MAX_PIXELS,
    { message: "Canvas is too large", path: ["canvasWidth"] },
  );
export type UpdateProjectInput = z.input<typeof UpdateProjectInput>;

export const RenameProjectInput = z.object({ name: projectName }).strict();

export const DuplicateProjectInput = z
  .object({ name: projectName.optional() })
  .strict()
  .optional()
  .default({});

export const ListProjectsQuery = z.object({
  q: z
    .string()
    .trim()
    .max(SEARCH_MAX)
    .optional()
    .transform((v) => (v ? v : undefined)),
  sort: z.enum(API_SORTS).default("updated"),
  scope: z.enum(PROJECT_SCOPES).default("all"),
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(PAGE_SIZE_DEFAULT),
  cursor: z.string().max(512).optional(),
});
export type ListProjectsQuery = z.infer<typeof ListProjectsQuery>;

/* ---------- Response shapes (validated on the client by apiFetch) ---------- */

export const ProjectRole = z.enum(["owner", "editor", "viewer"]);
export type ProjectRole = z.infer<typeof ProjectRole>;

const PersonDTO = z.object({
  id: z.string(),
  name: z.string().nullable(),
  image: z.string().nullable(),
  /** Their username (what friends see in rooms), once picked. */
  username: z.string().nullable().default(null),
});

export const ProjectDTO = z.object({
  id: z.string(),
  canvasEpoch: z.number().int().nonnegative().optional(),
  name: z.string(),
  description: z.string(),
  canvasWidth: z.number(),
  canvasHeight: z.number(),
  backgroundColor: z.string(),
  backgroundTransparent: z.boolean(),
  thumbnailUrl: z.string().nullable(),
  role: ProjectRole,
  owner: PersonDTO,
  lastEditedBy: PersonDTO.nullable(),
  collaboratorCount: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastOpenedAt: z.string().nullable(),
  deletedAt: z.string().nullable(),
  /** When artwork was first saved on some device (local only in Phase 3; see F8). */
  drawingStartedAt: z.string().nullable(),
  /** The draw-together room this canvas belongs to (synced through the server), or null. */
  roomId: z.string().nullable(),
  /** The kind of room that made it ("side-by-side", "battle"…), or null (solo, older ones). */
  roomMode: z.string().nullable().default(null),
  /**
   * Your canvas from a side-by-side room: everyone's drawing from it (yours first), so the
   * canvases page shows them as one card and the canvas opens with the others beside it.
   * Under "Shared with me": every drawing from the same room that was shared with you.
   */
  group: z
    .array(
      z.object({
        id: z.string(),
        userId: z.string(),
        name: z.string(),
        image: z.string().nullable(),
        color: z.string(),
        thumbnailUrl: z.string().nullable(),
        mine: z.boolean(),
      }),
    )
    .nullable()
    .default(null),
});
export type ProjectDTO = z.infer<typeof ProjectDTO>;

export const DrawingStartedResponse = z.object({ drawingStartedAt: z.string() });

export const QuotaDTO = z.object({ used: z.number(), limit: z.number() });
export type QuotaDTO = z.infer<typeof QuotaDTO>;

export const ProjectListDTO = z.object({
  items: z.array(ProjectDTO),
  nextCursor: z.string().nullable(),
  quota: QuotaDTO,
});
export type ProjectListDTO = z.infer<typeof ProjectListDTO>;

export const ProjectResponse = z.object({ project: ProjectDTO });
