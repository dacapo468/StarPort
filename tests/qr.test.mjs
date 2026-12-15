import test from 'node:test';
import assert from 'node:assert/strict';
import { qrMatrix, qrSvg } from '../src/qr.mjs';

function readFormat(matrix) {
  const prefix = [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];
  return prefix.reduce((value,[x,y],bit) => value | matrix[y][x] << bit,0);
}

// Read a version 1 symbol without using the encoder's layout, mask or bitstream functions.
function decodeVersionOne(matrix) {
  const mode = (readFormat(matrix)^0x5412) >>> 10;
  const mask = mode & 7;
  const maskValue = (row,col) => [
    (row+col)%2,row%2,col%3,(row+col)%3,((row>>1)+Math.floor(col/3))%2,
    (row*col)%2+(row*col)%3,((row*col)%2+(row*col)%3)%2,((row+col)%2+(row*col)%3)%2
  ][mask];
  const bits = [];
  let upward = true;
  for (const pair of [[20,19],[18,17],[16,15],[14,13],[12,11],[10,9],[8,7],[5,4],[3,2],[1,0]]) {
    for (let index=0;index<21;index++) {
      const row = upward ? 20-index : index;
      for (const col of pair) {
        if ((row<9 && col<9) || (row>12 && col<9) || (row<9 && col>12) || row===6) continue;
        bits.push(matrix[row][col] ^ Number(maskValue(row,col) === 0));
      }
    }
    upward = !upward;
  }
  let cursor = 0;
  const next = size => bits.slice(cursor,cursor+=size).reduce((value,bit) => value*2+bit,0);
  let kind = next(4);
  if (kind === 7) {
    assert.equal(next(8),26,'UTF-8 ECI');
    kind = next(4);
  }
  assert.equal(kind,4,'byte mode');
  const length = next(8);
  return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from({length},() => next(8)));
}

test('version 1 M/L byte and UTF-8 payloads round-trip through an independent matrix reader', () => {
  for (const text of ['https://x.io','星港📱','', 'abcd1234-@']) {
    for (const level of ['M','L']) {
      const {matrix,version,mask} = qrMatrix(text,{level});
      assert.equal(version,1);
      assert.ok(mask>=0 && mask<8);
      assert.equal(decodeVersionOne(matrix),text);
      const words = level === 'L' ? [0x77c4,0x72f3,0x7daa,0x789d,0x662f,0x6318,0x6c41,0x6976]
        : [0x5412,0x5125,0x5e7c,0x5b4b,0x45f9,0x40ce,0x4f97,0x4aa0];
      assert.equal(readFormat(matrix),words[mask]);
      assert.deepEqual(matrix.slice(0,7).map(row=>row.slice(0,7).join('')),[
        '1111111','1000001','1011101','1011101','1011101','1000001','1111111'
      ]);
      assert.deepEqual(matrix[6].slice(8,13),[1,0,1,0,1]);
    }
  }
});

test('higher versions write redundant version bits and the SVG keeps a four-module white border', () => {
  const {matrix,version} = qrMatrix('a'.repeat(100),{level:'L',minVersion:7});
  assert.equal(version,7);
  let first=0, second=0;
  for (let bit=0;bit<18;bit++) {
    const x=matrix.length-11+bit%3, y=Math.floor(bit/3);
    first |= matrix[y][x] << bit;
    second |= matrix[x][y] << bit;
  }
  assert.equal(first,0x07c94);
  assert.equal(second,first);
  assert.equal(qrMatrix('x'.repeat(858),{level:'L'}).version,20);
  assert.throws(()=>qrMatrix('x'.repeat(859),{level:'L'}),RangeError);
  const svg=qrSvg('Hi');
  assert.match(svg,/viewBox="0 0 29 29"/);
  assert.match(svg,/<rect width="29" height="29" fill="#ffffff"\/>/);
  assert.match(svg,/<path fill="#0a1321" d="M4 4h1v1h-1z/);
});
