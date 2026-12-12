"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  FolderOpen,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/errors";
import {
  useDeleteProject,
  useDuplicateProject,
  useProjectList,
  usePurgeProject,
  useQuota,
  useRenameProject,
  useRestoreProject,
  type ListParams,
} from "@/lib/projects/client";
import { SORT_OPTIONS, type ProjectScope, type SortKey } from "@/lib/projects/constants";
import type { ProjectDTO } from "@/lib/projects/schemas";
import { DrawTogether } from "@/components/rooms/draw-together";
import { cn } from "@/lib/utils";
import { StrokeMotif } from "@/components/stroke-motif";
import { NewCanvasDialog } from "./new-canvas-dialog";
import { ConfirmDialog, RenameDialog } from "./project-dialogs";
import { ProjectCard, ProjectRow, type ProjectAction } from "./project-items";

type View = "home" | "shared" | "trash";
type Layout = "grid" | "list";

const VIEW_META: Record<View, { title: string; scope: ProjectScope }> = {
  home: { title: "All canvases", scope: "all" },
  shared: { title: "Shared with me", scope: "shared" },
  trash: { title: "Recently deleted", scope: "trash" },
};

/* ---------------------------------------------- persisted UI preferences */

function usePref<T extends string>(key: string, fallback: T, allowed: readonly T[]) {
  const value = useSyncExternalStore(
    (cb) => {
      window.addEventListener("storage", cb);
      window.addEventListener(`pref:${key}`, cb);
      return () => {
        window.removeEventListener("storage", cb);
        window.removeEventListener(`pref:${key}`, cb);
      };
    },
    () => {
      const v = localStorage.getItem(key) as T | null;
      return v && allowed.includes(v) ? v : fallback;
    },
    () => fallback,
  );
  const set = (v: T) => {
    localStorage.setItem(key, v);
    window.dispatchEvent(new Event(`pref:${key}`));
  };
  return [value, set] as const;
}

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/* -------------------------------------------------------------- the view */

export function LobbyView({ firstName }: { firstName: string | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const toast = useToast();

  const viewParam = params.get("view");
  const view: View = viewParam === "shared" || viewParam === "trash" ? viewParam : "home";
  const newOpen = params.get("new") === "1";

  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 250);
  const [sort, setSort] = usePref<SortKey>("dt.lobby.sort", "updated", [
    "updated",
    "name",
    "created",
  ]);
  const [layout, setLayout] = usePref<Layout>("dt.lobby.layout", "grid", ["grid", "list"]);

  const listParams: ListParams = { scope: VIEW_META[view].scope, sort, q: q || undefined };
  const list = useProjectList(listParams);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const quota = useQuota();
  const atLimit = Boolean(quota.data && quota.data.used >= quota.data.limit);

  const showRecent = view === "home" && !q;
  const recent = useProjectList({ scope: "all", sort: "opened", limit: 4 });
  const recentItems = recent.data?.pages[0]?.items ?? [];

  // Dialog state
  const [renaming, setRenaming] = useState<ProjectDTO | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "delete" | "purge"; project: ProjectDTO } | null>(
    null,
  );

  const renameM = useRenameProject();
  const deleteM = useDeleteProject();
  const purgeM = usePurgeProject();
  const restoreM = useRestoreProject();
  const duplicateM = useDuplicateProject();

  const fail = (err: unknown, fallback: string) =>
    toast.error(err instanceof ApiError ? err.message : fallback);

  const setNewOpen = (open: boolean) => {
    const sp = new URLSearchParams(params);
    if (open) sp.set("new", "1");
    else sp.delete("new");
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  async function onAction(action: ProjectAction, project: ProjectDTO) {
    switch (action) {
      case "rename":
        return setRenaming(project);
      case "delete":
      case "purge":
        return setConfirm({ kind: action, project });
      case "duplicate":
        try {
          const { project: copy } = await duplicateM.mutateAsync(project.id);
          toast.success(`Duplicated as "${copy.name}"`, {
            label: "Open",
            onClick: () => router.push(`/canvas/${copy.id}`),
          });
        } catch (err) {
          fail(err, "Could not duplicate the canvas");
        }
        return;
      case "restore":
        try {
          await restoreM.mutateAsync(project.id);
          toast.success(`Restored "${project.name}"`);
        } catch (err) {
          fail(err, "Could not restore the canvas");
        }
        return;
    }
  }

  async function runConfirm() {
    if (!confirm) return;
    const { kind, project } = confirm;
    try {
      if (kind === "delete") {
        await deleteM.mutateAsync(project.id);
        toast.success(`Moved "${project.name}" to Recently deleted`, {
          label: "Undo",
          onClick: () =>
            restoreM.mutateAsync(project.id).catch((err) => fail(err, "Could not restore")),
        });
      } else {
        await purgeM.mutateAsync(project.id);
        toast.success(`Deleted "${project.name}" forever`);
      }
      setConfirm(null);
    } catch (err) {
      fail(err, "Could not delete the canvas");
    }
  }

  // "/" focuses search (when not typing elsewhere).
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "/" && !/input|textarea|select/i.test(t.tagName) && !t.isContentEditable) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="mx-auto w-full max-w-[1440px] px-3 pt-3 pb-28 sm:px-6 lg:px-3 lg:pt-3 lg:pb-12">
      {/* Header */}
      {view === "home" ? (
        <div className="relative flex flex-wrap items-end justify-between gap-4 overflow-hidden rounded-[32px] bg-grass px-6 py-8 sm:px-10 sm:py-10">
          <StrokeMotif
            animate={false}
            className="pointer-events-none absolute -right-20 -bottom-28 w-[460px] max-sm:hidden"
          />
          <div className="relative">
            <p className="inline-flex rounded-full bg-paper px-3 py-1 text-[13px] font-semibold">
              Your studio
            </p>
            <h1 className="mt-4 text-[clamp(2.25rem,5vw,4rem)] leading-[1] font-extrabold tracking-tight">
              {firstName ? `Welcome back, ${firstName}` : "Welcome back"}
            </h1>
            <p className="mt-3 text-[15px] font-semibold" data-testid="quota-summary">
              {quota.data ? `${quota.data.used} of ${quota.data.limit} canvases used` : " "}
            </p>
          </div>
          <Button
            size="lg"
            onClick={() => setNewOpen(true)}
            disabled={atLimit}
            title={atLimit ? "You've reached the 100-canvas limit" : undefined}
            className="relative hidden sm:inline-flex lg:hidden"
          >
            <Plus size={18} aria-hidden /> New canvas
          </Button>
        </div>
      ) : (
        <div
          className={cn(
            "rounded-[32px] px-6 py-8 sm:px-10 sm:py-10",
            view === "shared" ? "bg-sky" : "bg-bubblegum",
          )}
        >
          <h1 className="text-[clamp(2rem,4.5vw,3.5rem)] leading-[1] font-extrabold tracking-tight">
            {VIEW_META[view].title}
          </h1>
          <p className="mt-3 text-[15px] font-medium">
            {view === "shared"
              ? "Canvases other people have shared with you."
              : "Deleted canvases stay here until you restore them or delete them forever."}
          </p>
        </div>
      )}

      {view === "home" && <DrawTogether />}

      {/* Recent */}
      {showRecent && recentItems.length > 0 && items.length > 4 && (
        <section aria-labelledby="recent-h" className="mt-8">
          <h2 id="recent-h" className="mb-4 px-2 text-2xl font-bold">
            Recently opened
          </h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:gap-4">
            {recentItems.map((p) => (
              <ProjectCard key={p.id} project={p} onAction={onAction} />
            ))}
          </div>
        </section>
      )}

      {/* Toolbar */}
      <section aria-labelledby="all-h" className="mt-8">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <h2 id="all-h" className="mr-auto px-2 text-2xl font-bold">
            {view === "home" ? "All canvases" : "Canvases"}
          </h2>
          <div className="relative order-last w-full sm:order-none sm:w-64">
            <Search
              size={15}
              className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-dim"
              aria-hidden
            />
            <input
              ref={searchRef}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search canvases"
              aria-label="Search canvases"
              maxLength={100}
              className="h-11 w-full rounded-full border-2 border-transparent bg-paper pr-9 pl-10 text-sm placeholder:text-dim focus:border-midnight focus:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-dim hover:text-fg"
              >
                <X size={14} />
              </button>
            )}
          </div>
          <label className="sr-only" htmlFor="lobby-sort">
            Sort by
          </label>
          <select
            id="lobby-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            className="h-11 rounded-full border-2 border-transparent bg-paper px-4 text-sm font-semibold text-fg focus:border-midnight focus:outline-none"
          >
            {Object.entries(SORT_OPTIONS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          <div role="group" aria-label="Layout" className="flex rounded-full bg-paper p-1">
            {(
              [
                ["grid", LayoutGrid, "Grid view"],
                ["list", List, "List view"],
              ] as const
            ).map(([value, Icon, label]) => (
              <button
                key={value}
                type="button"
                aria-label={label}
                aria-pressed={layout === value}
                onClick={() => setLayout(value)}
                className={cn(
                  "flex size-9 items-center justify-center rounded-full transition-colors",
                  layout === value ? "bg-midnight text-paper" : "text-dim hover:text-fg",
                )}
              >
                <Icon size={16} />
              </button>
            ))}
          </div>
        </div>

        {/* Content */}
        {list.isPending ? (
          <SkeletonGrid layout={layout} />
        ) : list.isError ? (
          <StateBox
            icon={<RefreshCw size={22} />}
            title="Couldn't load your canvases"
            body={
              list.error instanceof ApiError
                ? list.error.message
                : "Check your connection and try again."
            }
            action={
              <Button variant="secondary" onClick={() => list.refetch()}>
                Try again
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <EmptyState view={view} query={q} onCreate={() => setNewOpen(true)} atLimit={atLimit} />
        ) : layout === "grid" ? (
          <div
            data-testid="project-grid"
            className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(210px,1fr))] lg:gap-4"
          >
            {items.map((p) => (
              <ProjectCard key={p.id} project={p} onAction={onAction} />
            ))}
          </div>
        ) : (
          <div className="overflow-hidden rounded-[32px] bg-paper p-2">
            <div className="hidden items-center gap-4 px-3 py-3 text-[12px] font-medium text-dim sm:flex">
              <span className="w-20 shrink-0" />
              <span className="flex-1">Name</span>
              <span className="hidden w-36 md:block">Owner</span>
              <span className="w-40">Last modified</span>
              <span className="hidden w-28 lg:block">Created</span>
              <span className="hidden w-24 xl:block">Size</span>
              <span className="w-8" />
            </div>
            <ul data-testid="project-list">
              {items.map((p) => (
                <ProjectRow key={p.id} project={p} onAction={onAction} />
              ))}
            </ul>
          </div>
        )}

        {list.hasNextPage && (
          <div className="mt-6 flex justify-center">
            <Button
              variant="secondary"
              onClick={() => list.fetchNextPage()}
              disabled={list.isFetchingNextPage}
            >
              {list.isFetchingNextPage && (
                <Loader2 size={16} className="animate-spin" aria-hidden />
              )}
              Load more
            </Button>
          </div>
        )}
      </section>

      {/* Mobile create button */}
      {view !== "trash" && (
        <button
          type="button"
          onClick={() => setNewOpen(true)}
          disabled={atLimit}
          aria-label="New canvas"
          className="fixed right-5 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-20 flex size-16 items-center justify-center rounded-full bg-sunshine text-midnight ring-4 ring-paper transition-transform active:scale-95 disabled:opacity-50 sm:hidden"
        >
          <Plus size={24} />
        </button>
      )}

      <NewCanvasDialog open={newOpen} onOpenChange={setNewOpen} atLimit={atLimit} />
      <RenameDialog
        project={renaming}
        onClose={() => setRenaming(null)}
        onRename={async (id, name) => {
          try {
            await renameM.mutateAsync({ id, name });
            toast.success("Renamed");
          } catch (err) {
            fail(err, "Could not rename the canvas");
            throw err;
          }
        }}
      />
      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm?.kind === "purge" ? "Delete forever?" : "Delete canvas?"}
        description={
          confirm?.kind === "purge"
            ? `"${confirm.project.name}" will be permanently deleted, including the artwork saved on this device. This can't be undone.`
            : `"${confirm?.project.name}" will move to Recently deleted. You can restore it from there.`
        }
        confirmLabel={confirm?.kind === "purge" ? "Delete forever" : "Delete"}
        danger
        busy={deleteM.isPending || purgeM.isPending}
        onConfirm={runConfirm}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}

/* --------------------------------------------------------------- states */

function StateBox({
  icon,
  title,
  body,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-72 flex-col items-center justify-center rounded-[32px] bg-paper px-6 py-14 text-center">
      <div className="flex size-16 items-center justify-center rounded-full bg-sunshine text-midnight">
        {icon}
      </div>
      <p className="mt-5 font-display text-2xl font-bold">{title}</p>
      <p className="mt-2 max-w-sm text-[15px] text-dim">{body}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

function EmptyState({
  view,
  query,
  onCreate,
  atLimit,
}: {
  view: View;
  query: string;
  onCreate: () => void;
  atLimit: boolean;
}) {
  if (query) {
    return (
      <StateBox
        icon={<Search size={22} />}
        title={`No canvases match "${query}"`}
        body="Try a different name or clear the search."
      />
    );
  }
  if (view === "shared") {
    return (
      <StateBox
        icon={<Users size={22} />}
        title="Nothing shared with you yet"
        body="When someone invites you to a canvas, it will appear here."
      />
    );
  }
  if (view === "trash") {
    return (
      <StateBox
        icon={<Trash2 size={22} />}
        title="Nothing here"
        body="Deleted canvases appear here."
      />
    );
  }
  return (
    <StateBox
      icon={<FolderOpen size={22} />}
      title="Start your first canvas"
      body="Pick a size and background, and you're ready to paint."
      action={
        <Button onClick={onCreate} disabled={atLimit}>
          <Plus size={16} aria-hidden /> New canvas
        </Button>
      }
    />
  );
}

function SkeletonGrid({ layout }: { layout: Layout }) {
  if (layout === "list") {
    return (
      <div aria-hidden className="space-y-2">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-16 animate-pulse rounded-[24px] bg-paper" />
        ))}
      </div>
    );
  }
  return (
    <div
      aria-hidden
      className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(210px,1fr))] lg:gap-4"
    >
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="overflow-hidden rounded-[32px] bg-paper p-2">
          <div className="aspect-[4/3] animate-pulse rounded-[24px] bg-elev/60" />
          <div className="space-y-2 p-3">
            <div className="h-3.5 w-2/3 animate-pulse rounded bg-elev" />
            <div className="h-3 w-1/2 animate-pulse rounded bg-elev/70" />
          </div>
        </div>
      ))}
    </div>
  );
}
