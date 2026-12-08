// A minimal LevelDB writer for tests of src/lib/ldbscan.ts: write-ahead log records and table
// files in the on-disk formats Chromium's localStorage uses (keys `_<origin>\0\x01<key>`, values
// `\x01<latin-1>`). Checksums are zero: the reader does not verify them, as a damaged record is
// still worth reading for a lost key.

const ORIGIN = "https://localhost";

function varint(n: number): number[] {
  const out: number[] = [];
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}

const latin1 = (s: string) => Array.from(s, (c) => c.charCodeAt(0) & 0xff);
export const lsKey = (k: string): number[] => [0x5f, ...latin1(ORIGIN), 0, 1, ...latin1(k)];
export const lsValue = (v: string): number[] => [1, ...latin1(v)];
export const lsValueUtf16 = (v: string): number[] => [0, ...Array.from(v).flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8])];

function batch(seq: number, puts: { key: string; value: string; utf16?: boolean }[], dels: string[] = []): number[] {
  const out: number[] = [];
  for (let i = 0; i < 8; i++) out.push(i < 4 ? (seq >>> (8 * i)) & 0xff : 0);
  const count = puts.length + dels.length;
  out.push(count & 0xff, (count >> 8) & 0xff, 0, 0);
  for (const p of puts) {
    const k = lsKey(p.key);
    const v = p.utf16 ? lsValueUtf16(p.value) : lsValue(p.value);
    out.push(1, ...varint(k.length), ...k, ...varint(v.length), ...v);
  }
  for (const d of dels) {
    const k = lsKey(d);
    out.push(0, ...varint(k.length), ...k);
  }
  return out;
}

/** A `.log` file holding one batch per element (each a list of puts), framed in 32 KiB blocks. */
export function logFile(batches: { key: string; value: string; utf16?: boolean }[][]): Uint8Array {
  const BLOCK = 32768;
  const out: number[] = [];
  let seq = 1;
  for (const b of batches) {
    const data = batch(seq, b);
    seq += b.length;
    let p = 0;
    let first = true;
    while (true) {
      let left = BLOCK - (out.length % BLOCK);
      if (left < 7) {
        for (let i = 0; i < left; i++) out.push(0);
        left = BLOCK;
      }
      const n = Math.min(left - 7, data.length - p);
      const last = p + n === data.length;
      const type = first && last ? 1 : first ? 2 : last ? 4 : 3;
      out.push(0, 0, 0, 0, n & 0xff, (n >> 8) & 0xff, type, ...data.slice(p, p + n));
      p += n;
      first = false;
      if (last) break;
    }
  }
  return new Uint8Array(out);
}

/** Snappy, literals only (a valid stream every decoder accepts). */
export function snappyLiteral(data: number[]): number[] {
  const out = varint(data.length);
  for (let p = 0; p < data.length; p += 60) {
    const chunk = data.slice(p, p + 60);
    if (chunk.length <= 60) out.push((chunk.length - 1) << 2, ...chunk);
  }
  return out;
}

/** A `.ldb` table: one data block holding `entries` (internal keys: user key + sequence + type 1). */
export function tableFile(entries: { key: string; value: string; seq: number; deleted?: boolean }[], opts: { snappy?: boolean } = {}): Uint8Array {
  const sorted = [...entries];
  const block: number[] = [];
  for (const e of sorted) {
    const ikey = [...lsKey(e.key)];
    const tag = e.seq * 256 + (e.deleted ? 0 : 1);
    for (let i = 0; i < 8; i++) ikey.push(Math.floor(tag / 2 ** (8 * i)) & 0xff);
    const v = e.deleted ? [] : lsValue(e.value);
    block.push(...varint(0), ...varint(ikey.length), ...varint(v.length), ...ikey, ...v);
  }
  block.push(0, 0, 0, 0, 1, 0, 0, 0); // one restart at 0, count 1
  const stored = opts.snappy ? snappyLiteral(block) : block;
  const file: number[] = [...stored, opts.snappy ? 1 : 0, 0, 0, 0, 0];
  const dataSize = stored.length;
  // index block: one entry pointing at the data block
  const ikey = [...lsKey("zzzz"), 0, 0, 0, 0, 0, 0, 0, 0];
  const handle = [...varint(0), ...varint(dataSize)];
  const index = [...varint(0), ...varint(ikey.length), ...varint(handle.length), ...ikey, ...handle, 0, 0, 0, 0, 1, 0, 0, 0];
  const indexOff = file.length;
  file.push(...index, 0, 0, 0, 0, 0);
  const footer = [...varint(0), ...varint(0), ...varint(indexOff), ...varint(index.length)];
  while (footer.length < 40) footer.push(0);
  footer.push(0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb);
  file.push(...footer);
  return new Uint8Array(file);
}
