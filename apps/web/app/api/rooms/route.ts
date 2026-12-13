import { withRoute } from "@/lib/api/route";
import { roomCreateLimiter } from "@/lib/api/rate-limit";
import { CreateRoomInput } from "@/lib/rooms/schemas";
import { createRoom, listMyRooms } from "@/lib/rooms/service";

const noStore = { "Cache-Control": "private, no-store" };

/** Rooms you're in that haven't ended ("Your rooms" on the canvases page). */
export const GET = withRoute({}, async ({ user }) => {
  return Response.json({ rooms: await listMyRooms(user!.id) }, { headers: noStore });
});

/** Creates a room; you're its host and first participant. */
export const POST = withRoute({ body: CreateRoomInput }, async ({ user, body }) => {
  roomCreateLimiter.check(user!.id);
  const room = await createRoom(user!, body);
  return Response.json({ room }, { status: 201, headers: noStore });
});
