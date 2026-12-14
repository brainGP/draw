import { withRoute } from "@/lib/api/route";
import { roomJoinLimiter } from "@/lib/api/rate-limit";
import { JoinRoomInput } from "@/lib/rooms/schemas";
import { joinRoom } from "@/lib/rooms/service";

/** Joins a room by its code (signed-in users only). */
export const POST = withRoute({ body: JoinRoomInput }, async ({ user, body }) => {
  roomJoinLimiter.check(user!.id);
  // In, or (after the start) asked: the host lets them in from the room.
  const result = await joinRoom(user!, body.code, {
    passcode: body.passcode,
    ask: body.ask,
  });
  return Response.json(result, {
    status: "pending" in result ? 202 : 200,
    headers: { "Cache-Control": "private, no-store" },
  });
});
