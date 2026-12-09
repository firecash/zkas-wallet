// Reading the app's OWN localStorage history, to find a wallet key that was overwritten.
//
// Android's WebView keeps localStorage in a LevelDB directory (app_webview/Default/Local Storage/
// leveldb). LevelDB never edits a value in place: a new value is APPENDED to the write-ahead log
// (`*.log`) and the old one stays in the files until a compaction drops it. So a key that the
// December 2026 "Add account" overwrite replaced (deviceseed.ts `persistSeedFor`) can still be
// sitting in those files, byte for byte. This module parses them (no LevelDB library: the log
// record format, the table format and Snappy are small and fixed) and returns every string that
// is SHAPED like a wallet secret. Nothing here decides ownership: keyrecovery.ts tests each
// candidate by deriving the address, so a wrong candidate can never be filed as a key.
//
// Pure functions over bytes, no I/O, no logging. Candidates are secrets: callers must never send,
// show or log them.

/** One decoded localStorage write (or a value found inside a table block). */
export interface LdbEntry {
  key: string;
  value: string;
}

const enc = new TextDecoder("latin1");

function varint(b: Uint8Array, pos: number): [number, number] {
  let r = 0;
  let shift = 0;
  for (let i = 0; i < 5; i++) {
    if (pos >= b.length) throw new Error("varint past end");
    const x = b[pos++];
    r += (x & 0x7f) * 2 ** shift;
    if (!(x & 0x80)) return [r, pos];
    shift += 7;
  }
  throw new Error("varint too long");
}

/** Snappy raw-format decompression (what LevelDB uses for table blocks). Throws on bad input. */
export function snappyDecompress(src: Uint8Array): Uint8Array {
  let [len, p] = varint(src, 0);
  if (len > 64 << 20) throw new Error("snappy: too large");
  const out = new Uint8Array(len);
  let o = 0;
  while (p < src.length) {
    const tag = src[p++];
    const kind = tag & 3;
    if (kind === 0) {
      let n = tag >> 2;
      if (n >= 60) {
        const bytes = n - 59;
        n = 0;
        for (let i = 0; i < bytes; i++) n |= src[p++] << (8 * i);
        n >>>= 0;
      }
      n += 1;
      if (p + n > src.length || o + n > len) throw new Error("snappy: literal overrun");
      out.set(src.subarray(p, p + n), o);
      p += n;
      o += n;
      continue;
    }
    let n: number;
    let off: number;
    if (kind === 1) {
      n = ((tag >> 2) & 7) + 4;
      off = ((tag >> 5) << 8) | src[p++];
    } else if (kind === 2) {
      n = (tag >> 2) + 1;
      off = src[p] | (src[p + 1] << 8);
      p += 2;
    } else {
      n = (tag >> 2) + 1;
      off = (src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24)) >>> 0;
      p += 4;
    }
    if (off === 0 || off > o || o + n > len) throw new Error("snappy: bad copy");
    for (let i = 0; i < n; i++, o++) out[o] = out[o - off];
  }
  if (o !== len) throw new Error("snappy: short output");
  return out;
}

/// Chromium's localStorage encoding: a leading 0 means UTF-16LE, 1 means Latin-1. Keys are
/// `_<origin>\0<encoded key>`; values are an encoded string. Anything else is returned raw.
function decodeChromiumString(b: Uint8Array): string {
  if (b.length && b[0] === 0 && (b.length - 1) % 2 === 0) {
    let s = "";
    for (let i = 1; i + 1 < b.length; i += 2) s += String.fromCharCode(b[i] | (b[i + 1] << 8));
    return s;
  }
  if (b.length && b[0] === 1) return enc.decode(b.subarray(1));
  return enc.decode(b);
}

function decodeKey(b: Uint8Array): string {
  const nul = b.indexOf(0);
  if (b[0] === 0x5f /* _ */ && nul > 0) return decodeChromiumString(b.subarray(nul + 1));
  return enc.decode(b);
}

/// A LevelDB WriteBatch: sequence (8), count (4), then (tag, key[, value]) records.
function parseBatch(b: Uint8Array, out: LdbEntry[]): void {
  let p = 12;
  while (p < b.length) {
    const tag = b[p++];
    let kl: number;
    [kl, p] = varint(b, p);
    const key = b.subarray(p, p + kl);
    p += kl;
    if (tag === 1) {
      let vl: number;
      [vl, p] = varint(b, p);
      out.push({ key: decodeKey(key), value: decodeChromiumString(b.subarray(p, p + vl)) });
      p += vl;
    } else if (tag !== 0) {
      return; // not a batch record: stop, the raw sweep still covers these bytes
    }
  }
}

/** Every write recorded in a LevelDB write-ahead log (`*.log`), oldest first. Tolerates a torn tail. */
export function parseLog(file: Uint8Array): LdbEntry[] {
  const out: LdbEntry[] = [];
  const BLOCK = 32768;
  let pending: Uint8Array[] = [];
  let p = 0;
  while (p + 7 <= file.length) {
    const left = BLOCK - (p % BLOCK);
    if (left < 7) {
      p += left;
      continue;
    }
    const len = file[p + 4] | (file[p + 5] << 8);
    const type = file[p + 6];
    const start = p + 7;
    if (type === 0 && len === 0) {
      p += left; // zero padding to the block end
      continue;
    }
    if (start + len > file.length || len > left - 7) break;
    const frag = file.subarray(start, start + len);
    p = start + len;
    if (type === 1) pending = [frag];
    else if (type === 2) pending = [frag];
    else if (type === 3) pending.push(frag);
    else if (type === 4) pending.push(frag);
    else {
      pending = [];
      continue;
    }
    if (type === 1 || type === 4) {
      const total = pending.reduce((a, f) => a + f.length, 0);
      const rec = new Uint8Array(total);
      let o = 0;
      for (const f of pending) {
        rec.set(f, o);
        o += f.length;
      }
      pending = [];
      try {
        parseBatch(rec, out);
      } catch {
        /* a damaged record: the raw sweep still covers it */
      }
    }
  }
  return out;
}

function readBlock(file: Uint8Array, off: number, size: number): Uint8Array {
  if (off + size + 5 > file.length) throw new Error("block past end");
  const raw = file.subarray(off, off + size);
  const type = file[off + size];
  if (type === 0) return raw;
  if (type === 1) return snappyDecompress(raw);
  throw new Error("unknown block compression");
}

function blockEntries(block: Uint8Array): { key: Uint8Array; value: Uint8Array }[] {
  const out: { key: Uint8Array; value: Uint8Array }[] = [];
  if (block.length < 4) return out;
  const nRestarts = block[block.length - 4] | (block[block.length - 3] << 8) | (block[block.length - 2] << 16) | (block[block.length - 1] << 24);
  const end = block.length - 4 - 4 * nRestarts;
  if (end < 0) return out;
  let p = 0;
  let last = new Uint8Array(0);
  while (p < end) {
    let shared: number, nonShared: number, vl: number;
    [shared, p] = varint(block, p);
    [nonShared, p] = varint(block, p);
    [vl, p] = varint(block, p);
    if (shared > last.length || p + nonShared + vl > end) break;
    const key = new Uint8Array(shared + nonShared);
    key.set(last.subarray(0, shared));
    key.set(block.subarray(p, p + nonShared), shared);
    p += nonShared;
    out.push({ key, value: block.subarray(p, p + vl) });
    p += vl;
    last = key;
  }
  return out;
}

/// Every entry of a LevelDB table (`*.ldb` / `*.sst`), including OLDER versions of a key that a
/// memtable flush wrote side by side with the newer one. Internal keys carry an 8-byte trailer
/// (sequence << 8 | type); type 0 is a deletion and has no value worth reading.
export function parseTable(file: Uint8Array): { entries: LdbEntry[]; blocks: Uint8Array[] } {
  const entries: LdbEntry[] = [];
  const blocks: Uint8Array[] = [];
  if (file.length < 48) return { entries, blocks };
  const foot = file.subarray(file.length - 48);
  let p = 0;
  [, p] = varint(foot, p); // metaindex offset
  [, p] = varint(foot, p); // metaindex size
  let io: number, is: number;
  [io, p] = varint(foot, p);
  [is] = varint(foot, p);
  const index = readBlock(file, io, is);
  for (const ie of blockEntries(index)) {
    try {
      let q = 0;
      let off: number, size: number;
      [off, q] = varint(ie.value, q);
      [size] = varint(ie.value, q);
      const data = readBlock(file, off, size);
      blocks.push(data);
      for (const e of blockEntries(data)) {
        if (e.key.length < 8) continue;
        const type = e.key[e.key.length - 8];
        if (type !== 1) continue;
        entries.push({ key: decodeKey(e.key.subarray(0, e.key.length - 8)), value: decodeChromiumString(e.value) });
      }
    } catch {
      /* one bad block: the others still count */
    }
  }
  return { entries, blocks };
}

/** What `scanLevelDb` found: secret-shaped strings, sealed entries, and where they came from. */
export interface LdbCandidates {
  /** 64-hex strings and 12..24-word lowercase phrases. */
  secrets: string[];
  /** Sealed entries (`{saltB64, ivB64, ciphertextB64[, kdf]}`) from every lock record ever written. */
  sealed: { saltB64: string; ivB64: string; ciphertextB64: string; kdf?: string }[];
}

// No lookbehind: WebKit before Safari 16.4 cannot parse it, and this module is in the main chunk,
// so the whole app failed to start on such a Mac ("Invalid regular expression: invalid group
// specifier name", owner, 9 Dec). The boundary before a match is captured instead: group 1.
const HEX_RE = /(?:^|[^0-9a-fA-F])([0-9a-fA-F]{64})(?![0-9a-fA-F])/g;
const PHRASE_RE = /(?:^|[^a-z])((?:[a-z]{3,8} ){11,23}[a-z]{3,8})(?![a-z])/g;
const SEALED_RE = /\{"saltB64":"([A-Za-z0-9+/=]{8,64})","ivB64":"([A-Za-z0-9+/=]{8,64})","ciphertextB64":"([A-Za-z0-9+/=]{16,4096})"(?:,"kdf":"([a-z0-9]{1,16})")?\}/g;

/// Keys whose values are (or were) secrets: every seed slot and stray, the master phrase, the lock
/// record (sealed entries). Values of other keys (status caches, history) are full of 64-hex
/// transaction ids, which would only cost derivations; they are swept only in the deep pass.
export function isSecretKey(key: string): boolean {
  return key.startsWith("device_seed_") || key === "device_mnemonic" || key === "app_lock_v2";
}

function harvest(text: string, into: LdbCandidates, seen: Set<string>): void {
  for (const m of text.matchAll(HEX_RE)) {
    const v = m[1].toLowerCase();
    if (!seen.has(v)) {
      seen.add(v);
      into.secrets.push(v);
    }
  }
  for (const m of text.matchAll(PHRASE_RE)) {
    const phrase = m[1];
    const n = phrase.split(" ").length;
    if (n % 3 !== 0) continue;
    if (!seen.has(phrase)) {
      seen.add(phrase);
      into.secrets.push(phrase);
    }
  }
  for (const m of text.matchAll(SEALED_RE)) {
    const k = "sealed:" + m[3];
    if (seen.has(k)) continue;
    seen.add(k);
    into.sealed.push(m[4] ? { saltB64: m[1], ivB64: m[2], ciphertextB64: m[3], kdf: m[4] } : { saltB64: m[1], ivB64: m[2], ciphertextB64: m[3] });
  }
}

/**
 * Candidates from a set of LevelDB files (name -> bytes).
 *
 * `deep: false` reads only the values written under secret keys (seed slots, strays, the master
 * phrase, the lock record), from the parsed log records and table entries. `deep: true` also
 * sweeps EVERY value and the raw (and decompressed) bytes of every file, for records whose framing
 * is damaged; it returns many more 64-hex strings (transaction ids), so it is the second pass.
 */
export function scanLevelDb(files: { name: string; bytes: Uint8Array }[], opts: { deep?: boolean } = {}): LdbCandidates {
  const out: LdbCandidates = { secrets: [], sealed: [] };
  const seen = new Set<string>();
  const raws: Uint8Array[] = [];
  for (const f of files) {
    let entries: LdbEntry[] = [];
    try {
      if (/\.log$/.test(f.name)) entries = parseLog(f.bytes);
      else if (/\.(ldb|sst)$/.test(f.name)) {
        const t = parseTable(f.bytes);
        entries = t.entries;
        if (opts.deep) raws.push(...t.blocks);
      }
    } catch {
      /* unreadable file: the raw sweep below still covers it in the deep pass */
    }
    for (const e of entries) if (opts.deep || isSecretKey(e.key)) harvest(e.value, out, seen);
    if (opts.deep) raws.push(f.bytes);
  }
  for (const r of raws) {
    // Latin-1 values sit in the bytes as they are; UTF-16 values every other byte.
    harvest(enc.decode(r), out, seen);
    let odd = "";
    for (let i = 0; i + 1 < r.length; i += 2) odd += r[i + 1] === 0 ? String.fromCharCode(r[i]) : "\u0001";
    harvest(odd, out, seen);
  }
  return out;
}
