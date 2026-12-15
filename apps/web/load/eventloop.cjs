/* eslint-disable @typescript-eslint/no-require-imports -- a plain CommonJS preload */
// Preloaded into the server under load (NODE_OPTIONS=--require): writes the event loop
// delay (how late timers and I/O callbacks run) and heap use to LOAD_ELD_FILE once a second.
const { monitorEventLoopDelay } = require("node:perf_hooks");
const { appendFileSync } = require("node:fs");
const file = process.env.LOAD_ELD_FILE;
if (file) {
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  setInterval(() => {
    const ms = (v) => Math.round(v / 1e4) / 100;
    const mem = process.memoryUsage();
    appendFileSync(
      file,
      JSON.stringify({
        t: Date.now(),
        p50: ms(h.percentile(50)),
        p99: ms(h.percentile(99)),
        max: ms(h.max),
        heapMb: Math.round(mem.heapUsed / 1048576),
        rssMb: Math.round(mem.rss / 1048576),
      }) + "\n",
    );
    h.reset();
  }, 1000).unref();
}
