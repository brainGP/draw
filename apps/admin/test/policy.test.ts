import { describe, expect, it } from "vitest";
import { isAdminId } from "../lib/admin/policy";
import { parseAdminQuery, adminHref } from "../lib/admin/query";
import { adminDate, maskEmail, roomExpiry } from "../lib/admin/display";

const id = "a".repeat(24);
describe("admin policy", () => {
  it("denies an absent, empty or malformed allowlist, including partial valid entries", () => {
    for (const list of [
      "",
      " ",
      "*",
      "admin@example.com",
      `${id},`,
      `${id},broken`,
      "a".repeat(4097),
    ])
      expect(isAdminId(id, list)).toBe(false);
  });
  it("requires an exact immutable user ID, supports trimmed uppercase IDs, and rejects substrings", () => {
    expect(isAdminId(id, ` ${id.toUpperCase()} `)).toBe(true);
    expect(isAdminId("b".repeat(24), id)).toBe(false);
    expect(isAdminId(id.slice(1), id)).toBe(false);
    expect(isAdminId("admin@example.com", id)).toBe(false);
  });
});
describe("bounded queries and display", () => {
  it("validates fixed sections and strict scalar IDs without database operators", () => {
    expect(parseAdminQuery({})).toEqual({ section: "overview" });
    expect(parseAdminQuery({ section: "rooms", before: id.toUpperCase() })).toEqual({
      section: "rooms",
      before: id,
    });
    for (const params of [
      { section: "unknown" },
      { section: ["users", "billing"] },
      { id: '{"$ne":null}' },
      { before: "a".repeat(100) },
      { id: [id, id] },
      { section: "activity", before: id },
      { section: "payments", before: id },
    ])
      expect(() => parseAdminQuery(params)).toThrow();
    expect(adminHref("users", { id, before: id })).toBe(`/?section=users&id=${id}&before=${id}`);
  });
  it("masks local email parts and does not silently interpret malformed legacy dates", () => {
    expect(maskEmail("private@example.com")).toBe("p•••@example.com");
    expect(maskEmail("broken")).toBe("Not recorded");
    expect(adminDate("2026-01-01")).toBe("Not recorded");
    expect(adminDate(new Date(NaN))).toBe("Not recorded");
    const now = new Date("2026-12-19T00:00:00Z");
    expect(roomExpiry(now, now)).toBe("Expired");
    expect(roomExpiry(new Date(now.getTime() + 1), now)).toBe("Within expiry");
    expect(roomExpiry(null, now)).toBe("Unassessable expiry");
  });
});
