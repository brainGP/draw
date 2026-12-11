/** LEB128 varints and zig-zag mapping for the SMP1 codec (doc §4.2). */

export class ByteWriter {
  private buf = new Uint8Array(256);
  length = 0;

  private ensure(extra: number) {
    if (this.length + extra <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.length + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }

  u8(v: number) {
    this.ensure(1);
    this.buf[this.length++] = v & 0xff;
  }

  /** Little-endian u16. */
  u16(v: number) {
    this.ensure(2);
    this.buf[this.length++] = v & 0xff;
    this.buf[this.length++] = (v >>> 8) & 0xff;
  }

  /** Unsigned varint; values must be safe non-negative integers below 2^35. */
  uvar(v: number) {
    if (!Number.isInteger(v) || v < 0 || v >= 2 ** 35)
      throw new RangeError(`varint out of range: ${v}`);
    this.ensure(5);
    while (v >= 0x80) {
      this.buf[this.length++] = (v % 0x80) | 0x80;
      v = Math.floor(v / 0x80);
    }
    this.buf[this.length++] = v;
  }

  zvar(v: number) {
    this.uvar(zigzag(v));
  }

  bytes(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

export class ByteReader {
  pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  private need(n: number) {
    if (this.pos + n > this.buf.length) throw new RangeError("truncated input");
  }

  u8(): number {
    this.need(1);
    return this.buf[this.pos++];
  }

  u16(): number {
    this.need(2);
    const v = this.buf[this.pos] | (this.buf[this.pos + 1] << 8);
    this.pos += 2;
    return v;
  }

  uvar(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 5; i++) {
      const b = this.u8();
      result += (b & 0x7f) * mul;
      if (b < 0x80) return result;
      mul *= 0x80;
    }
    throw new RangeError("varint too long");
  }

  zvar(): number {
    return unzigzag(this.uvar());
  }

  get done() {
    return this.pos === this.buf.length;
  }
}

/** Arithmetic zig-zag (no 32-bit overflow): 0,-1,1,-2,2 → 0,1,2,3,4. */
export const zigzag = (n: number) => (n >= 0 ? n * 2 : -n * 2 - 1);
export const unzigzag = (z: number) => (z % 2 === 0 ? z / 2 : -(z + 1) / 2);
