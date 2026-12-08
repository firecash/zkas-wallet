// The LevelDB reader behind "Search this phone for the lost key" (src/lib/ldbscan.ts). An
// overwritten localStorage value stays in the WebView's LevelDB files until a compaction: these
// tests write files in the real on-disk formats (test/helpers/leveldb-writer.ts) and check that
// the OLD value of a key comes back, from the log and from a table, compressed or not.
import { describe, expect, it } from "vitest";
import { parseLog, parseTable, scanLevelDb, snappyDecompress } from "../src/lib/ldbscan";
import { logFile, tableFile, snappyLiteral } from "./helpers/leveldb-writer";

const OLD_HEX = "a1".repeat(32);
const NEW_HEX = "b2".repeat(32);
const PHRASE = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const T = "9eb872a20000000000000000000000ff";

describe("snappy", () => {
  it("literal and copy elements", () => {
    // len 8, literal "abcd", copy-1 (len 4, offset 4)
    const src = new Uint8Array([8, 3 << 2, 97, 98, 99, 100, 0b000_000_01, 4]);
    expect(new TextDecoder().decode(snappyDecompress(src))).toBe("abcdabcd");
  });
  it("copy-2 element and overlapping copy", () => {
    // "ab" + copy-2(len 6, off 2) = "abababab"
    const src = new Uint8Array([8, 1 << 2, 97, 98, ((6 - 1) << 2) | 2, 2, 0]);
    expect(new TextDecoder().decode(snappyDecompress(src))).toBe("abababab");
  });
  it("rejects a copy before the start", () => {
    expect(() => snappyDecompress(new Uint8Array([4, 0b000_000_01, 9]))).toThrow();
  });
  it("round trip of a literal stream", () => {
    const data = Array.from({ length: 300 }, (_, i) => (i * 7) & 0xff);
    expect(Array.from(snappyDecompress(new Uint8Array(snappyLiteral(data))))).toEqual(data);
  });
});

describe("the write-ahead log", () => {
  it("returns every write of a key, the overwritten one included, in order", () => {
    const f = logFile([[{ key: `device_seed_${T}`, value: OLD_HEX }], [{ key: "status_cache", value: "{}" }], [{ key: `device_seed_${T}`, value: NEW_HEX }]]);
    const slot = parseLog(f).filter((e) => e.key === `device_seed_${T}`).map((e) => e.value);
    expect(slot).toEqual([OLD_HEX, NEW_HEX]);
  });
  it("reassembles a record split across 32 KiB blocks", () => {
    const big = "x".repeat(70_000);
    const f = logFile([[{ key: "history_cache", value: big }, { key: `device_seed_${T}`, value: OLD_HEX }]]);
    expect(f.length).toBeGreaterThan(65_536);
    const e = parseLog(f);
    expect(e.find((x) => x.key === "history_cache")?.value.length).toBe(70_000);
    expect(e.find((x) => x.key === `device_seed_${T}`)?.value).toBe(OLD_HEX);
  });
  it("reads UTF-16 values", () => {
    const f = logFile([[{ key: "device_mnemonic", value: PHRASE, utf16: true }]]);
    expect(parseLog(f)[0].value).toBe(PHRASE);
  });
  it("survives a torn tail", () => {
    const f = logFile([[{ key: `device_seed_${T}`, value: OLD_HEX }], [{ key: `device_seed_${T}`, value: NEW_HEX }]]);
    const torn = f.subarray(0, f.length - 20);
    expect(parseLog(torn).map((e) => e.value)).toEqual([OLD_HEX]);
  });
});

describe("tables", () => {
  for (const snappy of [false, true]) {
    it(`both versions of an overwritten key, ${snappy ? "Snappy-compressed" : "uncompressed"} block`, () => {
      const f = tableFile(
        [
          { key: `device_seed_${T}`, value: NEW_HEX, seq: 9 },
          { key: `device_seed_${T}`, value: OLD_HEX, seq: 3 },
          { key: "device_mnemonic", value: PHRASE, seq: 2 },
        ],
        { snappy },
      );
      const e = parseTable(f).entries;
      expect(e.filter((x) => x.key === `device_seed_${T}`).map((x) => x.value)).toEqual([NEW_HEX, OLD_HEX]);
    });
  }
  it("skips deletion markers", () => {
    const f = tableFile([{ key: `device_seed_${T}`, value: "", seq: 9, deleted: true }]);
    expect(parseTable(f).entries).toEqual([]);
  });
});

describe("candidates", () => {
  const sealed = { saltB64: "c2FsdHNhbHRzYWx0c2FsdA==", ivB64: "aXZpdml2aXZpdml2", ciphertextB64: "Y2lwaGVydGV4dGNpcGhlcnRleHRjaXBoZXI=" };
  const files = () => [
    { name: "000004.log", bytes: logFile([[{ key: `device_seed_${T}`, value: NEW_HEX }], [{ key: "app_lock_v2", value: JSON.stringify({ version: 2, kind: "pin", wallets: { [T]: sealed } }) }], [{ key: "status_cache", value: `{"txid":"${"c3".repeat(32)}"}` }]]) },
    { name: "000005.ldb", bytes: tableFile([{ key: `device_seed_${T}`, value: OLD_HEX, seq: 3 }, { key: "device_mnemonic", value: PHRASE, seq: 2 }], { snappy: true }) },
    { name: "LOG", bytes: new TextEncoder().encode("Recovering log #4") },
  ];
  it("first pass: only values written under secret keys", () => {
    const c = scanLevelDb(files());
    expect(new Set(c.secrets)).toEqual(new Set([NEW_HEX, OLD_HEX, PHRASE]));
    expect(c.sealed).toEqual([sealed]);
  });
  it("deep pass: every value and the raw bytes (transaction ids too)", () => {
    const c = scanLevelDb(files(), { deep: true });
    expect(c.secrets).toEqual(expect.arrayContaining([NEW_HEX, OLD_HEX, PHRASE, "c3".repeat(32)]));
  });
  it("deep pass still finds a value whose record framing is damaged", () => {
    const f = logFile([[{ key: `device_seed_${T}`, value: OLD_HEX }]]);
    f[4] = 0xff; // record length corrupted
    f[5] = 0xff;
    expect(scanLevelDb([{ name: "000009.log", bytes: f }]).secrets).toEqual([]);
    expect(scanLevelDb([{ name: "000009.log", bytes: f }], { deep: true }).secrets).toEqual([OLD_HEX]);
  });
  it("garbage files do not throw", () => {
    const junk = new Uint8Array(5000).map((_, i) => (i * 31) & 0xff);
    expect(() => scanLevelDb([{ name: "000001.ldb", bytes: junk }, { name: "000002.log", bytes: junk }], { deep: true })).not.toThrow();
  });
  it("phrases: 12..24 words in multiples of three only", () => {
    const eleven = PHRASE.split(" ").slice(0, 11).join(" ");
    const f = logFile([[{ key: "device_seed_x", value: eleven }]]);
    expect(scanLevelDb([{ name: "1.log", bytes: f }]).secrets).toEqual([]);
  });
});
