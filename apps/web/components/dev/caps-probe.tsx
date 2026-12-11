"use client";

import { useEffect, useRef, useState } from "react";
import type { Capabilities, ProbeFrameResult } from "@drawtogether/engine";

type Report = { frame: ProbeFrameResult | null; frameError: string | null; caps: Capabilities };

declare global {
  interface Window {
    __DT_CAPS__?: Report;
  }
}

// Same rule as the engine's pixelsMatch (2/255 per channel); kept local so this file
// imports only types from the engine and the engine itself stays a lazy chunk.
const same = (a: number[] | undefined, b: number[] | undefined) =>
  Boolean(a && b && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 2));

export function CapsProbe() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Loaded on demand: the engine is a client-only chunk.
        const engine = await import("@drawtogether/engine");
        const canvas = canvasRef.current!;
        const gl = canvas.getContext("webgl2", engine.ENGINE_CONTEXT_ATTRIBUTES);
        const frame = gl ? engine.renderProbeFrame(gl) : null;
        const caps = await engine.detectCapabilities();
        const next: Report = {
          frame,
          frameError: gl ? null : "getContext('webgl2') returned null",
          caps,
        };
        window.__DT_CAPS__ = next;
        if (!cancelled) setReport(next);
      } catch (err) {
        if (!cancelled) setError(String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const rows: [string, string][] = report
    ? [
        [
          "WebGL2 (page)",
          report.caps.gpu.webgl2 ? "yes" : `no: ${report.caps.gpu.unavailableReason}`,
        ],
        ["GPU renderer", report.caps.gpu.renderer ?? "n/a"],
        [
          "Clear-color readback",
          report.frame
            ? `${same(report.frame.clear.expected, report.frame.clear.actual) ? "match" : "MISMATCH"} ${JSON.stringify(report.frame.clear.actual)}`
            : (report.frameError ?? "n/a"),
        ],
        [
          "Shader readback",
          report.frame?.shader
            ? `${same(report.frame.shader.expected, report.frame.shader.actual) ? "match" : "MISMATCH"} ${JSON.stringify(report.frame.shader.actual)}`
            : (report.frame?.shaderError ?? "n/a"),
        ],
        ["MAX_TEXTURE_SIZE", String(report.caps.gpu.maxTextureSize)],
        ["Half-float render target", report.caps.gpu.halfFloatVia ?? "no"],
        [
          "Worker module loaded",
          report.caps.worker.workerLoaded ? "yes" : `no: ${report.caps.worker.error}`,
        ],
        [
          "WebGL2 in worker",
          report.caps.worker.webgl2InWorker ? "yes" : `no: ${report.caps.worker.error ?? ""}`,
        ],
        [
          "Coalesced / predicted events",
          `${report.caps.input.coalescedEvents} / ${report.caps.input.predictedEvents}`,
        ],
        ["Pen pressure", "unknown until a pen is used (never assumed)"],
      ]
    : [];

  return (
    <section className="mt-6">
      <div className="flex items-center gap-4">
        <canvas
          ref={canvasRef}
          width={64}
          height={64}
          aria-label="WebGL probe frame"
          data-testid="probe-canvas"
          className="size-16 rounded-control ring-1 ring-line"
        />
        <p
          className="text-sm"
          data-testid="probe-status"
          data-state={report ? "done" : error ? "error" : "running"}
        >
          {report ? "Probe complete" : error ? `Probe failed: ${error}` : "Probing…"}
        </p>
      </div>
      {report && (
        <>
          <dl className="mt-6 grid grid-cols-[minmax(0,14rem)_1fr] gap-x-4 gap-y-2 text-sm">
            {rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-dim">{k}</dt>
                <dd className="break-words">{v}</dd>
              </div>
            ))}
          </dl>
          <details className="mt-6">
            <summary className="cursor-pointer text-sm text-dim">Full report (JSON)</summary>
            <pre
              data-testid="caps-report"
              className="mt-2 overflow-x-auto rounded-panel bg-panel p-4 text-[12px]"
            >
              {JSON.stringify(report, null, 2)}
            </pre>
          </details>
        </>
      )}
    </section>
  );
}
