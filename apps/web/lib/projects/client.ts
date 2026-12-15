"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { z } from "zod";
import "@/lib/zod-browser";
import { deleteLocalDrawing } from "@/lib/drawing/local-data";
import { apiFetch } from "@/lib/api/api-fetch";
import type { ApiSortKey, ProjectScope } from "./constants";
import {
  DrawingStartedResponse,
  ProjectListDTO,
  ProjectResponse,
  QuotaDTO,
  type CreateProjectInput,
  type ProjectDTO,
} from "./schemas";

/* ----------------------------------------------------------------- raw calls */

export type ListParams = { scope: ProjectScope; sort: ApiSortKey; q?: string; limit?: number };

function listUrl(p: ListParams, cursor?: string | null) {
  const sp = new URLSearchParams({ scope: p.scope, sort: p.sort, limit: String(p.limit ?? 24) });
  if (p.q) sp.set("q", p.q);
  if (cursor) sp.set("cursor", cursor);
  return `/api/projects?${sp}`;
}

const NoContent = z.null();

export const projectsApi = {
  list: (p: ListParams, cursor?: string | null, signal?: AbortSignal) =>
    apiFetch(listUrl(p, cursor), { schema: ProjectListDTO, signal }),
  get: (id: string, signal?: AbortSignal) =>
    apiFetch(`/api/projects/${id}`, { schema: ProjectResponse, signal }),
  quota: (signal?: AbortSignal) => apiFetch("/api/projects/quota", { schema: QuotaDTO, signal }),
  create: (input: CreateProjectInput) =>
    apiFetch("/api/projects", { method: "POST", body: input, schema: ProjectResponse }),
  rename: (id: string, name: string) =>
    apiFetch(`/api/projects/${id}/rename`, {
      method: "POST",
      body: { name },
      schema: ProjectResponse,
    }),
  duplicate: (id: string) =>
    apiFetch(`/api/projects/${id}/duplicate`, { method: "POST", schema: ProjectResponse }),
  remove: (id: string) => apiFetch(`/api/projects/${id}`, { method: "DELETE", schema: NoContent }),
  purge: (id: string) =>
    apiFetch(`/api/projects/${id}?permanent=true`, { method: "DELETE", schema: NoContent }),
  restore: (id: string) =>
    apiFetch(`/api/projects/${id}/restore`, { method: "POST", schema: ProjectResponse }),
  markOpened: (id: string) =>
    apiFetch(`/api/projects/${id}/open`, {
      method: "POST",
      schema: NoContent,
      // Opening is idempotent (it only sets a timestamp), so it may be retried.
      idempotencyKey: `open-${id}`,
    }),
  /** F8: tells the server drawing has started on this canvas. No body: no artwork is sent. */
  markDrawingStarted: (id: string) =>
    apiFetch(`/api/projects/${id}/drawing-started`, {
      method: "POST",
      schema: DrawingStartedResponse,
      // Idempotent on the server (the first timestamp wins), so retries are safe.
      idempotencyKey: `drawing-started-${id}`,
    }),
};

/* ------------------------------------------------------------------- queries */

export const projectKeys = {
  all: ["projects"] as const,
  list: (p: ListParams) => ["projects", "list", p] as const,
  quota: ["projects", "quota"] as const,
};

export function useProjectList(p: ListParams) {
  return useInfiniteQuery({
    queryKey: projectKeys.list(p),
    queryFn: ({ pageParam, signal }) => projectsApi.list(p, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useQuota() {
  return useQuery({
    queryKey: projectKeys.quota,
    queryFn: ({ signal }) => projectsApi.quota(signal),
  });
}

/* ----------------------------------------------------------------- mutations */

type ListCache = InfiniteData<ProjectListDTO, string | null>;

/** Applies `fn` to every cached project list (for optimistic updates). */
function patchLists(
  qc: ReturnType<typeof useQueryClient>,
  fn: (items: ProjectDTO[]) => ProjectDTO[],
) {
  const snapshots = qc.getQueriesData<ListCache>({ queryKey: ["projects", "list"] });
  for (const [key, data] of snapshots) {
    if (!data) continue;
    qc.setQueryData<ListCache>(key, {
      ...data,
      pages: data.pages.map((pg) => ({ ...pg, items: fn(pg.items) })),
    });
  }
  return () => snapshots.forEach(([key, data]) => qc.setQueryData(key, data));
}

function useInvalidateProjects() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: projectKeys.all });
}

export function useCreateProject() {
  const invalidate = useInvalidateProjects();
  return useMutation({ mutationFn: projectsApi.create, onSettled: invalidate });
}

export function useRenameProject() {
  const qc = useQueryClient();
  const invalidate = useInvalidateProjects();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => projectsApi.rename(id, name),
    onMutate: ({ id, name }) =>
      patchLists(qc, (items) => items.map((p) => (p.id === id ? { ...p, name } : p))),
    onError: (_e, _v, rollback) => rollback?.(),
    onSettled: invalidate,
  });
}

export function useDeleteProject() {
  const qc = useQueryClient();
  const invalidate = useInvalidateProjects();
  return useMutation({
    mutationFn: (id: string) => projectsApi.remove(id),
    onMutate: (id) => patchLists(qc, (items) => items.filter((p) => p.id !== id)),
    onError: (_e, _v, rollback) => rollback?.(),
    onSettled: invalidate,
  });
}

export function usePurgeProject() {
  const qc = useQueryClient();
  const invalidate = useInvalidateProjects();
  return useMutation({
    mutationFn: (id: string) => projectsApi.purge(id),
    onMutate: (id) => patchLists(qc, (items) => items.filter((p) => p.id !== id)),
    // F9: the artwork of a purged canvas lives in this browser; delete that copy too.
    onSuccess: (_r, id) => deleteLocalDrawing(id),
    onError: (_e, _v, rollback) => rollback?.(),
    onSettled: invalidate,
  });
}

export function useRestoreProject() {
  const invalidate = useInvalidateProjects();
  return useMutation({
    mutationFn: (id: string) => projectsApi.restore(id),
    onSettled: invalidate,
  });
}

export function useDuplicateProject() {
  const invalidate = useInvalidateProjects();
  return useMutation({
    mutationFn: (id: string) => projectsApi.duplicate(id),
    onSettled: invalidate,
  });
}
