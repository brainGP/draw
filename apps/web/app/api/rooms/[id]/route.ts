import { withRoute } from "@/lib/api/route";
import { roomActionLimiter } from "@/lib/api/rate-limit";
import { RoomActionInput } from "@/lib/rooms/schemas";
import { getRoom, roomAction } from "@/lib/rooms/service";

type Params = { id: string };
const noStore = { "Cache-Control": "private, no-store" };

export const GET = withRoute<Params>({}, async ({ user, params }) => {
  return Response.json({ room: await getRoom(user!.id, params.id) }, { headers: noStore });
});

/** Host controls (settings, start, next round, pause, resume, end, remove) and leave. */
export const PATCH = withRoute<Params, typeof RoomActionInput>(
  { body: RoomActionInput },
  async ({ user, params, body }) => {
    roomActionLimiter.check(user!.id);
    const room = await roomAction(user!, params.id, body);
    return Response.json({ room }, { headers: noStore });
  },
);
