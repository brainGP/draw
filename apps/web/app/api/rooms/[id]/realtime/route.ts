import { withRoute } from "@/lib/api/route";
import { ApiError } from "@/lib/api/errors";
import { realtimeTicketLimiter } from "@/lib/api/rate-limit";
import { realtimeEnv, signTicket } from "@/lib/realtime/tickets";
import { getRoomForParticipant } from "@/lib/rooms/service";

type Params = { id: string };

/**
 * A ticket for the realtime service's socket to this room (members only). 404 when the
 * service is off: the browser then sends strokes in progress with POST /live.
 */
export const POST = withRoute<Params>({}, async ({ user, params }) => {
  const rt = realtimeEnv();
  if (!rt) throw new ApiError(404, "REALTIME_OFF", "The realtime service is off");
  realtimeTicketLimiter.check(user!.id);
  const room = await getRoomForParticipant(user!.id, params.id);
  const roomId = room._id.toString();
  return Response.json(
    { url: `${rt.url}/rooms/${roomId}`, ticket: signTicket(rt.secret, roomId, user!.id) },
    { headers: { "Cache-Control": "no-store" } },
  );
});
