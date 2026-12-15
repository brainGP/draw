// A load-generator thread (worker_threads): sends prepared strokes (live slices every
// 90 ms, then the finished stroke's canvas update) and listens to room streams, timing
// everything on an absolute clock (performance.timeOrigin + now) so threads agree.
import { parentPort, workerData } from "node:worker_threads";

// Each drawer and listener has its own `base` (server instance); `base` is the default.
const { base, drawers, listeners, startAt, endAt } = workerData;
const now = () => performance.timeOrigin + performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const out = {
  livePostMs: [],
  updatePostMs: [],
  status: {},
  relayMs: [],
  updateRelayMs: [],
  liveSent: [], // [roomId|strokeId|seq, t] for the main thread to match
  updSent: [], // [by, t]
  liveRecv: [], // [listenerRoomId, strokeId|seq, t, listenerId]
  liveFailed: [], // roomId|strokeId|seq of slices the server refused
  updRecv: [], // [listenerId, by, t]
  sseBytes: 0,
  helloMs: [],
  streamErrors: 0,
};
const count = (k) => (out.status[k] = (out.status[k] ?? 0) + 1);

async function post(cookie, path, body, type, at = base) {
  const t0 = now();
  try {
    const res = await fetch(at + path, {
      method: "POST",
      headers: {
        cookie: `authjs.session-token=${cookie}`,
        origin: at,
        "content-type": type,
      },
      body,
    });
    await res.arrayBuffer();
    return { status: res.status, ms: now() - t0 };
  } catch (err) {
    return { status: 0, ms: now() - t0, error: err?.cause?.code ?? err?.name };
  }
}

async function listen(l) {
  const ac = new AbortController();
  const opened = now();
  const stop = setTimeout(() => ac.abort(), Math.max(1000, endAt + 3000 - now()));
  try {
    const res = await fetch(`${l.base ?? base}/api/rooms/${l.roomId}/stream`, {
      headers: { cookie: `authjs.session-token=${l.cookie}`, accept: "text/event-stream" },
      signal: ac.signal,
    });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let hello = false;
    const seen = new Map();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!l.measured && hello) {
        out.sseBytes += value.byteLength;
        continue;
      }
      out.sseBytes += value.byteLength;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let type = "";
        let data = "";
        for (const line of chunk.split("\n")) {
          if (line.startsWith("event: ")) type = line.slice(7);
          else if (line.startsWith("data: ")) data += line.slice(6);
        }
        if (type === "hello" && !hello) {
          hello = true;
          out.helloMs.push(now() - opened);
        } else if (type === "live") {
          const d = JSON.parse(data);
          out.liveRecv.push([l.roomId, `${d.strokeId}|${d.seq}`, now(), l.userId]);
        } else if (type === "update") {
          const d = JSON.parse(data);
          if (d.by && d.by !== l.userId) {
            const n = seen.get(d.by) ?? 0;
            seen.set(d.by, n + 1);
            out.updRecv.push([l.userId, d.by, n, now()]);
          }
        }
      }
    }
  } catch (err) {
    if (err?.name !== "AbortError") out.streamErrors++;
  } finally {
    clearTimeout(stop);
    ac.abort();
  }
}

async function draw(d) {
  await sleep(Math.max(0, startAt - now()) + Math.random() * 900);
  let k = 0;
  while (now() < endAt && k < d.strokes.length) {
    const s = d.strokes[k++];
    for (let seq = 0; seq < s.slices.length; seq++) {
      out.liveSent.push([`${d.roomId}|${s.strokeId}|${seq}`, now()]);
      const tick = sleep(90);
      void post(
        d.cookie,
        `/api/rooms/${d.roomId}/live`,
        JSON.stringify({
          projectId: d.canvasId,
          strokeId: s.strokeId,
          seq,
          pts: s.slices[seq],
          style: { color: 0x2f6bff, size: 12, opacity: 1, erase: false },
          done: seq === s.slices.length - 1,
        }),
        "application/json",
        d.base ?? base,
      ).then((r) => {
        out.livePostMs.push(r.ms);
        if (r.status !== 204) out.liveFailed.push(`${d.roomId}|${s.strokeId}|${seq}`);
        count(`live ${r.status}${r.error ? ` ${r.error}` : ""}`);
      });
      await tick;
    }
    out.updSent.push([d.userId, now()]);
    const r = await post(
      d.cookie,
      `/api/projects/${d.canvasId}/updates`,
      Buffer.from(s.update, "base64"),
      "application/octet-stream",
      d.base ?? base,
    );
    out.updatePostMs.push(r.ms);
    count(`update ${r.status}${r.error ? ` ${r.error}` : ""}`);
    await sleep(400 + Math.random() * 300);
  }
}

// Open a few at a time: a burst of new connections overflows the OS accept queue
// (macOS: kern.ipc.somaxconn = 128) and shows up as resets that are about the test machine.
const ls = listeners.map((l, i) => sleep(i * 12).then(() => listen(l)));
await sleep(Math.max(0, startAt - now()));
await Promise.all(drawers.map(draw));
await sleep(Math.max(0, endAt + 3000 - now()));
await Promise.allSettled(ls);
parentPort.postMessage(out);
