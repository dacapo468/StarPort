import { check } from '../workshop/archive.mjs';

const bad = '视频格式、轨道、尺寸或时长无效';
const need = ok => check(ok, bad, 422);
const allowed = (width, height, seconds) => need(width > 0 && height > 0 && width <= 3840 && height <= 2160 && seconds > 0 && seconds <= 60);

function mp4(bytes) {
  const u32 = offset => bytes.readUInt32BE(offset);
  function boxes(start, end) {
    const results = [];
    while (start < end) {
      need(end - start >= 8 && results.length < 4096);
      let length = u32(start), header = 8;
      if (length === 1) {
        need(end - start >= 16);
        length = Number(bytes.readBigUInt64BE(start + 8));
        header = 16;
      }
      if (length === 0) length = end - start;
      need(length >= header && length <= end - start);
      results.push({ name: bytes.toString('latin1', start + 4, start + 8), start: start + header, end: start + length });
      start += length;
    }
    return results;
  }
  const children = box => boxes(box.start, box.end);
  function one(list, type, size = 0) {
    const matches = list.filter(box => box.name === type);
    need(matches.length === 1 && matches[0].end - matches[0].start >= size);
    return matches[0];
  }
  function timing(list, name) {
    const box = one(list, name, 20);
    const v = bytes[box.start];
    need(v === 0 || v === 1 && box.end - box.start >= 32);
    const i = box.start + (v ? 20 : 12);
    const scale = u32(i);
    const seconds = (v ? Number(bytes.readBigUInt64BE(i + 4)) : u32(i + 4)) / scale;
    need(seconds > 0 && seconds <= 60);
    return { seconds, scale };
  }
  const top = boxes(0, bytes.length);
  const ftyp = one(top, 'ftyp', 8);
  need(top[0] === ftyp && !((ftyp.end - ftyp.start) % 4) && ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'av01'].includes(bytes.toString('latin1', ftyp.start, ftyp.start + 4)));
  const data = top.filter(box => box.name === 'mdat' && box.end > box.start);
  need(data.length > 0 && data.length <= 8 && !top.some(box => box.name === 'moof'));
  const movie = children(one(top, 'moov'));
  need(!movie.some(box => box.name === 'mvex'));
  const tracks = movie.filter(box => box.name === 'trak');
  need(tracks.length > 0 && tracks.length <= 2);
  let video = 0, dimensions;
  for (const track of tracks) {
    const list = children(track);
    const tkhd = one(list, 'tkhd', 84);
    const media = children(one(list, 'mdia'));
    const h = one(media, 'hdlr', 12).start;
    const handler = bytes.toString('latin1', h + 8, h + 12);
    need(handler === 'vide' || handler === 'soun');
    const picture = handler === 'vide';
    const time = timing(media, 'mdhd');
    if (picture) {
      video++;
      dimensions = { width: u32(tkhd.end - 8) / 65536, height: u32(tkhd.end - 4) / 65536 };
      allowed(dimensions.width, dimensions.height, time.seconds);
    }
    const minf = children(one(media, 'minf'));
    const dref = one(children(one(minf, 'dinf')), 'dref', 8);
    const refs = boxes(dref.start + 8, dref.end);
    need(refs.length === 1 && u32(dref.start + 4) === 1 && refs[0].name === 'url ' &&
      refs[0].end - refs[0].start === 4 && u32(refs[0].start) === 1);
    const tables = children(one(minf, 'stbl'));
    const stsd = one(tables, 'stsd', 8);
    const entries = boxes(stsd.start + 8, stsd.end);
    need(u32(stsd.start + 4) === 1 && entries.length === 1);
    const entry = entries[0];
    need((picture ? ['avc1', 'avc3', 'vp09', 'av01'] : ['mp4a', 'Opus']).includes(entry.name) &&
      entry.end - entry.start >= (picture ? 78 : 28) && bytes.readUInt16BE(entry.start + 6) === 1);
    if (picture) {
      allowed(bytes.readUInt16BE(entry.start + 24), bytes.readUInt16BE(entry.start + 26), timing(movie, 'mvhd').seconds);
      const config = { avc1: 'avcC', avc3: 'avcC', av01: 'av1C', vp09: 'vpcC' }[entry.name];
      one(boxes(entry.start + 78, entry.end), config, 4);
    }
    const times = one(tables, 'stts', 8);
    const runs = u32(times.start + 4);
    need(runs > 0 && runs <= 120000 && times.start + 8 + runs * 8 === times.end);
    let units = 0, samples = 0;
    for (let i = times.start + 8; i < times.end; i += 8) {
      const n = u32(i), delta = u32(i + 4);
      need(n && delta);
      samples += n;
      units += n * delta;
      need(samples <= 120000 && units <= 60 * time.scale);
    }
    const offsets = tables.filter(box => box.name === 'stco' || box.name === 'co64');
    need(offsets.length === 1);
    const [chunks] = offsets;
    need(chunks.end - chunks.start >= 8 && u32(chunks.start) === 0);
    const count = u32(chunks.start + 4), width = chunks.name === 'stco' ? 4 : 8;
    need(count > 0 && count <= samples && chunks.end === chunks.start + 8 + count * width);
    const sizes = one(tables, 'stsz', 12);
    const fixed = u32(sizes.start + 4);
    need(u32(sizes.start) === 0 && u32(sizes.start + 8) === samples &&
      sizes.end === sizes.start + 12 + (fixed ? 0 : samples * 4));
    const mapping = one(tables, 'stsc', 8);
    const entriesCount = u32(mapping.start + 4);
    need(u32(mapping.start) === 0 && entriesCount > 0 && entriesCount <= count &&
      mapping.end === mapping.start + 8 + entriesCount * 12 && u32(mapping.start + 8) === 1);
    let sample = 0;
    for (let i = mapping.start + 8; i < mapping.end; i += 12) {
      const first = u32(i), perChunk = u32(i + 4);
      const next = i + 12 < mapping.end ? u32(i + 12) : count + 1;
      need(first < next && next <= count + 1 && perChunk > 0 &&
        u32(i + 8) === 1 && sample + perChunk * (next - first) <= samples);
      for (let chunk = first; chunk < next; chunk++) {
        const at = chunks.start + 8 + (chunk - 1) * width;
        const pos = width === 4 ? u32(at) : Number(bytes.readBigUInt64BE(at));
        let length = fixed * perChunk;
        if (!fixed) for (let j = 0; j < perChunk; j++) {
          const size = u32(sizes.start + 12 + (sample + j) * 4);
          need(size > 0);
          length += size;
        }
        need(data.some(box => pos >= box.start && pos + length <= box.end));
        sample += perChunk;
      }
    }
    need(sample === samples);
  }
  need(video === 1);
  return dimensions;
}

function webm(bytes) {
  function vint(offset, end, id) {
    let mask = 128, width = 1;
    while (mask && !(bytes[offset] & mask)) { mask >>= 1; width++; }
    need(mask && width <= (id ? 4 : 8) && offset + width <= end);
    let value = BigInt(id ? bytes[offset] : bytes[offset] & (mask - 1));
    for (let i = 1; i < width; i++) value = value * 256n + BigInt(bytes[offset + i]);
    const unknown = !id && value === (1n << BigInt(7 * width)) - 1n;
    return { value: Number(value), width, unknown };
  }
  function elements(start, end, allowSegment = false) {
    const results = [];
    while (start < end) {
      need(results.length < 16384);
      const id = vint(start, end, true);
      const size = vint(start + id.width, end, false);
      start += id.width + size.width;
      need(!size.unknown || allowSegment && id.value === 0x18538067);
      const next = size.unknown ? end : start + size.value;
      need(next <= end);
      results.push({ id: id.value, start, end: next });
      start = next;
    }
    return results;
  }
  function one(list, id, optional = false) {
    const values = list.filter(e => e.id === id);
    need(values.length === 1 || optional && !values.length);
    return values[0];
  }
  const kids = e => elements(e.start, e.end);
  const str = e => bytes.toString('latin1', e.start, e.end);
  const integer = e => {
    need(e.end - e.start >= 1 && e.end - e.start <= 6);
    return bytes.readUIntBE(e.start, e.end - e.start);
  };
  const root = elements(0, bytes.length, true);
  need(root.length === 2 && root[0].id === 0x1a45dfa3 && root[1].id === 0x18538067);
  need(str(one(kids(root[0]), 0x4282)) === 'webm');
  const segment = kids(root[1]);
  need(segment.some(e => e.id === 0x1f43b675 && e.end > e.start));
  const info = kids(one(segment, 0x1549a966));
  need(!info.some(e => [0x3cb923, 0x3eb923, 0x4444].includes(e.id)));
  const scale = one(info, 0x2ad7b1, true);
  const d = one(info, 0x4489);
  const size = d.end - d.start;
  need(size === 4 || size === 8);
  const timeUnit = (scale ? integer(scale) : 1e6) / 1e9;
  const seconds = (size === 4 ? bytes.readFloatBE(d.start) : bytes.readDoubleBE(d.start)) * timeUnit;
  const tracks = kids(one(segment, 0x1654ae6b));
  need(tracks.length <= 3);
  let video = 0, dimensions;
  const trackIds = new Set();
  for (const track of tracks.filter(e => e.id === 0xae)) {
    const fields = kids(track);
    need(!fields.some(e => e.id === 0x6d80 || e.id === 0xe2));
    const trackId = integer(one(fields, 0xd7));
    need(trackId > 0 && !trackIds.has(trackId));
    trackIds.add(trackId);
    const type = integer(one(fields, 0x83));
    const codec = str(one(fields, 0x86));
    if (type === 1) {
      need(['V_VP8', 'V_VP9', 'V_AV1'].includes(codec));
      const geometry = kids(one(fields, 0xe0));
      dimensions = { width: integer(one(geometry, 0xb0)), height: integer(one(geometry, 0xba)) };
      allowed(dimensions.width, dimensions.height, seconds);
      video++;
    } else need(type === 2 && ['A_OPUS', 'A_VORBIS'].includes(codec));
  }
  need(video === 1);
  let blocks = 0;
  for (const cluster of segment.filter(e => e.id === 0x1f43b675)) {
    const fields = kids(cluster);
    const timestamp = integer(one(fields, 0xe7));
    need(timestamp * timeUnit <= seconds);
    for (const field of fields) {
      const block = field.id === 0xa3 ? field : field.id === 0xa0 ? one(kids(field), 0xa1) : null;
      if (!block) continue;
      const id = vint(block.start, block.end, false);
      const offset = block.start + id.width;
      need(!id.unknown && trackIds.has(id.value) && block.end - offset >= 4);
      const time = (timestamp + bytes.readInt16BE(offset)) * timeUnit;
      need(time >= 0 && time <= seconds && ++blocks <= 120000);
    }
  }
  need(blocks > 0);
  return dimensions;
}

export const videoLimit = 16 * 1024 * 1024;
export function verifyVideo(content, extension) {
  need(content.length >= 32 && content.length <= videoLimit);
  if (extension === 'mp4') return mp4(content);
  if (extension === 'webm') return webm(content);
  need(false);
}
