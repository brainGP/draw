/**
 * Development only. yjs (13.6) deep-freezes every value it decodes when NODE_ENV is
 * "development", and `Object.freeze` throws on a non-empty typed array, such as the
 * `samples` (Uint8Array) of every stroke record. Under `next dev` the server could then
 * read no canvas update at all ("Not a canvas update"). Typed arrays can't be frozen
 * anyway, so they're returned as they are. Production builds never freeze, so nothing
 * changes there. Runs before any route loads, so lib0 picks up this `Object.freeze`.
 */
export function register() {
  if (process.env.NODE_ENV !== "development" || process.env.NEXT_RUNTIME !== "nodejs") return;
  const freeze = Object.freeze;
  if ((freeze as { __dtTypedArraySafe?: true }).__dtTypedArraySafe) return;
  const safe = <T>(o: T): Readonly<T> => (ArrayBuffer.isView(o) ? o : freeze(o));
  Object.defineProperty(safe, "__dtTypedArraySafe", { value: true });
  Object.freeze = safe as typeof Object.freeze;
}
