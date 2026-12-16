# Load and device tests

These are not part of `npm test`. The room/browser runs start their own world:

- a MongoDB in-memory replica set with the real indexes;
- a throw-away local `redis-server` (needs Redis installed);
- `next start` on the production build, on `LOAD_PORT` (default 3219);
- bots as users with sessions in that test database.

They never touch a production database, and a run refuses to start if the port is in use. Results and analysis are in [docs/PERFORMANCE.md](../../../docs/PERFORMANCE.md).

Here, "in-memory" names the test orchestrator: it launches a real local `mongod` with WiredTiger and replica-set transactions, not a mocked database. It never uses Atlas. `canvas-validation.load.ts` needs only that isolated MongoDB process (no Redis, Next server or production build). It samples 64-layer histories with 100/1,000/5,000 operations and four concurrent appends; these finite workloads establish no production resource limits. See [C2-A stabilization](../../../docs/perf/C2A_STABILIZATION.md).

```sh
npm run build                      # the server under test is the production build
npm run test:load -w web -- load/rooms.load.ts
# No production build needed for isolated canvas-state measurements:
LOAD_OUT=/tmp/drawtogether-canvas-resources.json npm run test:load -w web -- load/canvas-validation.load.ts
```

| File                        | What it does                                                                                                                                                                                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rooms.load.ts`             | Server load. `LOAD_SCENARIO=draw` (default): rooms of bots drawing non-stop, measuring live relay latency, request latency and server/Mongo CPU. `idle`: many connected people, a settings fan-out, then a reconnect storm. `game`: a full room voting or submitting at the same moment. |
| `browser.load.ts`           | A real browser as the host of a 16-person room while bots draw. Reports fps, frame times, long tasks and heap, per browser and device profile.                                                                                                                                           |
| `ui16.load.ts`              | Every phase of every game with 16 people, screenshotted on a phone and a desktop, with anything wider than the screen flagged.                                                                                                                                                           |
| `canvas-validation.load.ts` | Real MongoDB persistence and concurrent C2-A validation with finite compressed histories; reports materialization CPU, wall time, process memory and append latency. Optional `LOAD_OUT` saves JSON.                                                                                     |
| `harness.ts`                | The world (server, database, bots), the stroke builder, and the samplers.                                                                                                                                                                                                                |
| `worker.mjs`                | Load threads: they draw and listen.                                                                                                                                                                                                                                                      |
| `eventloop.cjs`             | Preloaded into the server: event-loop delay and heap, once a second.                                                                                                                                                                                                                     |

## Settings

| Variable                          | Default                        | Used by        | Meaning                                                                                                             |
| --------------------------------- | ------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------- |
| `LOAD_SCENARIO`                   | `draw`                         | rooms          | `draw`, `idle` or `game`                                                                                            |
| `ROOMS`, `PLAYERS`                | 1, 16                          | rooms          | Room count and people per room                                                                                      |
| `DRAWERS`                         | everyone (rooms), 15 (browser) | rooms, browser | People per room drawing at once                                                                                     |
| `DURATION`                        | 20 (rooms), 15 (browser)       | rooms, browser | Seconds of drawing                                                                                                  |
| `ROOM_MODE`                       | `shared`                       | rooms, browser | `shared` or `side-by-side`                                                                                          |
| `LIGHT`                           | on                             | rooms          | `0` makes every listener parse every event (heavier on the generator)                                               |
| `WORKERS`                         | 4                              | rooms          | Load threads                                                                                                        |
| `POOL`                            | app default (10)               | all            | The server's `MONGODB_MAX_POOL_SIZE`                                                                                |
| `BROWSERS`                        | `chromium`                     | browser        | Any of `chromium,webkit,firefox`                                                                                    |
| `PROFILES`                        | `desktop`                      | browser        | `desktop,laptop,phone-mid,phone-low,iphone,ipad`. The phone CPU slowdown is Chromium only.                          |
| `GPU`                             | off                            | browser        | `1`: Chromium uses the real GPU (headless defaults to software WebGL)                                               |
| `PAGE_PROFILE`                    | off                            | browser        | A path prefix: writes a Chromium CPU profile of the page                                                            |
| `MODES`                           | all                            | ui16           | Room modes to walk through                                                                                          |
| `LOAD_SHOTS`                      | —                              | browser, ui16  | Folder for screenshots                                                                                              |
| `LOAD_OUT`                        | —                              | all            | JSON results file                                                                                                   |
| `LOAD_TMP`                        | `/tmp`                         | all            | Where the event-loop log goes                                                                                       |
| `INSTANCES`                       | 1                              | all            | Server instances (ports LOAD_PORT, LOAD_PORT+1, …) sharing one local Redis; each room's people are spread over them |
| `REDIS_OUTAGE`, `REDIS_OUTAGE_MS` | —                              | rooms (draw)   | Stops Redis that many seconds into the drawing, for that long (default 3000 ms)                                     |
| `LOAD_PORT`                       | 3219                           | all            | Server port                                                                                                         |
| `LOAD_NODE_OPTIONS`               | —                              | all            | Extra server flags, such as `--cpu-prof --cpu-prof-dir=…`                                                           |
| `LOAD_SERVER_LOGS`                | off                            | all            | `1` shows the server's output                                                                                       |

## Reading results

- **Lost / duplicated / leaked**: every accepted live slice is matched against every measured listener in its room (lost), counted again if it arrives twice (duplicated), and flagged if it reaches a listener in another room (leaked).
- **Relay latency** is from a bot sending a live slice to every other bot in the room receiving it. One clock is used for both ends.
- The generator runs on the same machine as the server. Its CPU use is reported as `generator`; when it is high, the server numbers are pessimistic.
- **macOS** accepts only 128 pending connections. `ECONNRESET` or status 0 during bursts of more than about 128 new connections comes from the test machine. Ramp up, or run on Linux with a larger `somaxconn`.
