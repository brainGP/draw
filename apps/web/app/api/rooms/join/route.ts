import { withRoute } from "@/lib/api/route";
import { roomJoinLimiter } from "@/lib/api/rate-limit";
import { JoinRoomInput } from "@/lib/rooms/schemas";
import { joinRoom } from "@/lib/rooms/service";

/** Joins a room by its code (signed-in users only). */
export const POST = withRoute({ body: JoinRoomInput }, async ({ user, body }) => {
  roomJoinLimiter.check(user!.id);
  const room = await joinRoom(user!, body.code);
  return Response.json({ room }, { headers: { "Cache-Control": "private, no-store" } });
});
