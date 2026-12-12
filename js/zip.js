// 最小限の ZIP 書き出し・読み込み（無圧縮。写真は JPEG なので圧縮してもほぼ縮まない）

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/**
 * entries: [{ name: 'a/b.jpg', data: Blob | Uint8Array | string }]
 * 戻り値: zip の Blob
 */
export async function createZip(entries, onProgress) {
  if (entries.length > 0xffff) throw new Error('ファイル数が多すぎます');
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const { time, date } = dosDateTime(new Date());

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    let bytes;
    let part;
    if (typeof e.data === 'string') {
      bytes = enc.encode(e.data);
      part = bytes;
    } else if (e.data instanceof Blob) {
      bytes = new Uint8Array(await e.data.arrayBuffer());
      part = e.data; // 中身は Blob のまま持つ（メモリ節約）
    } else {
      bytes = e.data;
      part = bytes;
    }
    const crc = crc32(bytes);
    const size = bytes.length;
    bytes = null;
    const name = enc.encode(e.name);

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // ファイル名は UTF-8
    lv.setUint16(8, 0, true);      // 無圧縮
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    parts.push(local, part);

    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cd.set(name, 46);
    central.push(cd);

    offset += local.length + size;
    if (offset > 0xffffffff) throw new Error('バックアップが大きすぎます（4GBまで）');
    if (onProgress) onProgress(i + 1, entries.length);
  }

  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, eocd], { type: 'application/zip' });
}

/** zip ファイルを開く（必要な部分だけ読むので大きなファイルでもメモリを食いにくい） */
export async function openZip(file) {
  const bad = () => new Error('バックアップファイル（zip）として読み込めませんでした');
  const total = file.size;
  if (total < 22) throw bad();
  const tailLen = Math.min(total, 22 + 0xffff);
  const tail = new DataView(await file.slice(total - tailLen).arrayBuffer());
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw bad();
  const count = tail.getUint16(eocd + 10, true);
  const cdSize = tail.getUint32(eocd + 12, true);
  const cdOffset = tail.getUint32(eocd + 16, true);
  if (cdOffset === 0xffffffff || count === 0xffff) throw new Error('この形式の zip には対応していません');
  if (cdOffset + cdSize > total) throw bad();

  const cd = new DataView(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const dec = new TextDecoder();
  const entries = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.byteLength || cd.getUint32(p, true) !== 0x02014b50) throw bad();
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
    entries.set(name, {
      name,
      method: cd.getUint16(p + 10, true),
      crc: cd.getUint32(p + 16, true),
      compSize: cd.getUint32(p + 20, true),
      size: cd.getUint32(p + 24, true),
      offset: cd.getUint32(p + 42, true),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }

  async function blob(name, type = '') {
    const e = entries.get(name);
    if (!e) return null;
    const lh = new DataView(await file.slice(e.offset, e.offset + 30).arrayBuffer());
    if (lh.byteLength < 30 || lh.getUint32(0, true) !== 0x04034b50) throw bad();
    const start = e.offset + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    const raw = file.slice(start, start + e.compSize);
    if (e.method === 0) return new Blob([raw], { type });
    if (e.method === 8) {
      if (typeof DecompressionStream === 'undefined') throw new Error('この端末では圧縮された zip を開けません');
      const out = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
      return new Blob([out], { type });
    }
    throw new Error('この形式の zip には対応していません');
  }

  /** 中身が壊れていないか（CRC）を確かめる */
  async function verify(name) {
    const e = entries.get(name);
    const b = await blob(name);
    if (!e || !b) return false;
    const bytes = new Uint8Array(await b.arrayBuffer());
    return bytes.length === e.size && crc32(bytes) === e.crc;
  }

  async function text(name) {
    const b = await blob(name);
    return b ? b.text() : null;
  }

  return { entries, blob, text, verify };
}
