import { describe, expect, it } from "vitest";
import { errorSummary } from "@/lib/log/error-summary";

describe("errorSummary", () => {
  it("keeps the name, code and message", () => {
    const err = Object.assign(new Error("connection reset"), {
      name: "MongoNetworkError",
      code: 6,
    });
    expect(errorSummary(err)).toBe("MongoNetworkError [6]: connection reset");
  });

  it("drops duplicate-key values and email addresses", () => {
    const err = Object.assign(
      new Error(
        'E11000 duplicate key error collection: test.users index: email_1 dup key: { email: "someone@example.com" }',
      ),
      { name: "MongoServerError", code: 11000 },
    );
    const line = errorSummary(err);
    expect(line).toContain("MongoServerError [11000]");
    expect(line).toContain("dup key: {…}");
    expect(line).not.toContain("someone@example.com");
    expect(errorSummary(new Error("mail to a.b+c@mail.co failed"))).toBe(
      "Error: mail to <email> failed",
    );
  });

  it("caps the length and handles things that aren't errors", () => {
    expect(errorSummary(new Error("x".repeat(1000))).length).toBeLessThan(320);
    expect(errorSummary("plain")).toBe("string: plain");
    expect(errorSummary(null)).toBe("object: null");
  });
});
