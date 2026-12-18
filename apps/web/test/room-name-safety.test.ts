import { describe, expect, it } from "vitest";
import { reminderEmail } from "@/lib/email/templates";
import { roomName } from "@/lib/rooms/schemas";

describe("room names", () => {
  it("accept ordinary names, emoji and other scripts", () => {
    for (const ok of ["Friday sketch", "Зураг 🎨", "日本語の部屋", "A–B (draft)"]) {
      expect(roomName.safeParse(ok).success).toBe(true);
    }
  });

  it("refuse line breaks, control characters and text-direction marks", () => {
    for (const bad of ["Line\nbreak", "Tab\there", "Bell\u0007", "abc\u202Egnp.exe", "x\u2066y"]) {
      expect(roomName.safeParse(bad).success).toBe(false);
    }
  });
});

describe("reminder emails", () => {
  it("keep a stored room name to one plain line in the subject and body", () => {
    const { subject, text, html } = reminderEmail(
      [{ kind: "quiet", roomName: "Hi\r\nBcc: x\u202E", code: "K7MQ2XDP", closesIn: "2 days" }],
      new URL("https://canvastogether.com"),
      "https://canvastogether.com/api/email/unsubscribe?u=1&t=2",
    );
    expect(subject).not.toMatch(/[\r\n\u202E]/);
    expect(subject).toContain("Hi Bcc: x");
    expect(text).not.toContain("\u202E");
    expect(html).not.toMatch(/Hi\r?\n/);
  });
});
