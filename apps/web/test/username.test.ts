import { describe, expect, it } from "vitest";
import { normalizeUsername, suggestUsername, usernameProblem } from "@/lib/users/username";

describe("username rules", () => {
  it("accepts simple names", () => {
    for (const ok of ["ann", "anna_smith", "anna.s", "a1b2c3", "x".repeat(20)]) {
      expect(usernameProblem(ok), ok).toBeNull();
    }
  });

  it("explains what's wrong", () => {
    expect(usernameProblem("ab")).toMatch(/At least 3/);
    expect(usernameProblem("x".repeat(21))).toMatch(/At most 20/);
    expect(usernameProblem("1anna")).toMatch(/Start with a letter/);
    expect(usernameProblem("_anna")).toMatch(/Start with a letter/);
    expect(usernameProblem("an-na")).toMatch(/letters, numbers/);
    expect(usernameProblem("anna.")).toMatch(/end with a dot/);
    expect(usernameProblem("an..na")).toMatch(/double/);
    expect(usernameProblem("an__na")).toMatch(/double/);
    expect(usernameProblem("admin")).toMatch(/reserved/);
    expect(usernameProblem("someone")).toMatch(/reserved/);
  });

  it("normalizes case, spaces and a leading @", () => {
    expect(normalizeUsername("  @Anna_S ")).toBe("anna_s");
  });

  it("suggests a valid name from the account", () => {
    expect(suggestUsername("Anna Smith", "x@example.com")).toBe("annasmith");
    expect(suggestUsername("Zoë O'Neil", "x@example.com")).toBe("zoeoneil");
    expect(suggestUsername(null, "bat.erdene@example.com")).toBe("bat.erdene");
    expect(suggestUsername("Батболд", "42@example.com")).toBe("artist");
    expect(suggestUsername("Al", "x@example.com")).toBe("artistal");
    expect(suggestUsername("Admin", "x@example.com")).toBe("admin_art");
    for (const n of ["", "...", "1234", "a".repeat(40), "__x__"]) {
      expect(usernameProblem(suggestUsername(n, "q@example.com")), n).toBeNull();
    }
  });
});
