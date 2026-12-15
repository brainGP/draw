import { Types } from "mongoose";
import { z } from "zod";
import { withRoute } from "@/lib/api/route";
import { connectDB } from "@/lib/db/connect";
import { User } from "@/models/User";

/** PUT /api/me/email-reminders { on } → { on }: emails about your rooms going quiet. */
export const PUT = withRoute(
  { auth: true, body: z.object({ on: z.boolean() }) },
  async ({ user, body }) => {
    await connectDB();
    await User.updateOne(
      { _id: new Types.ObjectId(user!.id) },
      { $set: { emailReminders: body.on } },
    );
    return Response.json({ on: body.on }, { headers: { "Cache-Control": "private, no-store" } });
  },
);
