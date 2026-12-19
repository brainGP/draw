import { describe, expect, it } from "vitest";
import { shareCard } from "@/lib/og/share-card";

describe("real branded PNG rendering", () => {
  it("renders distinct default and code invitations at the social card dimensions", async () => {
    const buffers: Uint8Array[] = [];
    for (const options of [
      {},
      { invitation: true, inviteCode: "K7MQ2XDP" },
      { invitation: true, inviteCode: "ABCD2345" },
    ]) {
      const response = await shareCard(options);
      expect(response.headers.get("content-type")).toBe("image/png");
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      expect(header.getUint32(16)).toBe(1200);
      expect(header.getUint32(20)).toBe(630);
      buffers.push(bytes);
    }
    expect(Buffer.from(buffers[0]).equals(Buffer.from(buffers[1]))).toBe(false);
    expect(Buffer.from(buffers[1]).equals(Buffer.from(buffers[2]))).toBe(false);
  });
});
