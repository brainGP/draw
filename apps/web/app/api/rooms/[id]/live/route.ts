import { withRoute } from "@/lib/api/route";
import { roomLiveLimiter } from "@/lib/api/rate-limit";
import { LiveSliceInput, postLiveSlice } from "@/lib/rooms/live";

type Params = { id: string };

/** A slice of the stroke you're drawing right now, for the others to see as you draw. */
export const POST = withRoute<Params, typeof LiveSliceInput>(
  { body: LiveSliceInput },
  async ({ user, params, body }) => {
    roomLiveLimiter.check(user!.id);
    await postLiveSlice(user!.id, params.id, body);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  },
);
