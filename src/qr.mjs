// QR Model 2 block layout for versions 1–20 (EC codewords per block and block count).
const layouts = {
  L: [
    [7,1],[10,1],[15,1],[20,1],[26,1],[18,2],[20,2],[24,2],[30,2],[18,4],
    [20,4],[24,4],[26,4],[30,4],[22,6],[24,6],[28,6],[30,6],[28,7],[28,8]
  ],
  M: [
    [10,1],[16,1],[26,1],[18,2],[24,2],[16,4],[18,4],[22,4],[22,5],[26,5],
    [30,5],[22,8],[22,9],[24,9],[24,10],[28,10],[28,11],[26,13],[26,14],[26,16]
  ]
};
const bit = (value, index) => (value >>> index) & 1;
const masks = [
  (x,y) => (x+y)%2, (x,y) => y%2, (x,y) => x%3, (x,y) => (x+y)%3,
  (x,y) => (Math.floor(y/2)+Math.floor(x/3))%2, (x,y) => x*y%2+x*y%3,
  (x,y) => (x*y%2+x*y%3)%2, (x,y) => ((x+y)%2+x*y%3)%2
];

function totalWords(version) {
  const align = Math.floor(version/7)+2;
  let modules = (16*version+128)*version+64;
  if (version >= 2) modules -= (25*align-10)*align-55;
  if (version >= 7) modules -= 36;
  return Math.floor(modules/8);
}

function multiply(a,b) {
  let value = 0;
  for (; b; b >>>= 1) {
    if (b & 1) value ^= a;
    a = (a << 1) ^ ((a & 128) ? 0x11d : 0);
  }
  return value;
}

function interleave(data, ec, count) {
  let divisor = [1], root = 1;
  for (let i = 0; i < ec; i++) {
    const next = new Array(divisor.length+1).fill(0);
    divisor.forEach((coefficient,j) => {
      next[j] ^= coefficient;
      next[j+1] ^= multiply(coefficient,root);
    });
    divisor = next;
    root = multiply(root,2);
  }
  const sections = [];
  const checks = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const length = Math.floor(data.length/count) + Number(i >= count-data.length%count);
    const section = data.slice(offset,offset+length);
    const remainder = [...section,...new Array(ec).fill(0)];
    for (let j = 0; j < length; j++) {
      const factor = remainder[j];
      divisor.forEach((coefficient,k) => { remainder[j+k] ^= multiply(coefficient,factor); });
    }
    sections.push(section);
    checks.push(remainder.slice(length));
    offset += length;
  }
  const result = [];
  for (const blocks of [sections,checks]) {
    for (let i = 0; i < blocks.at(-1).length; i++) {
      for (const block of blocks) if (i < block.length) result.push(block[i]);
    }
  }
  return result;
}

function drawFormat(set, size, level, mask) {
  const data = (level === 'L' ? 8 : 0) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ (bit(rem,9)*0x537);
  const word = ((data << 10) | rem) ^ 0x5412;
  for (let i = 0; i < 15; i++) {
    const dark = bit(word,i);
    if (i < 8) {
      set(8,i < 6 ? i : i+1,dark);
      set(size-1-i,8,dark);
    } else {
      set(i === 8 ? 7 : 14-i,8,dark);
      set(8,size-15+i,dark);
    }
  }
  set(8,size-8,1);
}

function penalty(matrix) {
  const size = matrix.length;
  let score = 0, dark = 0;
  for (let y = 0; y < size; y++) {
    for (const line of [matrix[y],matrix.map(row => row[y])]) {
      const runs = [];
      let color = 0, length = size; // The surrounding light area extends each edge.
      for (const module of line) {
        if (module === color) length++;
        else { runs.push(length); color = module; length = 1; }
      }
      if (color) { runs.push(length); length = 0; }
      runs.push(length+size);
      for (let i = 1; i < runs.length-1; i++) {
        if (runs[i] >= 5) score += runs[i]-2;
        if (!(i%2) || i+5 >= runs.length) continue;
        const n = runs[i];
        if (runs[i+1] !== n || runs[i+2] !== 3*n || runs[i+3] !== n || runs[i+4] !== n) continue;
        if (runs[i-1] >= 4*n && runs[i+5] >= n) score += 40;
        if (runs[i+5] >= 4*n && runs[i-1] >= n) score += 40;
      }
      // Edge light runs count for finder detection, but the actual modules count for long runs.
      for (const edge of [0,runs.length-1]) {
        if (edge === 0 && runs.length === 1) {
          score += size-2;
          break;
        }
        if (runs[edge]-size >= 5) score += runs[edge]-size-2;
      }
    }
    for (let x = 0; x < size; x++) {
      dark += matrix[y][x];
      if (x && y && matrix[y][x] === matrix[y][x-1] && matrix[y][x] === matrix[y-1][x] &&
          matrix[y][x] === matrix[y-1][x-1]) score += 3;
    }
  }
  return score + 10*Math.max(0,Math.ceil(Math.abs(dark*20-size*size*10)/(size*size))-1);
}

export function qrMatrix(text, { level = 'M', minVersion = 1 } = {}) {
  if (!Object.hasOwn(layouts,level) || !Number.isInteger(minVersion) || minVersion < 1 || minVersion > 20) {
    throw new RangeError('QR requires EC level M/L and version 1–20');
  }
  const bytes = new TextEncoder().encode(text);
  const eci = bytes.some(byte => byte >= 128);
  let version, ec, count, capacity, lengthBits;
  for (version = minVersion; version <= 20; version++) {
    [ec,count] = layouts[level][version-1];
    capacity = 8*(totalWords(version)-ec*count);
    lengthBits = version < 10 ? 8 : 16;
    if ((eci ? 12 : 0)+4+lengthBits+8*bytes.length <= capacity) break;
  }
  if (version > 20) throw new RangeError('QR payload exceeds version 20');
  const bits = [];
  const append = (word,length) => {
    for (let i = length-1; i >= 0; i--) bits.push(bit(word,i));
  };
  if (eci) { append(7,4); append(26,8); } // UTF-8 ECI
  append(4,4);
  append(bytes.length,lengthBits);
  for (const byte of bytes) append(byte,8);
  append(0,Math.min(4,capacity-bits.length));
  append(0,(8-bits.length%8)%8);
  for (let pad = 236; bits.length < capacity; pad ^= 236^17) append(pad,8);
  const data = new Array(bits.length/8).fill(0);
  bits.forEach((value,i) => { data[i>>>3] |= value << (7-i%8); });
  const words = interleave(data,ec,count);

  const size = 17+4*version;
  const grid = Array.from({length:size},() => new Uint8Array(size));
  const fixed = grid.map(row => row.slice());
  const set = (x,y,value) => { grid[y][x] = value; fixed[y][x] = 1; };
  for (let i = 0; i < size; i++) { set(6,i,1-i%2); set(i,6,1-i%2); }
  for (const [x,y] of [[3,3],[size-4,3],[3,size-4]]) {
    for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) {
      if (grid[y+j]?.[x+i] === undefined) continue;
      const ring = Math.max(Math.abs(i),Math.abs(j));
      set(x+i,y+j,Number(ring !== 2 && ring !== 4));
    }
  }
  if (version >= 2) {
    const n = Math.floor(version/7)+2;
    const step = 2*Math.floor((version*4+n*2+1)/(2*n-2));
    const centers = [6,...Array.from({length:n-1},(_,i) => size-7-(n-2-i)*step)];
    for (const x of centers) for (const y of centers) {
      if ((x === 6 && (y === 6 || y === size-7)) || (x === size-7 && y === 6)) continue;
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
        set(x+i,y+j,Number(Math.max(Math.abs(i),Math.abs(j)) !== 1));
      }
    }
  }
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ (bit(rem,11)*0x1f25);
    const word = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const x = size-11+i%3, y = Math.floor(i/3);
      set(x,y,bit(word,i));
      set(y,x,bit(word,i));
    }
  }
  drawFormat(set,size,level,0);
  let index = 0;
  for (let right = size-1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let i = 0; i < size; i++) {
      const y = ((right+1)&2) === 0 ? size-1-i : i;
      for (const x of [right,right-1]) {
        if (!fixed[y][x]) {
          grid[y][x] = bit(words[index>>>3],7-index%8);
          index++;
        }
      }
    }
  }
  let best, bestMask, bestScore = Infinity;
  for (const [mask,fn] of masks.entries()) {
    const candidate = grid.map((row,y) => row.map((value,x) => value ^ Number(!fixed[y][x] && !fn(x,y))));
    drawFormat((x,y,value) => { candidate[y][x] = value; },size,level,mask);
    const score = penalty(candidate);
    if (score < bestScore) { best = candidate; bestMask = mask; bestScore = score; }
  }
  return { version, level, mask: bestMask, matrix: best.map(row => Array.from(row)) };
}

export function qrSvg(text, options) {
  const {matrix} = qrMatrix(text,options);
  const view = matrix.length+8;
  const path = matrix.flatMap((row,y) => row.flatMap((value,x) => value ? ['M'+(x+4)+' '+(y+4)+'h1v1h-1z'] : [])).join('');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+view+' '+view+'" shape-rendering="crispEdges"><rect width="'+view+'" height="'+view+'" fill="#ffffff"/><path fill="#0a1321" d="'+path+'"/></svg>';
}
