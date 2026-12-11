/** A request body stream that produces `total` bytes in `chunk`-sized pieces and counts reads. */
export function countingStream(total: number, chunk = 16 * 1024, fill = 0x41) {
  const stats = { produced: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (stats.produced >= total) return controller.close();
      const n = Math.min(chunk, total - stats.produced);
      stats.produced += n;
      controller.enqueue(new Uint8Array(n).fill(fill));
    },
    cancel() {
      stats.cancelled = true;
    },
  });
  return { stream, stats };
}

/** Request with a streaming body (no Content-Length unless given). */
export function streamingRequest(
  url: string,
  stream: ReadableStream<Uint8Array>,
  headers: Record<string, string> = {},
  method = "PUT",
) {
  return new Request(url, { method, body: stream, headers, duplex: "half" } as RequestInit);
}
