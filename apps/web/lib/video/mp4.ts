/**
 * A small MP4 writer for one H.264 video track, enough for a timelapse: the samples come
 * from WebCodecs' VideoEncoder in "avc" format (length-prefixed NAL units, exactly what MP4
 * stores) and its `decoderConfig.description` is the avcC record.
 *
 * Layout: ftyp, then moov (the index), then mdat (all samples in one chunk). With the index
 * first, the file plays while it downloads and every player, phone galleries included,
 * opens it. ISO/IEC 14496-12 (boxes) and 14496-15 (avc1/avcC).
 */

type Sample = { data: Uint8Array; key: boolean };

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** Big-endian byte writer. */
class Bytes {
  private parts: Uint8Array[] = [];
  length = 0;
  u8(v: number) {
    return this.raw(Uint8Array.of(v & 0xff));
  }
  u16(v: number) {
    return this.raw(Uint8Array.of((v >>> 8) & 0xff, v & 0xff));
  }
  u32(v: number) {
    return this.raw(
      Uint8Array.of((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff),
    );
  }
  zeros(n: number) {
    return this.raw(new Uint8Array(n));
  }
  raw(b: Uint8Array) {
    this.parts.push(b);
    this.length += b.length;
    return this;
  }
  bytes(): Uint8Array {
    const out = new Uint8Array(this.length);
    let o = 0;
    for (const p of this.parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

/** A box: size, type, then the body. */
function box(type: string, ...body: (Uint8Array | Bytes)[]): Uint8Array {
  const b = new Bytes();
  let size = 8;
  const parts = body.map((x) => (x instanceof Bytes ? x.bytes() : x));
  for (const p of parts) size += p.length;
  b.u32(size).raw(ascii(type));
  for (const p of parts) b.raw(p);
  return b.bytes();
}

/** A full box: version and flags before the body. */
function fullBox(type: string, version: number, flags: number, body: Bytes): Uint8Array {
  const head = new Bytes()
    .u8(version)
    .u8(flags >>> 16)
    .u16(flags & 0xffff);
  return box(type, head, body);
}

/** The identity transform, as MP4 stores it (16.16 and 2.30 fixed point). */
function matrix(b: Bytes) {
  for (const v of [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]) b.u32(v);
}

export class Mp4Writer {
  private readonly samples: Sample[] = [];
  private avcC: Uint8Array | null = null;
  /** Units per second of sample times (mdhd); one sample lasts timescale / fps. */
  private readonly timescale: number;

  constructor(private readonly opts: { width: number; height: number; fps: number }) {
    this.timescale = opts.fps * 1000;
  }

  /** The avcC record (VideoEncoder's `decoderConfig.description`). */
  setDecoderConfig(description: AllowSharedBufferSource) {
    this.avcC =
      description instanceof Uint8Array
        ? new Uint8Array(description)
        : ArrayBuffer.isView(description)
          ? new Uint8Array(
              description.buffer.slice(
                description.byteOffset,
                description.byteOffset + description.byteLength,
              ),
            )
          : new Uint8Array(description.slice(0));
  }

  /** One encoded frame, in presentation order (no B-frames). */
  addSample(data: Uint8Array, key: boolean) {
    if (this.samples.length === 0 && !key) throw new Error("the first frame must be a key frame");
    this.samples.push({ data, key });
  }

  get sampleCount() {
    return this.samples.length;
  }

  /** The finished file. */
  finish(): Uint8Array {
    if (!this.avcC) throw new Error("no decoder config");
    if (this.samples.length === 0) throw new Error("no frames");
    const ftyp = box(
      "ftyp",
      new Bytes().raw(ascii("isom")).u32(0x200).raw(ascii("isomiso2avc1mp41")),
    );
    // The chunk offset depends on the index's own size: build it once to measure, then
    // again with the real offset (its size doesn't change).
    const moov0 = this.moov(0);
    const dataStart = ftyp.length + moov0.length + 8;
    const moov = this.moov(dataStart);
    let mdatSize = 8;
    for (const s of this.samples) mdatSize += s.data.length;
    const out = new Uint8Array(ftyp.length + moov.length + mdatSize);
    out.set(ftyp, 0);
    out.set(moov, ftyp.length);
    let o = ftyp.length + moov.length;
    new DataView(out.buffer).setUint32(o, mdatSize);
    out.set(ascii("mdat"), o + 4);
    o += 8;
    for (const s of this.samples) {
      out.set(s.data, o);
      o += s.data.length;
    }
    return out;
  }

  private moov(chunkOffset: number): Uint8Array {
    const { width, height, fps } = this.opts;
    const n = this.samples.length;
    const sampleDur = this.timescale / fps;
    const mediaDur = n * sampleDur;
    const movieDur = Math.round((n * 1000) / fps); // mvhd/tkhd in ms

    const mvhd = new Bytes()
      .u32(0)
      .u32(0)
      .u32(1000)
      .u32(movieDur)
      .u32(0x10000)
      .u16(0x100)
      .zeros(10);
    matrix(mvhd);
    mvhd.zeros(24).u32(2); // pre_defined, next track id

    const tkhd = new Bytes()
      .u32(0)
      .u32(0)
      .u32(1)
      .u32(0)
      .u32(movieDur)
      .zeros(8)
      .u16(0)
      .u16(0)
      .u16(0)
      .u16(0);
    matrix(tkhd);
    tkhd.u32(width << 16).u32(height << 16);

    const mdhd = new Bytes().u32(0).u32(0).u32(this.timescale).u32(mediaDur).u16(0x55c4).u16(0); // "und"
    const hdlr = new Bytes().u32(0).raw(ascii("vide")).zeros(12).raw(ascii("Timelapse\0"));
    const vmhd = new Bytes().u16(0).zeros(6);
    const dref = fullBox("dref", 0, 0, new Bytes().u32(1).raw(fullBox("url ", 0, 1, new Bytes())));

    const avc1 = box(
      "avc1",
      new Bytes()
        .zeros(6)
        .u16(1) // data reference index
        .zeros(16) // pre_defined, reserved
        .u16(width)
        .u16(height)
        .u32(0x480000) // 72 dpi
        .u32(0x480000)
        .u32(0)
        .u16(1) // frames per sample
        .zeros(32) // compressor name
        .u16(0x18) // depth
        .u16(0xffff), // pre_defined = -1
      box("avcC", this.avcC!),
      // Square pixels, and BT.709 limited range (what the encoder makes from sRGB frames).
      box("pasp", new Bytes().u32(1).u32(1)),
      box("colr", new Bytes().raw(ascii("nclx")).u16(1).u16(1).u16(1).u8(0)),
    );
    const stsd = fullBox("stsd", 0, 0, new Bytes().u32(1).raw(avc1));
    const stts = fullBox("stts", 0, 0, new Bytes().u32(1).u32(n).u32(sampleDur));
    const keys = this.samples.flatMap((s, i) => (s.key ? [i + 1] : []));
    const stssBody = new Bytes().u32(keys.length);
    for (const k of keys) stssBody.u32(k);
    const stss = fullBox("stss", 0, 0, stssBody);
    const stsc = fullBox("stsc", 0, 0, new Bytes().u32(1).u32(1).u32(n).u32(1));
    const stszBody = new Bytes().u32(0).u32(n);
    for (const s of this.samples) stszBody.u32(s.data.length);
    const stsz = fullBox("stsz", 0, 0, stszBody);
    const stco = fullBox("stco", 0, 0, new Bytes().u32(1).u32(chunkOffset));

    return box(
      "moov",
      fullBox("mvhd", 0, 0, mvhd),
      box(
        "trak",
        fullBox("tkhd", 0, 3, tkhd), // enabled, in movie
        box(
          "mdia",
          fullBox("mdhd", 0, 0, mdhd),
          fullBox("hdlr", 0, 0, hdlr),
          box(
            "minf",
            fullBox("vmhd", 0, 1, vmhd),
            box("dinf", dref),
            box("stbl", stsd, stts, stss, stsc, stsz, stco),
          ),
        ),
      ),
    );
  }
}

/** Reads the top-level and nested boxes of an MP4 file (tests, and checking our own output). */
export function readBoxes(
  data: Uint8Array,
  start = 0,
  end = data.length,
): { type: string; start: number; size: number; body: Uint8Array }[] {
  const out: { type: string; start: number; size: number; body: Uint8Array }[] = [];
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = start;
  while (o + 8 <= end) {
    const size = view.getUint32(o);
    const type = String.fromCharCode(...data.subarray(o + 4, o + 8));
    if (size < 8 || o + size > end) throw new Error(`bad box ${type} at ${o}`);
    out.push({ type, start: o, size, body: data.subarray(o + 8, o + size) });
    o += size;
  }
  if (o !== end) throw new Error("trailing bytes");
  return out;
}
