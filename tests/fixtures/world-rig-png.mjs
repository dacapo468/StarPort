import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

// Production rig PNGs are non-interlaced 8-bit RGBA. Read their original
// pixels without a browser or graphics-library dependency in the Node suite.
export function readRigPng(file) {
  const png = readFileSync(new URL('../../public/world/assets/' + file, import.meta.url));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.subarray(12, 16).toString(), 'IHDR');
  assert.deepEqual([...png.subarray(24, 29)], [8, 6, 0, 0, 0]);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const chunks = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    if (png.subarray(offset + 4, offset + 8).toString() === 'IDAT') {
      chunks.push(png.subarray(offset + 8, offset + 8 + length));
    }
    offset += length + 12;
  }
  const encoded = inflateSync(Buffer.concat(chunks));
  const stride = 4 * width;
  const rgba = new Uint8Array(stride * height);
  assert.equal(encoded.length, height * (stride + 1));
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const da = Math.abs(p - a);
    const db = Math.abs(p - b);
    const dc = Math.abs(p - c);
    return da <= db && da <= dc ? a : db <= dc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = encoded[start];
    assert.ok(filter <= 4);
    for (let i = 0; i < stride; i++) {
      const at = y * stride + i;
      const a = i >= 4 ? rgba[at - 4] : 0;
      const b = y ? rgba[at - stride] : 0;
      const c = y && i >= 4 ? rgba[at - stride - 4] : 0;
      const predictor = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
      rgba[at] = encoded[start + i + 1] + predictor;
    }
  }
  const alphaAt = (x, y) => x >= 0 && x < width && y >= 0 && y < height ? rgba[(y * width + x) * 4 + 3] : 0;
  return { width, height, alphaAt };
}

export function shoeOutline({ width, height, alphaAt }) {
  const points = [];
  for (let x = 0; x < width; x++) {
    for (let y = height - 1; y >= 0; y--) {
      if (alphaAt(x, y) < 128) continue;
      points.push([x, y]);
      break;
    }
  }
  return points;
}
