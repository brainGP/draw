import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AdminDashboard } from "../components/admin-dashboard";
import { ADMIN_SECTIONS, type AdminView } from "../lib/admin/types";

const base: AdminView = {
  section: "users",
  actorId: "a".repeat(24),
  observedAt: "2026-12-19T00:00:00.000Z",
  columns: ["Account", "Email"],
  metrics: [],
  notices: [],
  next: null,
  rows: [
    { id: "b".repeat(24), label: '<script>alert("xss")</script>', values: ["p•••@example.com"] },
  ],
};
it("escapes record names, labels read-only scope and exposes all separate sections", () => {
  const html = renderToStaticMarkup(createElement(AdminDashboard, { view: base }));
  expect(html).not.toContain('<script>alert("xss")</script>');
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("Protected admin");
  for (const section of ADMIN_SECTIONS) expect(html).toContain(`/?section=${section.id}`);
  expect(html).not.toContain("Refund subscription");
  expect(html).not.toContain("Delete account");
});
it("keeps query search and pagination links scoped, using an accessible scroll region for tables", () => {
  const html = renderToStaticMarkup(
    createElement(AdminDashboard, { view: { ...base, next: "c".repeat(24) } }),
  );
  expect(html).toContain('aria-label="Users records"');
  expect(html).toContain('scope="col"');
  expect(html).toContain("before=" + "c".repeat(24));
  expect(html).toContain('method="get"');
  expect(html).toContain("24-character record ID");
});
it("does not render a misleading empty table for an overview with unavailable metrics", () => {
  const html = renderToStaticMarkup(
    createElement(AdminDashboard, {
      view: { ...base, section: "overview", rows: [], columns: [] },
    }),
  );
  expect(html).not.toContain("<table");
  expect(html).toContain("A measured view of your platform");
});
it("links users and subscriptions to scoped read-only observations", () => {
  const html = renderToStaticMarkup(
    createElement(AdminDashboard, {
      view: {
        ...base,
        rows: [
          {
            ...base.rows[0],
            links: [{ label: "Activity", href: "/?section=activity&id=" + "b".repeat(24) }],
          },
        ],
      },
    }),
  );
  expect(html).toContain("/?section=activity&amp;id=");
  const refunds = renderToStaticMarkup(
    createElement(AdminDashboard, {
      view: { ...base, section: "refunds", rows: [], columns: [], id: undefined },
    }),
  );
  expect(refunds).toContain("Local subscription record ID");
  expect(refunds).not.toContain("<table");
  expect(refunds).not.toContain("Approve refund");
});
