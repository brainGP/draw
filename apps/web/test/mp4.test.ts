import { describe, expect, it } from "vitest";
import { Mp4Writer, readBoxes } from "@/lib/video/mp4";

const u32 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset).getUint32(o);
const find = (data: Uint8Array, path: string[]) => {
  let boxes = readBoxes(data);
  let hit: ReturnType<typeof readBoxes>[number] | undefined;
  path.forEach((t, i) => {
    hit = boxes.find((b) => b.type === t);
    if (!hit) throw new Error(`no ${t}`);
    if (i < path.length - 1) boxes = readBoxes(data, hit.start + 8, hit.start + hit.size);
  });
  return hit!;
};

function sampleFile() {
  const w = new Mp4Writer({ width: 1920, height: 1080, fps: 30 });
  w.setDecoderConfig(Uint8Array.of(1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 0));
  const frames = [
    Uint8Array.of(0, 0, 0, 3, 0x65, 1, 2),
    Uint8Array.of(0, 0, 0, 2, 0x41, 3),
    Uint8Array.of(0, 0, 0, 2, 0x41, 4),
    Uint8Array.of(0, 0, 0, 3, 0x65, 5, 6),
  ];
  frames.forEach((f, i) => w.addSample(f, i % 3 === 0));
  return { file: w.finish(), frames };
}

describe("Mp4Writer", () => {
  it("writes ftyp, then the index, then the frames, all in order", () => {
    const { file, frames } = sampleFile();
    expect(readBoxes(file).map((b) => b.type)).toEqual(["ftyp", "moov", "mdat"]);
    const mdat = readBoxes(file).find((b) => b.type === "mdat")!;
    const stco = find(file, ["moov", "trak", "mdia", "minf", "stbl", "stco"]);
    // stco: version/flags, count, offset → the first frame's first byte.
    expect(u32(stco.body, 4)).toBe(1);
    expect(u32(stco.body, 8)).toBe(mdat.start + 8);
    const all = new Uint8Array(frames.reduce((s, f) => s + f.length, 0));
    let o = 0;
    for (const f of frames) all.set(f, (o += f.length) - f.length);
    expect([...mdat.body]).toEqual([...all]);
  });

  it("indexes every frame: sizes, timing, key frames and the picture size", () => {
    const { file, frames } = sampleFile();
    const stbl = ["moov", "trak", "mdia", "minf", "stbl"];
    const stsz = find(file, [...stbl, "stsz"]).body;
    expect(u32(stsz, 8)).toBe(4);
    expect([0, 1, 2, 3].map((i) => u32(stsz, 12 + i * 4))).toEqual(frames.map((f) => f.length));
    const stts = find(file, [...stbl, "stts"]).body;
    expect([u32(stts, 4), u32(stts, 8), u32(stts, 12)]).toEqual([1, 4, 1000]);
    const stss = find(file, [...stbl, "stss"]).body;
    expect([u32(stss, 4), u32(stss, 8), u32(stss, 12)]).toEqual([2, 1, 4]);
    const mdhd = find(file, ["moov", "trak", "mdia", "mdhd"]).body;
    expect([u32(mdhd, 12), u32(mdhd, 16)]).toEqual([30_000, 4000]); // 4 frames at 30 fps
    const mvhd = find(file, ["moov", "mvhd"]).body;
    expect(u32(mvhd, 16)).toBe(133); // ms
    const tkhd = find(file, ["moov", "trak", "tkhd"]).body;
    expect([u32(tkhd, 76) >>> 16, u32(tkhd, 80) >>> 16]).toEqual([1920, 1080]);
    const stsd = find(file, [...stbl, "stsd"]);
    const entry = readBoxes(file, stsd.start + 16, stsd.start + stsd.size)[0];
    expect(entry.type).toBe("avc1");
    const kids = readBoxes(file, entry.start + 8 + 78, entry.start + entry.size).map((b) => b.type);
    expect(kids).toEqual(["avcC", "pasp", "colr"]);
  });

  it("refuses a file that couldn't play", () => {
    const w = new Mp4Writer({ width: 2, height: 2, fps: 30 });
    expect(() => w.finish()).toThrow();
    w.setDecoderConfig(new Uint8Array(4));
    expect(() => w.addSample(new Uint8Array(4), false)).toThrow(/key frame/);
  });
});
