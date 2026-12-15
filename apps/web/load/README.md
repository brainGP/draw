# Load and device tests

These are not part of `npm test`. Each run starts its own world:

- a MongoDB in-memory replica set with the real indexes;
- a throw-away local `redis-server` (needs Redis installed);
- `next start` on the production build, on `LOAD_PORT` (default 3219);
- bots as users with sessions in that test database.

They never touch a real database, and a run refuses to start if the port is in use. Results and analysis are in [docs/PERFORMANCE.md](../../../docs/PERFORMANCE.md).

```sh
npm run build                      # the server under test is the production build
npm run test:load -- load/rooms.load.ts
```

| File              | What it does                                                                                                                                                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rooms.load.ts`   | Server load. `LOAD_SCENARIO=draw` (default): rooms of bots drawing non-stop, measuring live relay latency, request latency and server/Mongo CPU. `idle`: many connected people, a settings fan-out, then a reconnect storm. `game`: a full room voting or submitting at the same moment. |
| `browser.load.ts` | A real browser as the host of a 16-person room while bots draw. Reports fps, frame times, long tasks and heap, per browser and device profile.                                                                                                                                           |
| `ui16.load.ts`    | Every phase of every game with 16 people, screenshotted on a phone and a desktop, with anything wider than the screen flagged.                                                                                                                                                           |
| `harness.ts`      | The world (server, database, bots), the stroke builder, and the samplers.                                                                                                                                                                                                                |
| `worker.mjs`      | Load threads: they draw and listen.                                                                                                                                                                                                                                                      |
| `eventloop.cjs`   | Preloaded into the server: event-loop delay and heap, once a second.                                                                                                                                                                                                                     |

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
