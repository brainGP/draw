import { describe, expect, it } from "vitest";
import { MIGRATIONS, runMigrations, type Migration } from "../src/doc/migrations";
import { DEFAULT_LAYER_ID } from "../src/doc/store";
import { newStore } from "./fixtures/doc";

describe("migrations (doc §7)", () => {
  it("schema 1 is current: nothing to run", () => {
    expect(Object.keys(MIGRATIONS)).toEqual([]);
    expect(runMigrations(newStore())).toEqual({ from: 1, to: 1, ran: [] });
  });

  it("runs steps in order, in one non-undoable transaction, and is idempotent", () => {
    const s = newStore();
    const table: Record<number, Migration> = {
      1: (t) => t.meta.set("migratedTo2", true),
      2: (t) => t.meta.set("migratedTo3", true),
    };
    let txns = 0;
    s.doc.on("afterTransaction", () => txns++);
    expect(runMigrations(s, { table, target: 3 })).toEqual({ from: 1, to: 3, ran: [1, 2] });
    expect(txns).toBe(1);
    expect(s.doc.getMap("meta").get("schemaVersion")).toBe(3);
    expect(s.canUndo()).toBe(false);
    expect(runMigrations(s, { table, target: 3 })).toEqual({ from: 3, to: 3, ran: [] });
    expect(s.layers()[0].id).toBe(DEFAULT_LAYER_ID);
  });

  it("refuses to run with a gap in the table, and never downgrades", () => {
    const s = newStore();
    expect(() => runMigrations(s, { table: { 2: () => {} }, target: 3 })).toThrow(
      /from schema version 1/,
    );
    expect(s.doc.getMap("meta").get("schemaVersion")).toBe(1);
    expect(runMigrations(s, { table: {}, target: 0 })).toEqual({ from: 1, to: 1, ran: [] });
  });
});
