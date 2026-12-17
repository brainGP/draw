import { afterEach, expect, it, vi } from "vitest";
import { Types } from "mongoose";

const f = vi.hoisted(() => ({
  hubClose: vi.fn(),
  busClose: vi.fn(),
  join: vi.fn(),
  room: vi.fn(),
}));
vi.mock("@/lib/api/route", () => ({ withRoute: (_opts: unknown, handler: unknown) => handler }));
vi.mock("@/lib/rooms/service", () => ({
  getRoomForParticipant: f.room,
  toRoomDTO: (r: unknown) => r,
}));
vi.mock("@/lib/sync/hub", () => ({
  roomHub: {
    available: true,
    subscribe: () => ({ close: f.hubClose, ready: Promise.resolve(true) }),
  },
}));
vi.mock("@/lib/realtime/bus", () => ({
  roomBus: () => ({
    healthy: true,
    subscribe: () => ({ close: f.busClose, ready: Promise.resolve(true) }),
  }),
}));
vi.mock("@/lib/realtime/presence", () => ({
  joinPresence: f.join,
  onlineKeys: async () => [],
  PRESENCE_BEAT_MS: 30000,
}));
const { GET } = await import("@/app/api/rooms/[id]/stream/route");
const handler = GET as unknown as (p: {
  req: Request;
  params: { id: string };
  user: { id: string };
}) => Promise<Response>;
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});
const setup = () => {
  const id = new Types.ObjectId().toString(),
    user = new Types.ObjectId().toString();
  f.room.mockResolvedValue({ _id: new Types.ObjectId(id), participants: [{ userId: user }] });
  const controller = new AbortController();
  const call = () =>
    handler({
      req: new Request(`http://localhost/api/rooms/${id}/stream`, { signal: controller.signal }),
      params: { id },
      user: { id: user },
    });
  return { controller, call };
};

it("an already-aborted request closes subscriptions without presence or timers", async () => {
  vi.useFakeTimers();
  const { controller, call } = setup();
  controller.abort();
  const response = await call();
  expect(f.hubClose).toHaveBeenCalledOnce();
  expect(f.busClose).toHaveBeenCalledOnce();
  expect(f.join).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  expect((await response.body!.getReader().read()).done).toBe(true);
});

it("abort during deferred presence join releases the late handle exactly once", async () => {
  const { controller, call } = setup();
  let finish!: (p: { key: string; beat: () => Promise<void>; leave: () => Promise<void> }) => void;
  f.join.mockReturnValueOnce(new Promise((r) => (finish = r)));
  const leave = vi.fn(async () => {});
  const response = await call();
  await vi.waitFor(() => expect(f.join).toHaveBeenCalledOnce());
  controller.abort();
  finish({ key: "late", beat: async () => {}, leave });
  await vi.waitFor(() => expect(leave).toHaveBeenCalledOnce());
  await response.body!.cancel();
  expect(f.hubClose).toHaveBeenCalledOnce();
  expect(f.busClose).toHaveBeenCalledOnce();
});
