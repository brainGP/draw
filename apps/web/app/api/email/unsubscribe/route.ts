import { isValidObjectId, Types } from "mongoose";
import { connectDB } from "@/lib/db/connect";
import { validUnsubscribeToken } from "@/lib/email/unsubscribe";
import { User } from "@/models/User";

/**
 * The "Stop these emails" link in reminder emails: `?u=<userId>&t=<token>` (signed, see
 * lib/email/unsubscribe.ts). GET only shows a button (mail scanners open links on their
 * own); POST turns reminder emails off. Mail apps' own unsubscribe button POSTs here
 * directly (List-Unsubscribe-Post, RFC 8058). No sign-in needed: the token is the proof.
 */
function page(body: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Email reminders</title></head><body><main>${body}</main></body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}

function who(req: Request): string | null {
  const url = new URL(req.url);
  const u = url.searchParams.get("u") ?? "";
  const t = url.searchParams.get("t") ?? "";
  if (!isValidObjectId(u) || t.length > 64 || !validUnsubscribeToken(u, t)) return null;
  return u;
}

const BAD =
  "<h1>This link doesn't work</h1><p>Turn reminder emails off on your Profile page instead.</p>";

export async function GET(req: Request) {
  const u = who(req);
  if (!u) return page(BAD, 400);
  // The form posts back only the two checked values, never anything else from the link.
  const t = new URL(req.url).searchParams.get("t")!;
  const action = `/api/email/unsubscribe?${new URLSearchParams({ u, t })}`.replace(/&/g, "&amp;");
  return page(
    `<h1>Stop reminder emails?</h1><p>CanvasTogether won't email you when your rooms go quiet. You can turn them back on from your Profile page.</p><form method="post" action="${action}"><button type="submit">Stop reminder emails</button></form>`,
  );
}

export async function POST(req: Request) {
  const u = who(req);
  if (!u) return page(BAD, 400);
  await connectDB();
  await User.updateOne({ _id: new Types.ObjectId(u) }, { $set: { emailReminders: false } });
  return page(
    "<h1>Reminder emails are off</h1><p>You can turn them back on from your Profile page.</p>",
  );
}
