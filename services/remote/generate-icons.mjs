import { deflateSync } from "node:zlib";
import { writeFile } from "node:fs/promises";

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type, "ascii"), size = Buffer.alloc(4), crc = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([size, name, data, crc]);
}
function roundedRect(x, y, cx, cy, width, height, radius) {
  const dx = Math.max(Math.abs(x - cx) - (width / 2 - radius), 0);
  const dy = Math.max(Math.abs(y - cy) - (height / 2 - radius), 0);
  return Math.hypot(dx, dy) <= radius;
}
function colorAt(x, y) {
  const bars = [0.20, 0.34, 0.49, 0.32, 0.18];
  for (let i = 0; i < bars.length; i++) {
    if (roundedRect(x, y, .25 + i * .125, .5, .065, bars[i], .0325)) return [103, 227, 207];
  }
  const glow = Math.max(0, 1 - Math.hypot(x - .32, y - .22));
  return [11 + 9 * glow, 25 + 15 * glow, 41 + 17 * glow];
}
export function makeIcon(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0];
      for (const oy of [.25, .75]) for (const ox of [.25, .75]) {
        const color = colorAt((x + ox) / size, (y + oy) / size);
        for (let c = 0; c < 3; c++) sum[c] += color[c];
      }
      const index = y * (size * 4 + 1) + 1 + x * 4;
      for (let c = 0; c < 3; c++) raw[index + c] = Math.round(sum[c] / 4);
      raw[index + 3] = 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
if (process.argv.includes("--write")) {
  for (const size of [180, 192, 512]) {
    await writeFile(new URL("../../apps/web/remote/icon-" + size + ".png", import.meta.url), makeIcon(size));
  }
}
