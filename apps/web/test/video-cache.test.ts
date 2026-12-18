import { describe, expect, it } from "vitest";
import { VideoCache } from "@/lib/drawing/video-cache";

describe("VideoCache", () => {
  it("keeps the last few videos and frees the URLs of the ones it drops or replaces", () => {
    const revoked: string[] = [];
    const cache = new VideoCache<{ url: string }>(2, (u) => revoked.push(u));
    cache.set("a", { url: "blob:a" });
    cache.set("b", { url: "blob:b" });
    expect(cache.get("a")?.url).toBe("blob:a"); // a is now the newest
    cache.set("c", { url: "blob:c" });
    expect(revoked).toEqual(["blob:b"]);
    expect(cache.get("b")).toBeUndefined();
    cache.set("a", { url: "blob:a2" });
    expect(revoked).toEqual(["blob:b", "blob:a"]);
    expect(cache.size).toBe(2);
  });
});
