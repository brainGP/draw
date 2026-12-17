"use client";

import { BANNER_BADGES } from "@/lib/site/badges";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  FolderOpen,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cardClasses } from "@/components/ui/card";
import { Heading, Text } from "@/components/ui/typography";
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
import { TRASH_KEEP_DAYS, type ProjectScope, type SortKey } from "@/lib/projects/constants";
import type { ProjectDTO } from "@/lib/projects/schemas";
import { canvasLimitHint, restoreBlockedMessage } from "@/lib/projects/quota-copy";
import { CanvasTogether } from "@/components/rooms/draw-together";
import { useDebounced } from "@/lib/use-debounced";
import { useHydrated } from "@/lib/use-hydrated";
import { usePref } from "@/lib/use-pref";
import { PageBanner } from "@/components/page-banner";

import { PROJECT_GRID, ProjectGridSkeleton } from "./canvases-skeleton";
import { NewCanvasDialog } from "./new-canvas-dialog";
import { SortMenu } from "./sort-menu";
import { ConfirmDialog, RenameDialog } from "./project-dialogs";
import { ProjectCard, ProjectRow, type ProjectAction } from "./project-items";
import { iconButtonClasses } from "@/components/ui/icon-button";
import { Spinner } from "@/components/ui/spinner";
import { headingClasses } from "@/components/ui/typography";

type View = "home" | "shared" | "trash";
type Layout = "grid" | "list";

const VIEW_META: Record<View, { title: string; scope: ProjectScope }> = {
  home: { title: "All canvases", scope: "all" },
  shared: { title: "Shared with me", scope: "shared" },
  trash: { title: "Recently deleted", scope: "trash" },
};

/* -------------------------------------------------------------- the view */

/** `details` of a refused restore (lib/projects/service.ts restoreProject). */
type RestoreBlocked = { used?: number; limit?: number; keptUntil?: string };
export function CanvasesView({
  firstName,
  userId = null,
}: {
  firstName: string | null;
  userId?: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const toast = useToast();

  const viewParam = params.get("view");
  const view: View = viewParam === "shared" || viewParam === "trash" ? viewParam : "home";
  const newOpen = params.get("new") === "1";

  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 250);
  const [sort, setSort] = usePref<SortKey>(
    "dt.canvases.sort",
    "updated",
    ["updated", "name", "created"],
    "dt.lobby.sort",
  );
  const [layout, setLayout] = usePref<Layout>(
    "dt.canvases.layout",
    "grid",
    ["grid", "list"],
    "dt.lobby.layout",
  );

  const listParams: ListParams = { scope: VIEW_META[view].scope, sort, q: q || undefined };
  const list = useProjectList(listParams);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const quota = useQuota();
  const hydrated = useHydrated();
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
  /** Restore failed: no free slot gets the full explanation, with the local date. */
  const failRestore = (err: unknown) => {
    const d = err instanceof ApiError ? (err.details as RestoreBlocked | undefined) : undefined;
    if (
      err instanceof ApiError &&
      err.code === "PROJECT_LIMIT_REACHED" &&
      typeof d?.used === "number" &&
      typeof d?.limit === "number"
    ) {
      const until = d.keptUntil ? new Date(d.keptUntil) : null;
      const day =
        until && Number.isFinite(until.getTime())
          ? until.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })
          : undefined;
      return toast.error(restoreBlockedMessage(d.used, d.limit, day));
    }
    return fail(err, "Could not restore the canvas");
  };

  const setNewOpen = (open: boolean) => {
    const sp = new URLSearchParams(params);
    if (open) sp.set("new", "1");
    else sp.delete("new");
    const qs = sp.toString();
    // The browser's own history (Next keeps useSearchParams in step): the sheet opens at once,
    // with no trip to the server.
    window.history.replaceState(null, "", qs ? `${pathname}?${qs}` : pathname);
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
          failRestore(err);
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
          onClick: () => restoreM.mutateAsync(project.id).catch(failRestore),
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
        <PageBanner
          color="bg-grass"
          motif="ribbon"
          badge={BANNER_BADGES.home}
          title={firstName ? `Welcome back, ${firstName}` : "Welcome back"}
          subtitle={
            hydrated && quota.data ? `${quota.data.used} of ${quota.data.limit} canvases used` : " "
          }
          subtitleTestId="quota-summary"
          action={
            <Button
              size="lg"
              onClick={() => setNewOpen(true)}
              disabled={atLimit}
              title={
                atLimit && quota.data
                  ? (canvasLimitHint(quota.data.used, quota.data.limit) ?? undefined)
                  : undefined
              }
              className="relative hidden sm:inline-flex lg:hidden"
            >
              <Plus size={18} aria-hidden /> New canvas
            </Button>
          }
        />
      ) : (
        <PageBanner
          color={view === "shared" ? "bg-sky" : "bg-bubblegum"}
          motif={view === "shared" ? "loop" : "zigzag"}
          badge={view === "shared" ? BANNER_BADGES.shared : BANNER_BADGES.trash}
          title={VIEW_META[view].title}
          subtitle={
            view === "shared"
              ? "Canvases people shared with you, and your friends' drawings from rooms you joined: one card per room."
              : atLimit && quota.data
                ? `Deleted canvases stay here for at least ${TRASH_KEEP_DAYS} days, then they are deleted for good. Restoring one needs a free canvas slot, and you're using ${quota.data.used} of ${quota.data.limit}.`
                : `Deleted canvases stay here for ${TRASH_KEEP_DAYS} days, then they are deleted for good. Restore one to keep it.`
          }
        />
      )}

      {view === "home" && <CanvasTogether me={userId} />}

      {/* Recent */}
      {showRecent && recentItems.length > 0 && items.length > 4 && (
        <section aria-labelledby="recent-h" className="mt-8">
          <h2 id="recent-h" className={headingClasses("title", "mb-4 px-2")}>
            Recently opened
          </h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:gap-4">
            {recentItems.map((p, i) => (
              <ProjectCard key={p.id} project={p} onAction={onAction} index={i} />
            ))}
          </div>
        </section>
      )}

      {/* Toolbar */}
      <section aria-labelledby="all-h" className="mt-8">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <h2 id="all-h" className={headingClasses("title", "mr-auto px-2")}>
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
          <SortMenu value={sort} onChange={setSort} />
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
                className={iconButtonClasses({
                  variant: layout === value ? "ghost" : "muted",
                  className: layout === value ? "bg-midnight text-paper hover:bg-midnight" : "",
                })}
              >
                <Icon size={16} />
              </button>
            ))}
          </div>
        </div>

        {/* Content */}
        {list.isPending ? (
          <ProjectGridSkeleton layout={layout} />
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
          <div data-testid="project-grid" className={PROJECT_GRID}>
            {items.map((p, i) => (
              <ProjectCard key={p.id} project={p} onAction={onAction} index={i} />
            ))}
          </div>
        ) : (
          <div className={cardClasses({ padding: "sm", className: "settle-in overflow-hidden" })}>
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
              {items.map((p, i) => (
                <ProjectRow key={p.id} project={p} onAction={onAction} index={i} />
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
              {list.isFetchingNextPage && <Spinner size={16} />}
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
            ? `"${confirm.project.name}" will be permanently deleted, with its artwork (online and on this device). This can't be undone.`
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
    <div
      className={cardClasses({
        padding: "none",
        className:
          "settle-in flex min-h-72 flex-col items-center justify-center px-6 py-14 text-center",
      })}
    >
      <div className="float flex size-16 items-center justify-center rounded-full bg-sunshine text-midnight">
        {icon}
      </div>
      <Heading as="p" className="mt-5">
        {title}
      </Heading>
      <Text className="mt-2 max-w-sm">{body}</Text>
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
        body="Canvases people invite you to, and your friends' drawings from rooms you join, appear here."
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
