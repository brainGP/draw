import { ApiError } from "@/lib/api/errors";
import { withRoute } from "@/lib/api/route";
import { THUMBNAIL_MAX_BYTES } from "@/lib/projects/constants";
import { openThumbnail, setThumbnail } from "@/lib/projects/service";

type Params = { id: string };

/** Streams the thumbnail from GridFS after an access check. Files are immutable. */
export const GET = withRoute<Params>({}, async ({ req, params, user }) => {
  const { stream, stat } = await openThumbnail(user!.id, params.id);
  const etag = `"${stat.metadata.sha256}"`;
  const headers = {
    "Content-Type": stat.metadata.contentType,
    "Cache-Control": "private, max-age=31536000, immutable",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };
  if (req.headers.get("if-none-match") === etag) {
    await stream.cancel();
    return new Response(null, { status: 304, headers });
  }
  return new Response(stream, { headers: { ...headers, "Content-Length": String(stat.length) } });
});

/** PUT raw PNG/WebP bytes (≤ 256 KB). Editors and owners only. */
export const PUT = withRoute<Params>({}, async ({ req, params, user }) => {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > THUMBNAIL_MAX_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Thumbnail is too large");
  }
  const bytes = new Uint8Array(await req.arrayBuffer());
  const project = await setThumbnail(user!.id, params.id, bytes);
  return Response.json({ project }, { headers: { "Cache-Control": "private, no-store" } });
});
