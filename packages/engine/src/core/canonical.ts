/**
 * Canonical JSON (doc §3): object keys sorted, numbers rounded to 4 decimals, `undefined`
 * properties omitted, -0 written as 0. Two semantically equal brush configs always produce the
 * same string, and so the same hash, on every client.
 */
export function round4(n: number): number {
  const r = Math.round(n * 1e4) / 1e4;
  return Object.is(r, -0) ? 0 : r;
}

export function canonicalJSON(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "number":
      if (!Number.isFinite(value)) throw new TypeError("canonicalJSON: non-finite number");
      return JSON.stringify(round4(value));
    case "string":
    case "boolean":
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(",")}]`;
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj)
        .filter((k) => obj[k] !== undefined)
        .sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJSON(obj[k])}`).join(",")}}`;
    }
    default:
      throw new TypeError(`canonicalJSON: unsupported ${typeof value}`);
  }
}
