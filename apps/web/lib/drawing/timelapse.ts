/**
 * Timelapse videos: a canvas redrawn in the order it was made, saved as an MP4.
 *
 * The drawing is replayed in this browser from the canvas's own ops (see the engine's
 * `planTimelapse`): every frame is the real renderer's output at video size, so it looks
 * exactly like the canvas, never a blurry screen recording, and it takes seconds, not the
 * length of the drawing. Frames are H.264-encoded with WebCodecs and packed by our MP4
 * writer. Browsers without a usable H.264 encoder record the same frames with
 * MediaRecorder instead (in real time, so it takes as long as the video).
 *
 * Each frame: the canvas on the light results backdrop, who's drawing (their colour and
 * name; "Turn 2 of 3" in a relay), a progress line, and at the end everyone who drew it.
 * When more than one person drew it, a name tag in their colour follows each pen, so it
 * shows who drew what. The app's name sits quietly in the corner, and its address on the
 * end card, so a shared video says where it was made.
 */
import { releaseCanvas, roundRectPath } from "./browser-quirks";
import { CanvasSync } from "./canvas-sync";
import { currentCanvasEpoch } from "./canvas-identity";
import { decodeImageInBrowser } from "./image-import";
import { trackGlContext } from "./gl-budget";
import { Mp4Writer } from "@/lib/video/mp4";
import { SITE_NAME, SITE_ORIGIN } from "@/lib/site/url";
import {
  captionAt,
  frameLayout,
  frameSize,
  inkOn,
  namesList,
  TAG_LINGER_FRAMES,
  tagBox,
  type TimelapseFormat,
} from "./timelapse-layout";

export {
  captionAt,
  frameLayout,
  frameSize,
  namesList,
  type TimelapseFormat,
} from "./timelapse-layout";

export type TimelapseArtist = { id: string; name: string; color: string };

export type TimelapseResult = {
  blob: Blob;
  /** "mp4", or "webm" from the MediaRecorder fallback in some browsers. */
  ext: "mp4" | "webm";
  width: number;
  height: number;
  seconds: number;
};

export const FPS = 30;
const BACKDROP = "#e9e9f1";
const INK = "#101014";
const DIM = "#5d5d70";

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

function abortError() {
  return new DOMException("Stopped", "AbortError");
}

async function pickEncoder(width: number, height: number): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") return null;
  const bitrate = width * height >= 1920 * 1080 ? 10_000_000 : 8_000_000;
  // High, Main, then Baseline at level 4.0 (1080p at 30 fps).
  for (const codec of ["avc1.640028", "avc1.4d0028", "avc1.42e028"]) {
    const config: VideoEncoderConfig = {
      codec,
      width,
      height,
      bitrate,
      framerate: FPS,
      latencyMode: "quality",
      avc: { format: "avc" },
    };
    try {
      const res = await VideoEncoder.isConfigSupported(config);
      if (res.supported) return config;
    } catch {
      /* try the next */
    }
  }
  return null;
}

/**
 * Makes the timelapse of a canvas. `artists` names the people (others show as "Someone");
 * `turns` turns the caption into "Turn k of n" (a relay: one turn per artist in a row).
 * `format` picks the video's shape (default: the canvas's own).
 */
export async function makeTimelapse(opts: {
  canvasId: string;
  epoch?: number;
  artists: TimelapseArtist[];
  turns?: number;
  format?: TimelapseFormat;
  onProgress?: (p: number) => void;
  signal?: AbortSignal;
}): Promise<TimelapseResult> {
  const { signal } = opts;
  const epoch = opts.epoch ?? (await currentCanvasEpoch(opts.canvasId, signal));
  const engine = await import("@drawtogether/engine");
  if (signal?.aborted) throw abortError();
  const source = engine.createDocStore();
  const cleanups: (() => void)[] = [() => source.destroy()];
  try {
    await new CanvasSync({ store: source, projectId: opts.canvasId, epoch, connection: null }).pull(
      signal,
    );
    const meta = source.meta;
    if (!meta) throw new Error("This canvas couldn't be loaded.");
    const plan = engine.planTimelapse(source, { fps: FPS });
    const replay = new engine.TimelapseDoc(source, plan);
    cleanups.push(() => replay.destroy());

    const frame = frameSize(meta.width, meta.height, opts.format);
    const L = frameLayout(frame, meta.width, meta.height);

    // The renderer draws the canvas at video size into its own (hidden) canvas.
    const glCanvas = document.createElement("canvas");
    glCanvas.width = L.art.w;
    glCanvas.height = L.art.h;
    const blobs = new engine.IndexedDbBlobStore();
    cleanups.push(() => blobs.close());
    const renderer = new engine.Renderer(glCanvas, {
      store: replay.store,
      blobs,
      decodeImage: decodeImageInBrowser,
      tileBudget: engine.tierTileBudget("T2"),
    });
    const untrack = trackGlContext();
    cleanups.push(() => {
      renderer.destroy();
      untrack();
      releaseCanvas(glCanvas);
    });
    renderer.resize({
      cssW: L.art.w,
      cssH: L.art.h,
      deviceW: L.art.w,
      deviceH: L.art.h,
      dpr: 1,
      capped: false,
    });

    const art = document.createElement("canvas");
    art.width = L.art.w;
    art.height = L.art.h;
    const artCtx = art.getContext("2d")!;
    const out = document.createElement("canvas");
    out.width = frame.width;
    out.height = frame.height;
    const ctx = out.getContext("2d", { alpha: false })!;
    const base = backdrop(frame, L);
    // iPhone and iPad keep big canvases' memory until it's given back (browser-quirks.ts).
    cleanups.push(() => [art, out, base].forEach(releaseCanvas));

    const people = new Map(opts.artists.map((a) => [a.id, a]));
    const who = (id: string) => people.get(id) ?? { id, name: "Someone", color: "#c9c9d6" };
    const drewIds = [...new Set(plan.turns.map((t) => t.by))];
    const endNames = namesList(drewIds.map((id) => who(id).name));
    const fonts = fontsOf();
    // Name tags only say something when more than one person drew.
    const tags = drewIds.length > 1;
    let pen: { x: number; y: number; by: string; frame: number } | null = null;

    /** Draws the canvas as it is now into `art` (premultiplied → opaque, over white). */
    const renderArt = async () => {
      if (renderer.stats().patchesLoading > 0) await renderer.whenIdle();
      const info = renderer.exportTiles(L.art.scale, (t) => {
        const img = artCtx.createImageData(t.w, t.h);
        const d = img.data;
        const s = t.data;
        for (let i = 0; i < s.length; i += 4) {
          const k = 255 - s[i + 3]; // over white
          d[i] = s[i] + k;
          d[i + 1] = s[i + 1] + k;
          d[i + 2] = s[i + 2] + k;
          d[i + 3] = 255;
        }
        artCtx.putImageData(img, t.x, t.y);
      });
      if (!info) throw new Error("The video couldn't be drawn in this browser.");
    };

    const compose = (f: number) => {
      ctx.drawImage(base, 0, 0);
      ctx.save();
      roundRect(ctx, L.art.x, L.art.y, L.art.w, L.art.h, 20 * L.u);
      ctx.clip();
      ctx.drawImage(art, L.art.x, L.art.y);
      ctx.restore();
      if (tags && pen && f < plan.holdFrom && f - pen.frame <= TAG_LINGER_FRAMES) {
        drawTag(ctx, pen);
      }
      drawCaption(ctx, f);
    };

    /** The pen's point and a pill with the artist's name in their colour beside it. */
    const drawTag = (c: CanvasRenderingContext2D, p: { x: number; y: number; by: string }) => {
      const u = L.u;
      const a = who(p.by);
      c.font = `700 ${24 * u}px ${fonts.sans}`;
      const name = a.name.length > 24 ? `${a.name.slice(0, 23)}…` : a.name;
      const box = tagBox(L, p, c.measureText(name).width);
      c.save();
      c.shadowColor = "rgba(16,16,20,0.22)";
      c.shadowBlur = 10 * u;
      c.shadowOffsetY = 3 * u;
      c.fillStyle = "#ffffff";
      c.beginPath();
      c.arc(box.px, box.py, 9 * u, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = a.color;
      roundRect(c, box.x, box.y, box.w, box.h, box.h / 2);
      c.fill();
      c.restore();
      c.fillStyle = a.color;
      c.beginPath();
      c.arc(box.px, box.py, 6 * u, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = inkOn(a.color);
      c.textBaseline = "middle";
      c.fillText(name, box.x + 18 * u, box.y + box.h / 2 + 1 * u);
    };

    const drawCaption = (c: CanvasRenderingContext2D, f: number) => {
      const u = L.u;
      const top = L.captionTop + 34 * u;
      // Progress, under the canvas.
      const p = Math.min(1, f / Math.max(1, plan.holdFrom - 1));
      c.fillStyle = "rgba(16,16,20,0.08)";
      roundRect(c, L.art.x, top, L.art.w, 6 * u, 3 * u);
      c.fill();
      c.fillStyle = INK;
      roundRect(c, L.art.x, top, Math.max(6 * u, L.art.w * p), 6 * u, 3 * u);
      c.fill();

      const line = top + 62 * u;
      const cap = captionAt(plan, f);
      c.textBaseline = "middle";
      let x = L.art.x;
      if (cap.kind === "turn") {
        const a = who(cap.by);
        c.fillStyle = a.color;
        c.beginPath();
        c.arc(x + 14 * u, line, 14 * u, 0, Math.PI * 2);
        c.fill();
        x += 40 * u;
        c.fillStyle = INK;
        c.font = `700 ${38 * u}px ${fonts.display}`;
        c.fillText(a.name, x, line, L.art.w * 0.55);
        x += Math.min(c.measureText(a.name).width, L.art.w * 0.55) + 18 * u;
        const round =
          opts.turns && opts.turns > 1
            ? `Turn ${Math.min(opts.turns, cap.index + 1)} of ${opts.turns}`
            : "drawing";
        c.fillStyle = DIM;
        c.font = `500 ${28 * u}px ${fonts.sans}`;
        c.fillText(round, x, line + 2 * u);
      } else {
        c.fillStyle = INK;
        c.font = `700 ${38 * u}px ${fonts.display}`;
        c.fillText(endNames ? `Drawn by ${endNames}` : "A blank canvas", x, line, L.art.w * 0.7);
      }
      // The app's name, quietly, on the right; its address on the end card.
      c.textAlign = "right";
      c.fillStyle = DIM;
      c.font = `700 ${28 * u}px ${fonts.display}`;
      const label = cap.kind === "end" ? new URL(SITE_ORIGIN).host : SITE_NAME;
      c.fillText(label, L.art.x + L.art.w, line + 2 * u);
      c.textAlign = "left";
    };

    await document.fonts?.ready;
    const config = await pickEncoder(frame.width, frame.height);
    const encode = config ? encodeWithWebCodecs : recordWithMediaRecorder;
    return await encode({
      config: config!,
      frame,
      frames: plan.frames,
      canvas: out,
      signal,
      onProgress: opts.onProgress,
      async draw(f) {
        // A stroke in progress is drawn live along its path (the renderer is the "live").
        if (replay.advanceTo(f, renderer) || f === 0) await renderArt();
        const p = replay.pen();
        if (p) pen = { ...p, frame: f };
        compose(f);
      },
    });
  } finally {
    for (const c of cleanups.reverse()) {
      try {
        c();
      } catch {
        /* already gone */
      }
    }
  }
}

type EncodeJob = {
  config: VideoEncoderConfig;
  frame: { width: number; height: number };
  frames: number;
  canvas: HTMLCanvasElement;
  signal?: AbortSignal;
  onProgress?: (p: number) => void;
  draw: (f: number) => Promise<void>;
};

async function encodeWithWebCodecs(job: EncodeJob): Promise<TimelapseResult> {
  const { frame, frames, canvas, signal } = job;
  const writer = new Mp4Writer({ ...frame, fps: FPS });
  let failure: Error | null = null;
  const encoder = new VideoEncoder({
    output(chunk, meta) {
      if (meta?.decoderConfig?.description) writer.setDecoderConfig(meta.decoderConfig.description);
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      writer.addSample(data, chunk.type === "key");
    },
    error(e) {
      failure = e instanceof Error ? e : new Error(String(e));
    },
  });
  try {
    encoder.configure(job.config);
    const us = 1e6 / FPS;
    for (let f = 0; f < frames; f++) {
      if (signal?.aborted) throw abortError();
      if (failure) throw failure;
      await job.draw(f);
      const vf = new VideoFrame(canvas, {
        timestamp: Math.round(f * us),
        duration: Math.round(us),
      });
      encoder.encode(vf, { keyFrame: f % (FPS * 2) === 0 });
      vf.close();
      // Don't run far ahead of the encoder, and let the page breathe.
      while (encoder.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 4));
      if (f % 4 === 3) await tick();
      job.onProgress?.((f + 1) / frames);
    }
    await encoder.flush();
    if (failure) throw failure;
    return {
      blob: new Blob([writer.finish() as BlobPart], { type: "video/mp4" }),
      ext: "mp4",
      ...frame,
      seconds: frames / FPS,
    };
  } finally {
    if (encoder.state !== "closed") encoder.close();
  }
}

/** The fallback: the same frames, recorded in real time. */
async function recordWithMediaRecorder(job: EncodeJob): Promise<TimelapseResult> {
  const { frame, frames, canvas, signal } = job;
  if (typeof MediaRecorder === "undefined" || !("captureStream" in canvas))
    throw new Error("This browser can't make videos. Try Chrome, Edge or Safari.");
  const mime = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find(
    (m) => MediaRecorder.isTypeSupported(m),
  );
  if (!mime) throw new Error("This browser can't make videos. Try Chrome, Edge or Safari.");
  // Some browsers only capture canvases that are in the page: keep it there, out of sight.
  Object.assign(canvas.style, { position: "fixed", left: "-100000px", top: "0" });
  document.body.appendChild(canvas);
  // Frames are pushed one at a time where the browser allows it (requestFrame); elsewhere the
  // canvas is captured at the video's frame rate, which the loop below keeps pace with.
  let stream = canvas.captureStream(0);
  let track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
  if (typeof track?.requestFrame !== "function") {
    stream.getTracks().forEach((t) => t.stop());
    stream = canvas.captureStream(FPS);
    track = undefined;
  }
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 10_000_000 });
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const stopped = new Promise<void>((r) => (rec.onstop = () => r()));
  try {
    rec.start();
    const t0 = performance.now();
    for (let f = 0; f < frames; f++) {
      if (signal?.aborted) throw abortError();
      await job.draw(f);
      track?.requestFrame();
      job.onProgress?.((f + 1) / frames);
      const wait = t0 + ((f + 1) * 1000) / FPS - performance.now();
      await new Promise((r) => setTimeout(r, Math.max(0, wait)));
    }
  } finally {
    if (rec.state !== "inactive") rec.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    canvas.remove();
  }
  const type = mime.split(";")[0];
  return {
    blob: new Blob(parts, { type }),
    ext: type === "video/mp4" ? "mp4" : "webm",
    ...frame,
    seconds: frames / FPS,
  };
}

/** The backdrop and the canvas's shadow, drawn once. */
function backdrop(frame: { width: number; height: number }, L: ReturnType<typeof frameLayout>) {
  const c = document.createElement("canvas");
  c.width = frame.width;
  c.height = frame.height;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = BACKDROP;
  ctx.fillRect(0, 0, frame.width, frame.height);
  ctx.save();
  ctx.shadowColor = "rgba(16,16,20,0.14)";
  ctx.shadowBlur = 48 * L.u;
  ctx.shadowOffsetY = 14 * L.u;
  ctx.fillStyle = "#ffffff";
  roundRect(ctx, L.art.x, L.art.y, L.art.w, L.art.h, 20 * L.u);
  ctx.fill();
  ctx.restore();
  return c;
}

function roundRect(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  c.beginPath();
  // Safari before 16 and Firefox before 112 have no roundRect.
  roundRectPath(c, x, y, w, h, Math.min(r, w / 2, h / 2));
}

/** The page's own fonts (Outfit for names, Inter for the rest), as canvas font families. */
function fontsOf() {
  const s = getComputedStyle(document.documentElement);
  const pick = (v: string, fallback: string) => {
    const name = s.getPropertyValue(v).trim();
    return name ? `${name}, ${fallback}` : fallback;
  };
  return {
    display: pick("--font-outfit", "ui-sans-serif, system-ui, sans-serif"),
    sans: pick("--font-inter", "ui-sans-serif, system-ui, sans-serif"),
  };
}
