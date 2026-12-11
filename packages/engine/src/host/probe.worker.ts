/// <reference lib="webworker" />
/**
 * M0 spike worker: confirms (1) that a module worker inside this package is bundled by the
 * app's bundler, and (2) whether WebGL2 works on an OffscreenCanvas *inside* a worker. That
 * must be tested in the worker itself: some browsers expose OffscreenCanvas with 2D only.
 * Imports shared engine code on purpose, to prove it is bundled into the worker too.
 */
import { ENGINE_CONTEXT_ATTRIBUTES } from "../caps/gpu";
import { renderProbeFrame } from "../render/probe";
import type { ProbeRequest, ProbeResponse } from "./protocol";

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (e: MessageEvent<ProbeRequest>) => {
  if (e.data?.type !== "probe") return;
  const reply = (r: Omit<ProbeResponse, "type">) =>
    scope.postMessage({ type: "probe-result", ...r });
  try {
    if (typeof OffscreenCanvas === "undefined") {
      return reply({
        webgl2: false,
        clearReadback: null,
        shaderReadback: null,
        error: "OffscreenCanvas unavailable in worker",
      });
    }
    const canvas = new OffscreenCanvas(8, 8);
    const gl = canvas.getContext("webgl2", { ...ENGINE_CONTEXT_ATTRIBUTES, desynchronized: false });
    if (!gl) {
      return reply({
        webgl2: false,
        clearReadback: null,
        shaderReadback: null,
        error: "getContext('webgl2') returned null in worker",
      });
    }
    const frame = renderProbeFrame(gl);
    reply({
      webgl2: true,
      clearReadback: frame.clear.actual,
      shaderReadback: frame.shader?.actual ?? null,
      error: frame.shaderError,
    });
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch (err) {
    reply({ webgl2: false, clearReadback: null, shaderReadback: null, error: String(err) });
  }
};
