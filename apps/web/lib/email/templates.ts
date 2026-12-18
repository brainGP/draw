import { formatRoomCode } from "@/lib/rooms/codes";

/** One room in a reminder email. */
export type ReminderItem =
  | { kind: "waiting"; roomName: string; code: string; others: number; closesIn: string }
  | { kind: "quiet"; roomName: string; code: string; closesIn: string };

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

/**
 * A room name as it may appear in an email: one line, no control characters or text-direction
 * marks (rooms named before names were checked may still hold them).
 */
const plain = (s: string) =>
  s.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").trim();

function line(item: ReminderItem): string {
  return item.kind === "waiting"
    ? `${item.others} ${item.others === 1 ? "friend is" : "friends are"} waiting in “${item.roomName}”. It closes in ${item.closesIn} unless you start it.`
    : `“${item.roomName}” has been quiet. It closes in ${item.closesIn} unless someone draws in it.`;
}

/**
 * The reminder email: every room that needs this person, in one message (at most one a
 * day). Plain words, a link to each room, and a link to stop these emails.
 */
export function reminderEmail(rawItems: ReminderItem[], site: URL, unsubscribeUrl: string) {
  const items = rawItems.map((i) => ({ ...i, roomName: plain(i.roomName) }));
  const subject =
    items.length === 1
      ? items[0].kind === "waiting"
        ? `Your friends are waiting in “${items[0].roomName}”`
        : `“${items[0].roomName}” closes in ${items[0].closesIn}`
      : `${items.length} of your rooms need you`;
  const link = (code: string) => new URL(`/room/${code}`, site).toString();
  const text = [
    ...items.map((i) => `${line(i)}\nOpen it: ${link(i.code)} (code ${formatRoomCode(i.code)})`),
    "",
    "Rooms close on their own when nothing happens in them. Drawings people made stay in their canvases.",
    `Stop these emails: ${unsubscribeUrl}`,
  ].join("\n\n");
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#1b1b2f">
${items
  .map(
    (i) =>
      `<p>${esc(line(i))}<br><a href="${esc(link(i.code))}">Open the room</a> · code ${esc(formatRoomCode(i.code))}</p>`,
  )
  .join("\n")}
<p style="color:#666;font-size:13px">Rooms close on their own when nothing happens in them. Drawings people made stay in their canvases.<br>
<a href="${esc(unsubscribeUrl)}" style="color:#666">Stop these emails</a></p>
</body></html>`;
  return { subject, text, html };
}
