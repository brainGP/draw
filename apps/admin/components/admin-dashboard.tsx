import Link from "next/link";
import {
  ArrowLeft,
  ArrowUpRight,
  Clock3,
  CreditCard,
  Eye,
  Image,
  LayoutDashboard,
  Radio,
  Search,
  ShieldCheck,
  Users,
  Activity,
  ReceiptText,
  Undo2,
  Server,
} from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { Card } from "@/components/ui/card";
import { buttonClasses, Button } from "@/components/ui/button";
import { Heading, Text } from "@/components/ui/typography";
import { Input, Label } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import { adminHref } from "@admin/lib/admin/query";
import { ADMIN_SECTIONS, type AdminView } from "@admin/lib/admin/types";
import { UserActions } from "./user-actions";

const icons = {
  overview: LayoutDashboard,
  users: Users,
  canvases: Image,
  rooms: Radio,
  billing: CreditCard,
  maintenance: Clock3,
  security: ShieldCheck,
  activity: Activity,
  payments: ReceiptText,
  refunds: Undo2,
  services: Server,
  audit: ShieldCheck,
};

/** Presentation only: no model imports, session reads or mutation controls. */
export function AdminDashboard({
  view,
  onSignOut,
}: {
  view: AdminView;
  onSignOut?: () => Promise<void>;
}) {
  const section = ADMIN_SECTIONS.find((item) => item.id === view.section)!;
  const hasList = [
    "users",
    "canvases",
    "rooms",
    "billing",
    "activity",
    "payments",
    "refunds",
  ].includes(view.section);
  const accountActivity = view.section === "activity";
  const providerList = view.section === "payments" || view.section === "refunds";
  return (
    <div className="mx-auto flex min-h-dvh max-w-[1800px] flex-col gap-3 p-3 lg:flex-row lg:gap-6 lg:p-5">
      <a
        href="#admin-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-full focus:bg-midnight focus:p-4 focus:text-paper"
      >
        Skip to content
      </a>
      <aside className="min-w-0 shrink-0 lg:sticky lg:top-5 lg:flex lg:h-[calc(100dvh-40px)] lg:w-64 lg:flex-col">
        <Card padding="md" className="flex h-full flex-col gap-6">
          <Link
            href="/"
            prefetch={false}
            className="flex min-h-11 items-center gap-3 px-2"
            aria-label="CanvasTogether admin overview"
          >
            <BrandMark size={38} />
            <span className="font-display text-lg font-extrabold tracking-tight">
              CanvasTogether
              <span className="block text-xs font-semibold tracking-normal text-dim">
                Administration
              </span>
            </span>
          </Link>
          <nav
            aria-label="Admin sections"
            className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible"
          >
            {ADMIN_SECTIONS.map((item) => {
              const Icon = icons[item.id];
              return (
                <Link
                  key={item.id}
                  href={adminHref(item.id)}
                  prefetch={false}
                  aria-current={view.section === item.id ? "page" : undefined}
                  className={cn(
                    "flex min-h-11 shrink-0 items-center gap-3 rounded-full px-4 text-sm font-semibold transition-colors",
                    view.section === item.id ? "bg-midnight text-paper" : "hover:bg-elev",
                  )}
                >
                  <Icon size={18} aria-hidden />
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <div className="hidden space-y-3 rounded-panel bg-daylight p-4 lg:mt-auto lg:block">
            <ShieldCheck size={20} aria-hidden />
            <p className="text-sm font-semibold">Protected control plane</p>
            <Text size="xs">
              Profile/session changes are confirmed and audited. Artwork and payments stay in their
              trusted services.
            </Text>
          </div>
          <Link
            href="https://canvastogether.com/canvas"
            className={buttonClasses({
              variant: "ghost",
              size: "sm",
              className: "hidden lg:inline-flex",
            })}
          >
            <ArrowLeft size={16} aria-hidden />
            Back to studio
          </Link>
          {onSignOut && (
            <form action={onSignOut}>
              <Button type="submit" variant="secondary" className="w-full">
                Sign out of admin
              </Button>
            </form>
          )}
        </Card>
      </aside>
      <main id="admin-content" className="min-w-0 flex-1 space-y-5 pb-8 lg:py-3">
        <header className="flex flex-wrap items-start justify-between gap-4 px-2">
          <div className="space-y-2">
            <p className="text-xs font-bold tracking-widest text-dim uppercase">Control room</p>
            <Heading as="h1" size="page">
              {section.label}
            </Heading>
            <Text>{section.description}</Text>
          </div>
          <div className="flex items-center gap-2 rounded-full bg-paper px-4 py-2.5 text-xs font-semibold">
            <Eye size={16} aria-hidden />
            Protected admin
          </div>
        </header>
        <div className="flex flex-wrap items-center justify-between gap-3 px-2 text-xs text-dim">
          <p>
            Observed{" "}
            <time dateTime={view.observedAt}>
              {view.observedAt.replace("T", " ").replace(/\.\d{3}Z$/, " UTC")}
            </time>
          </p>
          <Link
            href={adminHref(view.section, { id: view.id })}
            prefetch={false}
            className={buttonClasses({ variant: "ghost", size: "sm" })}
          >
            Refresh data
          </Link>
        </div>
        {view.metrics.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {view.metrics.map((metric, i) => (
              <Card
                key={metric.label}
                padding="md"
                radius="card"
                className={cn(
                  "space-y-3 p-5",
                  view.section === "overview" &&
                    ["bg-sky", "bg-grass", "bg-sunshine", "bg-bubblegum"][i],
                )}
              >
                <p className="text-sm font-semibold">{metric.label}</p>
                <p className="font-display text-2xl font-extrabold tracking-tight break-words">
                  {metric.value}
                </p>
                <p className="text-xs leading-relaxed">{metric.hint}</p>
              </Card>
            ))}
          </div>
        )}
        {view.notices.length > 0 && (
          <Card padding="md" className="space-y-2">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheck size={17} aria-hidden />
              What this view tells you
            </p>
            {view.notices.map((notice) => (
              <Text key={notice} size="sm" className="leading-relaxed">
                {notice}
              </Text>
            ))}
          </Card>
        )}
        {view.roomEditor && (
          <UserActions
            key={`${view.roomEditor.id}-${view.roomEditor.rev}`}
            user={{ ...view.roomEditor, name: null, username: null }}
            roomRev={view.roomEditor.rev}
          />
        )}
        {view.editor && (
          <UserActions key={`${view.editor.id}-${view.editor.updatedAt}`} user={view.editor} />
        )}
        {view.section === "overview" && (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {ADMIN_SECTIONS.slice(1).map((item) => {
              const Icon = icons[item.id];
              return (
                <Link
                  key={item.id}
                  href={adminHref(item.id)}
                  prefetch={false}
                  className="group rounded-card bg-paper p-6 transition-colors hover:bg-elev"
                >
                  <div className="mb-5 flex items-center justify-between">
                    <span className="flex size-11 items-center justify-center rounded-2xl bg-daylight">
                      <Icon size={22} aria-hidden />
                    </span>
                    <ArrowUpRight size={18} aria-hidden className="text-dim" />
                  </div>
                  <Heading as="h2" size="section">
                    {item.label}
                  </Heading>
                  <Text size="sm" className="mt-2 leading-relaxed">
                    {item.description}
                  </Text>
                </Link>
              );
            })}
          </div>
        )}
        {hasList && (
          <Card padding="md">
            <form action="/" method="get" className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="section" value={view.section} />
              <div className="min-w-0 flex-1">
                <Label htmlFor="record-id">
                  {accountActivity
                    ? "Account ID"
                    : providerList
                      ? "Local subscription record ID"
                      : "Find a record by ID"}
                </Label>
                <Input
                  id="record-id"
                  name="id"
                  defaultValue={view.id ?? ""}
                  maxLength={24}
                  pattern="[a-fA-F0-9]{24}"
                  placeholder="24-character record ID"
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby="record-help"
                />
              </div>
              <Button type="submit">
                <Search size={16} aria-hidden />
                Find record
              </Button>
              {view.id && (
                <Link
                  href={adminHref(view.section)}
                  prefetch={false}
                  className={buttonClasses({ variant: "secondary" })}
                >
                  Clear
                </Link>
              )}
              <p id="record-help" className="w-full text-xs text-dim">
                {accountActivity
                  ? "Select a user from Users, or enter their account ID. Latest 25 recorded canvas opens."
                  : providerList
                    ? "Use the local 24-character ID from Billing, not a Paddle subscription ID. Latest 25 provider records."
                    : "Exact record ID only. Lists use newest IDs first; no unbounded text search."}
              </p>
            </form>
          </Card>
        )}
        {view.columns.length > 0 && (
          <Card padding="none" className="overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-5 py-4">
              <Heading as="h2" size="section">
                {view.section === "maintenance" ? "Last run counters" : "Records"}
              </Heading>
              <span className="text-xs text-dim">{view.rows.length} shown</span>
            </div>
            {view.rows.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <Heading size="section">No records found</Heading>
                <Text size="sm" className="mt-2">
                  {view.id
                    ? "Check the record ID or clear the filter."
                    : "Nothing has been recorded in this view yet."}
                </Text>
              </div>
            ) : (
              <div
                className="overflow-x-auto"
                role="region"
                aria-label={`${section.label} records`}
                tabIndex={0}
              >
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">
                    {section.label}, observed {view.observedAt}
                  </caption>
                  <thead className="bg-daylight">
                    <tr>
                      {view.columns.map((col) => (
                        <th
                          key={col}
                          scope="col"
                          className="px-5 py-3 text-xs font-semibold whitespace-nowrap text-dim"
                        >
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-daylight">
                    {view.rows.map((row) => (
                      <tr key={row.id} className="hover:bg-daylight/50">
                        <th
                          scope="row"
                          className="max-w-72 min-w-48 px-5 py-4 align-top font-medium"
                        >
                          <span className="block break-words">{row.label}</span>
                          {hasList && (
                            <span className="mt-1 block font-mono text-[11px] font-normal text-dim select-all">
                              {row.id}
                            </span>
                          )}
                          {row.links && row.links.length > 0 && (
                            <span className="mt-3 flex flex-wrap gap-2">
                              {row.links.map((link) => (
                                <Link
                                  key={link.label}
                                  href={link.href}
                                  prefetch={false}
                                  className={buttonClasses({ variant: "secondary", size: "sm" })}
                                >
                                  {link.label}
                                </Link>
                              ))}
                            </span>
                          )}
                        </th>
                        {row.values.map((value, i) => (
                          <td
                            key={i}
                            className="max-w-72 px-5 py-4 align-top text-xs break-words whitespace-nowrap"
                          >
                            {value}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {hasList && (
              <div className="flex flex-wrap items-center justify-between gap-3 p-4">
                <Link
                  href={adminHref(view.section, { id: view.id })}
                  prefetch={false}
                  className={buttonClasses({ variant: "secondary", size: "sm" })}
                >
                  Newest records
                </Link>
                {view.next && (
                  <Link
                    href={adminHref(view.section, { id: view.id, before: view.next })}
                    prefetch={false}
                    className={buttonClasses({ size: "sm" })}
                  >
                    Older records
                    <ArrowUpRight size={14} aria-hidden />
                  </Link>
                )}
              </div>
            )}
          </Card>
        )}
        <footer className="space-y-1 px-2 text-xs text-dim">
          <p>
            Admin account ID: <span className="font-mono select-all">{view.actorId}</span>
          </p>
          <p>Private workspace · no artwork access · no payment mutations</p>
        </footer>
      </main>
    </div>
  );
}
