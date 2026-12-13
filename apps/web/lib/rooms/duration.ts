/**
 * What someone typed into a time box, in seconds: "2" or "1.5" are minutes, "2:30" is
 * minutes and seconds, "45s" / "45 sec" are seconds, "3m" / "3 min" minutes.
 */
export function parseDuration(text: string): number | null {
  const t = text.trim().toLowerCase().replace(",", ".");
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^(\d{1,3}):(\d{1,2})$/))) return Number(m[1]) * 60 + Number(m[2]);
  if ((m = t.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?)$/))) return Math.round(Number(m[1]));
  if ((m = t.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?)?$/)))
    return Math.round(Number(m[1]) * 60);
  return null;
}
