/**
 * A one-line description of an error that is safe to write to the server logs: its name, its
 * code and its message, with email addresses and the value of a MongoDB duplicate key taken
 * out, at most 300 characters. A driver or library error can quote what a person typed or
 * stored (an email address in a duplicate-key error, for example), and logs are kept by the
 * hosting provider, so raw messages never go there.
 */
const EMAIL = /[^\s@"'<>(){}[\],;:]+@[^\s@"'<>(){}[\],;:]+\.[a-z]{2,}/gi;
const DUP_KEY = /dup key: \{[\s\S]*?\}(?=\s*$|,|\s)/gi;
const MAX = 300;

export function errorSummary(err: unknown): string {
  const name = err instanceof Error ? err.name || "Error" : typeof err;
  const rawCode = (err as { code?: unknown } | null | undefined)?.code;
  const code =
    typeof rawCode === "string" || typeof rawCode === "number" ? ` [${String(rawCode)}]` : "";
  let text = err instanceof Error ? err.message : String(err);
  text = text.replace(DUP_KEY, "dup key: {…}").replace(EMAIL, "<email>");
  if (text.length > MAX) text = `${text.slice(0, MAX)}…`;
  return `${name}${code}: ${text}`;
}
