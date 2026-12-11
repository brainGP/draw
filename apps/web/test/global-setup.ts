import { MongoMemoryServer } from "mongodb-memory-server";

/** Downloads the mongod test binary once, before test files run in parallel. */
export default async function setup() {
  const server = await MongoMemoryServer.create();
  await server.stop();
}
