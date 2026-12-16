/**
 * Tiny structural validators for the document records.
 *
 * Why not zod: docs D2 limits the engine's runtime dependencies to `yjs` and `y-indexeddb`.
 * These checks implement the same rules the format doc assigns to "zod schemas" (§9), with
 * precise error paths, and stay dependency-free so they can also run in workers.
 */
export type Check = (v: unknown, path: string, errs: string[]) => void;

const push = (errs: string[], path: string, msg: string) =>
  errs.push(`${path || "(root)"}: ${msg}`);

export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);

export const num =
  (min: number, max: number, { int = false } = {}): Check =>
  (v, p, e) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return push(e, p, "expected a number");
    if (int && !Number.isInteger(v)) return push(e, p, "expected an integer");
    if (v < min || v > max) push(e, p, `out of range ${min}…${max}`);
  };

export const int = (min: number, max: number) => num(min, max, { int: true });

export const bool: Check = (v, p, e) => {
  if (typeof v !== "boolean") push(e, p, "expected a boolean");
};

export const str =
  (min: number, max: number, re?: RegExp): Check =>
  (v, p, e) => {
    if (typeof v !== "string") return push(e, p, "expected a string");
    if (v.length < min || v.length > max) return push(e, p, `length outside ${min}…${max}`);
    if (re && !re.test(v)) push(e, p, "invalid format");
  };

export const oneOf =
  <T extends string>(...values: T[]): Check =>
  (v, p, e) => {
    if (!values.includes(v as T)) push(e, p, `expected one of ${values.join(", ")}`);
  };

export const literal =
  (value: unknown): Check =>
  (v, p, e) => {
    if (v !== value) push(e, p, `expected ${JSON.stringify(value)}`);
  };

export const bytes =
  (min: number, max: number): Check =>
  (v, p, e) => {
    if (!(v instanceof Uint8Array)) return push(e, p, "expected bytes");
    if (v.byteLength < min || v.byteLength > max) push(e, p, `byte length outside ${min}…${max}`);
  };

export const tuple =
  (...items: Check[]): Check =>
  (v, p, e) => {
    if (!Array.isArray(v) || v.length !== items.length)
      return push(e, p, `expected ${items.length} items`);
    items.forEach((c, i) => c(v[i], `${p}[${i}]`, e));
  };

export const arrayOf =
  (item: Check, min: number, max: number): Check =>
  (v, p, e) => {
    if (!Array.isArray(v)) return push(e, p, "expected an array");
    if (v.length < min || v.length > max) return push(e, p, `length outside ${min}…${max}`);
    v.forEach((x, i) => item(x, `${p}[${i}]`, e));
  };

export const optional =
  (c: Check): Check =>
  (v, p, e) => {
    if (v !== undefined) c(v, p, e);
  };

/** Strict object: unknown keys are errors (records are immutable and fully specified). */
export const object =
  (shape: Record<string, Check>): Check =>
  (v, p, e) => {
    if (!isObj(v)) return push(e, p, "expected an object");
    for (const k of Object.keys(v))
      if (!Object.prototype.hasOwnProperty.call(shape, k))
        push(e, p ? `${p}.${k}` : k, "unknown key");
    for (const [k, c] of Object.entries(shape)) c(v[k], p ? `${p}.${k}` : k, e);
  };

export const anyOf =
  (...checks: Check[]): Check =>
  (v, p, e) => {
    for (const c of checks) {
      const local: string[] = [];
      c(v, p, local);
      if (local.length === 0) return;
    }
    push(e, p, "matches no allowed shape");
  };

export type Result<T> = { ok: true; value: T } | { ok: false; errors: string[] };

export function run<T>(check: Check, v: unknown): Result<T> {
  const errors: string[] = [];
  check(v, "", errors);
  return errors.length ? { ok: false, errors } : { ok: true, value: v as T };
}
