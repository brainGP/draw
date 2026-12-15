import { z } from "zod";
import { withRoute } from "@/lib/api/route";
import { ApiError } from "@/lib/api/errors";
import { liveGrantLimiter } from "@/lib/api/rate-limit";
import { realtimeEnv, signGrant } from "@/lib/realtime/tickets";
import { liveGrantFor } from "@/lib/rooms/live";

type Params = { id: string };
const Body = z.object({ projectId: z.string().regex(/^[a-f0-9]{24}$/) }).strict();

/**
 * A draw grant: the realtime service accepts your strokes in progress for this canvas until
 * it expires. The same rules as POST /live decide (lib/rooms/live.ts).
 */
export const POST = withRoute<Params, typeof Body>(
  { body: Body },
  async ({ user, params, body }) => {
    const rt = realtimeEnv();
    if (!rt) throw new ApiError(404, "REALTIME_OFF", "The realtime service is off");
    liveGrantLimiter.check(user!.id);
    const { roomId, ttlMs, audience } = await liveGrantFor(user!.id, params.id, body.projectId);
    return Response.json(
      {
        grant: signGrant(rt.secret, roomId, user!.id, body.projectId, ttlMs, Date.now(), audience),
        ttlMs,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  },
);
