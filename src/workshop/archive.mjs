// A deliberately small subset of ZIP. Read bytes into a bounded map, never extract
// an archive directly onto a filesystem. The publisher writes this exact subset.
import { crc32, deflateRawSync, inflateRaw } from 'node:zlib';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';

const inflate = promisify(inflateRaw);
const MiB = 1024 * 1024;
export const bounds = Object.freeze({ zip: 96 * MiB, expanded: 160 * MiB, file: 40 * MiB,
  count: 1500, manifest: 512 * 1024, catalog: 4 * MiB, preview: 256 * 1024 });
export const themeBounds = Object.freeze({ ...bounds, zip: 24 * MiB, expanded: 24 * MiB, file: 16 * MiB, count: 32 });
export const sha256 = data => createHash('sha256').update(data).digest('hex');
export function failure(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
export function check(ok, message = '工坊压缩包格式无效', status) {
  if (!ok) throw failure(message, status);
}
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
export function checkPath(path) {
  check(typeof path === 'string' && path.length <= 164 && path.split('/').length <= 12 &&
    path.split('/').every(part => /^[a-zA-Z0-9_@+-][a-zA-Z0-9_@+.-]{0,109}$/.test(part) &&
      !part.endsWith('.') && !reserved.test(part)), '工坊包包含不安全的文件路径');
  return path;
}
function addPath(path, names, directories) {
  const key = checkPath(path).toLowerCase();
  check(!names.has(key) && !directories.has(key), '工坊包包含重名文件');
  let prefix = '';
  for (const part of key.split('/').slice(0, -1)) {
    prefix += (prefix ? '/' : '') + part;
    check(!names.has(prefix), '工坊包的文件与目录冲突');
    directories.add(prefix);
  }
  names.add(key);
}
export async function unpackZip(buffer, limits = bounds) {
  check(Buffer.isBuffer(buffer) && buffer.length >= 22 && buffer.length <= limits.zip);
  const end = buffer.length - 22;
  const u16 = offset => buffer.readUInt16LE(offset);
  const u32 = offset => buffer.readUInt32LE(offset);
  check(u32(end) === 0x06054b50 && !u32(end + 4) && !u16(end + 20));
  const count = u16(end + 10), start = u32(end + 16);
  check(count > 0 && count <= limits.count && count === u16(end + 8) && start + u32(end + 12) === end);
  const names = new Set(), dirs = new Set(), entries = [];
  let index = start, size = 0;
  for (let i = 0; i < count; i++) {
    check(index + 46 <= end && u32(index) === 0x02014b50);
    const flags = u16(index + 8), method = u16(index + 10);
    const crc = u32(index + 16), packed = u32(index + 20), bytes = u32(index + 24);
    const length = u16(index + 28), offset = u32(index + 42), mode = u32(index + 38);
    // Reject encrypted files, split archives, links/devices, ZIP64, metadata
    // aliases and data descriptors. Directory entries aren't needed.
    check((flags & ~0x806) === 0 && [0, 8].includes(method) && !u16(index + 34) &&
      !u16(index + 30) && !u16(index + 32) && !(mode & 0x410) &&
      [0, 0x8000].includes((mode >>> 16) & 0xf000));
    check(index + 46 + length <= end && offset + 30 + length + packed <= start);
    const nameBytes = buffer.subarray(index + 46, index + 46 + length);
    const path = nameBytes.toString('latin1');
    addPath(path, names, dirs);
    size += bytes;
    check(bytes <= (path === 'starport.json' ? limits.manifest : limits.file) &&
      size <= limits.expanded, '工坊包解压后过大', 413);
    check(u32(offset) === 0x04034b50 && u16(offset + 6) === flags && u16(offset + 8) === method &&
      u32(offset + 14) === crc && u32(offset + 18) === packed && u32(offset + 22) === bytes &&
      u16(offset + 26) === length && !u16(offset + 28) && nameBytes.equals(buffer.subarray(offset + 30, offset + 30 + length)));
    entries.push({ path, method, offset, data: offset + 30 + length, packed, bytes, crc });
    index += 46 + length;
  }
  check(index === end);
  let pointer = 0;
  const files = new Map();
  for (const entry of entries.sort((a, b) => a.offset - b.offset)) {
    check(pointer === entry.offset);
    pointer = entry.data + entry.packed;
    const chunk = buffer.subarray(entry.data, pointer);
    let bytes = chunk;
    if (entry.method === 8) {
      try {
        const result = await inflate(chunk, { maxOutputLength: Math.max(1, entry.bytes), info: true });
        check(result.engine.bytesWritten === chunk.length);
        bytes = result.buffer;
      } catch { throw failure('工坊包解压失败，文件损坏或超出大小限制'); }
    }
    check(bytes.length === entry.bytes && crc32(bytes) === entry.crc, '工坊包文件校验失败');
    files.set(entry.path, bytes);
  }
  check(pointer === start && files.has('starport.json'), '找不到有效的 starport.json');
  return files;
}

// Reproducible archives with fixed timestamps and portable paths. Stored files
// are valid ZIP entries too and avoid needless compression of image data.
export function packZip(files) {
  const chunks = [], directory = [], names = new Set(), dirs = new Set();
  let offset = 0, size = 0;
  check(files.size > 0 && files.size <= bounds.count);
  for (const path of [...files.keys()].sort()) {
    addPath(path, names, dirs);
    const bytes = files.get(path), name = Buffer.from(path);
    check(Buffer.isBuffer(bytes) && bytes.length <= (path === 'starport.json' ? bounds.manifest : bounds.file));
    check((size += bytes.length) <= bounds.expanded);
    const zipped = /\.(?:png|webp|jpe?g|ogg|woff2?)$/i.test(path) ? bytes : deflateRawSync(bytes, { level: 9 });
    const method = zipped.length < bytes.length ? 8 : 0;
    const body = method ? zipped : bytes;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    chunks.push(header, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    offset += header.length + name.length + body.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.reduce((sum, bytes) => sum + bytes.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  check(offset + end.readUInt32LE(12) + 22 <= bounds.zip, '工坊包超过大小限制', 413);
  return Buffer.concat([...chunks, ...directory, end]);
}
