/**
 * The indexes the app's Mongoose models declare, per collection, written out so the
 * index script can run without the TypeScript models. `test/index-spec.test.ts` fails
 * if this drifts from the models.
 */
const nameCollation = { locale: "en", strength: 2 };
const PROJECT_OPEN_TTL_SECONDS = 365 * 24 * 60 * 60;
const ROOM_LIVE_TTL_SECONDS = 120;
const ROOM_PRESENCE_TTL_SECONDS = 90;
const REMINDER_TTL_SECONDS = 60 * 24 * 60 * 60;

/** @type {Record<string, Array<{ key: Record<string, 1 | -1>, options?: Record<string, unknown> }>>} */
export const INDEX_SPEC = {
  users: [
    { key: { email: 1 }, options: { unique: true } },
    {
      key: { username: 1 },
      options: {
        unique: true,
        partialFilterExpression: { username: { $type: "string" } },
        name: "username_unique",
      },
    },
  ],
  accounts: [
    { key: { userId: 1 } },
    { key: { provider: 1, providerAccountId: 1 }, options: { unique: true } },
  ],
  sessions: [
    { key: { userId: 1 } },
    { key: { sessionToken: 1 }, options: { unique: true } },
    { key: { expires: 1 }, options: { expireAfterSeconds: 0 } },
  ],
  projects: [
    { key: { ownerId: 1, deletedAt: 1, updatedAt: -1, _id: -1 } },
    { key: { ownerId: 1, deletedAt: 1, createdAt: -1, _id: -1 } },
    { key: { ownerId: 1, deletedAt: 1, name: 1, _id: 1 }, options: { collation: nameCollation } },
    { key: { "collaborators.userId": 1, deletedAt: 1, updatedAt: -1 } },
    {
      key: { archivedAt: 1, roomClosedAt: 1, _id: 1 },
      options: { partialFilterExpression: { roomId: { $type: "objectId" } } },
    },
    {
      key: { deletedAt: 1 },
      options: { partialFilterExpression: { deletedAt: { $type: "date" } } },
    },
  ],
  projectopens: [
    { key: { userId: 1, projectId: 1 }, options: { unique: true } },
    { key: { userId: 1, openedAt: -1, projectId: -1 } },
    { key: { projectId: 1 } },
    { key: { openedAt: 1 }, options: { expireAfterSeconds: PROJECT_OPEN_TTL_SECONDS } },
  ],
  // Draw-together rooms (models/Room.ts and friends). Never created automatically.
  rooms: [
    { key: { code: 1 }, options: { unique: true } },
    { key: { "participants.userId": 1, updatedAt: -1 } },
    { key: { expiresAt: 1 }, options: { expireAfterSeconds: 0 } },
  ],
  // One document per solo canvas, keyed by the project id; the daily job finds idle ones.
  canvasdocs: [{ key: { packedAt: 1, updatedAt: 1 } }],
  canvasupdates: [{ key: { projectId: 1, _id: 1 } }, { key: { projectId: 1, opIds: 1 } }],
  roomlive: [{ key: { createdAt: 1 }, options: { expireAfterSeconds: ROOM_LIVE_TTL_SECONDS } }],
  // The daily job (lib/maintenance): which reminders went out, and its own lease.
  reminders: [{ key: { sentAt: 1 }, options: { expireAfterSeconds: REMINDER_TTL_SECONDS } }],
  jobs: [],
  // Pro periods (stage C3, models/Subscription.ts). A provider's subscription id is unique.
  subscriptions: [
    { key: { userId: 1 } },
    {
      key: { provider: 1, externalId: 1 },
      options: {
        unique: true,
        partialFilterExpression: {
          provider: { $type: "string" },
          externalId: { $type: "string" },
        },
        name: "provider_external_unique",
      },
    },
  ],
  roompresence: [
    { key: { roomId: 1 } },
    { key: { seenAt: 1 }, options: { expireAfterSeconds: ROOM_PRESENCE_TTL_SECONDS } },
  ],
};
