import { crc32, deflateSync } from "node:zlib";
import { mulberry32 } from "@drawtogether/engine";

/** Valid high-entropy PNG fixture, not user artwork. */
export function pngPatch(seed: number) {
  const random = mulberry32(seed);
  const rows = Buffer.alloc(48 * (48 * 4 + 1));
  for (let y = 0; y < 48; y++)
    for (let x = 0; x < 48 * 4; x++) rows[y * 193 + x + 1] = Math.floor(random() * 256);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(48, 0);
  header.writeUInt32BE(48, 4);
  header[8] = 8;
  header[9] = 6;
  const chunk = (type: string, bytes: Buffer) => {
    const result = Buffer.alloc(bytes.length + 12);
    result.writeUInt32BE(bytes.length, 0);
    result.write(type, 4);
    bytes.copy(result, 8);
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
    return result;
  };
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
