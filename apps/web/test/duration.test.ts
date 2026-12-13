import { describe, expect, it } from "vitest";
import { parseDuration } from "@/lib/rooms/duration";

describe("parseDuration (typed time boxes)", () => {
  it("reads plain numbers as minutes", () => {
    expect(parseDuration("2")).toBe(120);
    expect(parseDuration("1.5")).toBe(90);
    expect(parseDuration("1,5")).toBe(90);
    expect(parseDuration(" 3 ")).toBe(180);
  });
  it("reads minutes:seconds", () => {
    expect(parseDuration("2:30")).toBe(150);
    expect(parseDuration("0:45")).toBe(45);
    expect(parseDuration("10:05")).toBe(605);
  });
  it("reads units", () => {
    expect(parseDuration("45s")).toBe(45);
    expect(parseDuration("45 sec")).toBe(45);
    expect(parseDuration("3m")).toBe(180);
    expect(parseDuration("3 min")).toBe(180);
    expect(parseDuration("2 Minutes")).toBe(120);
  });
  it("refuses anything else", () => {
    for (const t of ["", "abc", "2:3:4", "-1", "1:xx", "2 hours"])
      expect(parseDuration(t)).toBeNull();
  });
});
