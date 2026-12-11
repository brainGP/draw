import { SCHEMA_VERSION } from "./types";
import type { YDocStore } from "./store";

/**
 * Document migrations (doc §7): pure functions vN → vN+1, run in ONE transaction with origin
 * "migration" (never undoable), idempotent because each step is guarded by `schemaVersion`.
 * Schema version 1 is the first version, so the table is empty today; the runner is tested
 * with injected steps so the mechanism is proven before the first real migration exists.
 */
export type Migration = (types: YDocStore["_types"]) => void;
export const MIGRATIONS: Readonly<Record<number, Migration>> = {};

export type MigrationResult = { from: number; to: number; ran: number[] };

export function runMigrations(
  store: YDocStore,
  {
    table = MIGRATIONS,
    target = SCHEMA_VERSION,
  }: { table?: Readonly<Record<number, Migration>>; target?: number } = {},
): MigrationResult {
  const read = () => store._types.meta.get("schemaVersion");
  const from = read();
  if (typeof from !== "number") return { from: 0, to: 0, ran: [] }; // not initialized: nothing to do
  if (from >= target) return { from, to: from, ran: [] }; // current, or newer (read-only, never downgraded)
  for (let v = from; v < target; v++) {
    if (!table[v]) throw new Error(`no migration from schema version ${v}`);
  }
  const ran: number[] = [];
  store._transactRaw("migration", () => {
    for (let v = read() as number; v < target; v++) {
      table[v](store._types);
      store._types.meta.set("schemaVersion", v + 1);
      ran.push(v);
    }
  });
  return { from, to: read() as number, ran };
}
