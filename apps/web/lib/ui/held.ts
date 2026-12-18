/**
 * What a closing pop-up keeps showing. While open (or when it keeps its own state) it follows
 * `live`; once closed it keeps the values it had when last open, so the closing animation
 * shows the pop-up as it was, not one emptied the moment it was dismissed.
 *
 * Returns the values to remember from now on: `held` itself when nothing changed, so a
 * component can store it without re-rendering forever.
 */
export function nextHeld<T extends Record<string, unknown>>(
  held: T,
  live: T,
  open: boolean | undefined,
): T {
  if (open === false) return held;
  return Object.keys(live).some((k) => live[k] !== held[k]) ? live : held;
}
