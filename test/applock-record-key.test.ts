import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// The lock record across releases (fix round, 5 Dec).
//
// rc32 opens every entry with `unseal` (its own PBKDF2 with the entry's salt) and reads an entry
// that does not open as a wrong PIN. A development build re-sealed records into the "hkdf1"
// record-key form, which rc32 cannot open: rolling back, or an rc32 tab left open, said "wrong
// PIN" to the right PIN. This release reads both forms, writes only the per-entry form, never
// rewrites a record on unlock, and keeps one PBKDF2 per unlock by sealing everything it writes
// with one shared salt. `rc32Opens` below is rc32's own read path. These tests use the real
// WebCrypto.

const PIN = "135790";
const SEEDS: Record<string, string> = {
  tokA: "11".repeat(32),
  tokB: "22".repeat(32),
  tokC: "33".repeat(32),
};
const PHRASE = "abandon ability able about above absent absorb abstract absurd abuse access accident";

type Rec = {
  version: 2;
  kind: "pin" | "passphrase";
  wallets: Record<string, { saltB64: string; ivB64: string; ciphertextB64: string; kdf?: string }>;
  mnemonic?: { saltB64: string; ivB64: string; ciphertextB64: string; kdf?: string };
  kdfSaltB64?: string;
};
const readRec = (): Rec => JSON.parse(localStorage.getItem("app_lock_v2") || "null");

/** A record exactly as the previous release wrote it: every entry with its own PBKDF2. */
async function writeOldFormatRecord(seeds = SEEDS, phrase: string | null = PHRASE): Promise<void> {
  const { seal } = await import("../src/backup");
  const wallets: Rec["wallets"] = {};
  for (const [tok, seed] of Object.entries(seeds)) wallets[tok] = await seal(seed, PIN);
  const rec: Rec = { version: 2, kind: "pin", wallets };
  if (phrase) rec.mnemonic = await seal(phrase, PIN);
  localStorage.setItem("app_lock_v2", JSON.stringify(rec));
  localStorage.setItem("wallet_token", "tokA");
}

/** Count PBKDF2 runs (the 600k stretch) made through WebCrypto from now on. */
function countPbkdf2(): { n: () => number } {
  let n = 0;
  const subtle = crypto.subtle;
  const bits = subtle.deriveBits.bind(subtle);
  const key = subtle.deriveKey.bind(subtle);
  vi.spyOn(subtle, "deriveBits").mockImplementation(((alg: { name?: string }, ...rest: unknown[]) => {
    if (alg?.name === "PBKDF2") n++;
    return (bits as (...a: unknown[]) => Promise<ArrayBuffer>)(alg, ...rest);
  }) as typeof subtle.deriveBits);
  vi.spyOn(subtle, "deriveKey").mockImplementation(((alg: { name?: string }, ...rest: unknown[]) => {
    if (alg?.name === "PBKDF2") n++;
    return (key as (...a: unknown[]) => Promise<CryptoKey>)(alg, ...rest);
  }) as typeof subtle.deriveKey);
  return { n: () => n };
}

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
  vi.restoreAllMocks();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
});

/** rc32's read path: every entry through `unseal`, nothing else. */
async function rc32Opens(rec: Rec, pin = PIN): Promise<Record<string, string | null>> {
  const { unseal } = await import("../src/backup");
  const out: Record<string, string | null> = {};
  for (const [tok, e] of Object.entries(rec.wallets)) out[tok] = await unseal(e as never, pin);
  if (rec.mnemonic) out.__phrase = await unseal(rec.mnemonic as never, pin);
  return out;
}

/** A record as a development build migrated it: every entry in the "hkdf1" form. */
async function writeHkdfRecord(seeds = SEEDS, phrase: string | null = PHRASE): Promise<void> {
  const { deriveRecordKey, newRecordSaltB64, recordSalt, sealWithRecordKey } = await import("../src/backup");
  const salt = newRecordSaltB64();
  const rk = await deriveRecordKey(PIN, recordSalt(salt));
  const wallets: Rec["wallets"] = {};
  for (const [tok, seed] of Object.entries(seeds)) wallets[tok] = await sealWithRecordKey(seed, rk);
  const rec: Rec = { version: 2, kind: "pin", wallets, kdfSaltB64: salt };
  if (phrase) rec.mnemonic = await sealWithRecordKey(phrase, rk);
  localStorage.setItem("app_lock_v2", JSON.stringify(rec));
  localStorage.setItem("wallet_token", "tokA");
}

describe("app lock: a record every release reads", () => {
  it("a new lock writes the per-entry form with one shared salt: rc32 opens it, this release stretches once", async () => {
    for (const [tok, seed] of Object.entries(SEEDS)) localStorage.setItem(`device_seed_${tok}`, seed);
    localStorage.setItem("device_mnemonic", PHRASE);
    localStorage.setItem("wallet_token", "tokA");
    const m = await import("../src/applock");
    await m.enableLock(PIN, "pin");
    const rec = readRec();
    expect(rec.kdfSaltB64).toBeUndefined();
    expect(Object.values(rec.wallets).every((e) => e.kdf === undefined)).toBe(true);
    expect(rec.mnemonic?.kdf).toBeUndefined();
    expect(new Set([...Object.values(rec.wallets), rec.mnemonic!].map((e) => e.saltB64)).size).toBe(1);
    // Random IVs: no two entries share (key, IV).
    expect(new Set([...Object.values(rec.wallets), rec.mnemonic!].map((e) => e.ivB64)).size).toBe(4);
    expect(await rc32Opens(rec)).toEqual({ ...SEEDS, __phrase: PHRASE });
    m.lock();

    const c = countPbkdf2();
    expect(await m.unlock(PIN)).toBe(true);
    expect(c.n(), "one stretch for four entries").toBe(1);
    expect(m.allUnlockedSeeds()).toEqual(SEEDS);
    expect(m.unlockedMnemonic()).toBe(PHRASE);
  });

  it("an rc32 record opens and is NOT rewritten (an rc32 tab or a rollback keeps opening it)", async () => {
    await writeOldFormatRecord();
    const raw = localStorage.getItem("app_lock_v2");
    const writes: string[] = [];
    const real = localStorage.setItem.bind(localStorage);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((k: string, v: string) => {
      writes.push(k);
      real(k, v);
    });
    const m = await import("../src/applock");
    const c = countPbkdf2();
    expect(await m.unlock(PIN)).toBe(true);
    expect(c.n(), "rc32 records keep one stretch per entry (distinct salts)").toBe(4);
    expect(m.allUnlockedSeeds()).toEqual(SEEDS);
    expect(m.unlockedMnemonic()).toBe(PHRASE);
    expect(localStorage.getItem("app_lock_v2")).toBe(raw);
    expect(writes).not.toContain("app_lock_v2");
    m.lock();
    expect(await m.unlock(PIN)).toBe(true);
    expect(localStorage.getItem("app_lock_v2")).toBe(raw);
  });

  it("a wallet added on top of an rc32 record: no further PBKDF2, and rc32 opens the new entry", async () => {
    await writeOldFormatRecord({ tokA: SEEDS.tokA }, null);
    const m = await import("../src/applock");
    expect(await m.unlock(PIN)).toBe(true);
    const c = countPbkdf2();
    expect(await m.sealNewSeed("tokB", SEEDS.tokB)).toBe(true);
    expect(await m.sealNewMnemonic(PHRASE)).toBe(true);
    expect(c.n()).toBe(0);
    const rec = readRec();
    expect(rec.wallets.tokB.kdf).toBeUndefined();
    expect(rec.wallets.tokB.saltB64).toBe(rec.wallets.tokA.saltB64);
    expect(await rc32Opens(rec)).toEqual({ tokA: SEEDS.tokA, tokB: SEEDS.tokB, __phrase: PHRASE });
    m.lock();
    expect(await m.unlock(PIN)).toBe(true);
    expect(m.allUnlockedSeeds()).toEqual({ tokA: SEEDS.tokA, tokB: SEEDS.tokB });
    expect(m.unlockedMnemonic()).toBe(PHRASE);
  });

  it("a wrong PIN against an rc32 record changes nothing and is counted", async () => {
    await writeOldFormatRecord();
    const raw = localStorage.getItem("app_lock_v2");
    const m = await import("../src/applock");
    expect(await m.unlock("000000")).toBe(false);
    expect(localStorage.getItem("app_lock_v2")).toBe(raw);
    expect(m.isUnlocked()).toBe(false);
    expect(m.lockFailures()).toBe(1);
  });

  it("the wrong-PIN throttle holds", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    await writeOldFormatRecord({ tokA: SEEDS.tokA }, null);
    const m = await import("../src/applock");
    expect(await m.unlock(PIN)).toBe(true);
    m.lock();
    for (let i = 0; i < 4; i++) expect(await m.unlock("000000")).toBe(false);
    expect(m.lockWaitMs()).toBe(0);
    expect(await m.unlock("000000")).toBe(false);
    expect(m.lockWaitMs()).toBe(30_000);
    await expect(m.unlock(PIN)).rejects.toBeInstanceOf(m.LockThrottled);
    expect(m.isUnlocked()).toBe(false);
    vi.setSystemTime(Date.now() + 30_000);
    expect(await m.unlock(PIN)).toBe(true);
    expect(m.lockFailures()).toBe(0);
  });

  it("a corrupt entry stays as it was, and new entries never borrow its salt", async () => {
    await writeOldFormatRecord();
    const rec = readRec();
    const corrupt = { ...rec.wallets.tokB, ciphertextB64: rec.wallets.tokA.ciphertextB64 };
    rec.wallets.tokB = corrupt; // a torn write: B's salt/iv with A's ciphertext
    localStorage.setItem("app_lock_v2", JSON.stringify(rec));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const m = await import("../src/applock");
    expect(await m.unlock(PIN)).toBe(true);
    expect(warn).toHaveBeenCalled();
    expect(readRec().wallets.tokB).toEqual(corrupt);
    expect(m.allUnlockedSeeds()).toEqual({ tokA: SEEDS.tokA, tokC: SEEDS.tokC });
    expect(await m.sealNewSeed("tokD", "44".repeat(32))).toBe(true);
    expect(readRec().wallets.tokD.saltB64).not.toBe(corrupt.saltB64);
  });

  it("a record a development build migrated to hkdf1 still opens; what is added to it is rc32-readable", async () => {
    await writeHkdfRecord();
    const raw = localStorage.getItem("app_lock_v2");
    const m = await import("../src/applock");
    const c = countPbkdf2();
    expect(await m.unlock(PIN)).toBe(true);
    expect(c.n()).toBe(1);
    expect(m.allUnlockedSeeds()).toEqual(SEEDS);
    expect(m.unlockedMnemonic()).toBe(PHRASE);
    expect(localStorage.getItem("app_lock_v2"), "not rewritten on unlock").toBe(raw);
    expect(await m.sealNewSeed("tokD", "44".repeat(32))).toBe(true);
    const rec = readRec();
    expect(rec.wallets.tokD.kdf).toBeUndefined();
    expect((await rc32Opens(rec)).tokD).toBe("44".repeat(32));
    expect(rec.wallets.tokA.kdf, "existing entries untouched").toBe("hkdf1");
    m.lock();
    expect(await m.unlock(PIN)).toBe(true);
    expect(m.allUnlockedSeeds()).toEqual({ ...SEEDS, tokD: "44".repeat(32) });
  });

  it("a record marked version 3 (the next release's form) opens", async () => {
    await writeHkdfRecord({ tokA: SEEDS.tokA }, null);
    const rec = JSON.parse(localStorage.getItem("app_lock_v2")!);
    rec.version = 3;
    localStorage.setItem("app_lock_v2", JSON.stringify(rec));
    const m = await import("../src/applock");
    expect(await m.unlock(PIN)).toBe(true);
    expect(m.allUnlockedSeeds()).toEqual({ tokA: SEEDS.tokA });
  });

  it("a legacy per-wallet lock migrates to the per-entry form rc32 reads", async () => {
    const { seal } = await import("../src/backup");
    localStorage.setItem("app_lock_v1_tokA", JSON.stringify({ ...(await seal(SEEDS.tokA, PIN)), kind: "passphrase" }));
    localStorage.setItem("app_lock_v1_tokB", JSON.stringify({ ...(await seal(SEEDS.tokB, PIN)), kind: "passphrase" }));
    const m = await import("../src/applock");
    expect(await m.unlock(PIN)).toBe(true);
    const rec = readRec();
    expect(rec.kind).toBe("passphrase");
    expect(rec.kdfSaltB64).toBeUndefined();
    expect(await rc32Opens(rec)).toEqual({ tokA: SEEDS.tokA, tokB: SEEDS.tokB });
    m.lock();
    expect(await m.unlock(PIN)).toBe(true);
    expect(m.allUnlockedSeeds()).toEqual({ tokA: SEEDS.tokA, tokB: SEEDS.tokB });
  });

  it("with the PIN policy on, the view key opens with the same stretch (one PBKDF2 per unlock) and the lock record stays rc32-readable", async () => {
    for (const [tok, seed] of Object.entries(SEEDS)) localStorage.setItem(`device_seed_${tok}`, seed);
    localStorage.setItem("wallet_token", "tokA");
    const m = await import("../src/applock");
    await m.enableLock(PIN, "pin");
    const lockRaw = localStorage.getItem("app_lock_v2");
    expect(await m.enableViewPolicy(PIN, { graceMin: 0 })).toBeTruthy();
    expect(localStorage.getItem("app_lock_v2"), "the policy never rewrites the lock record").toBe(lockRaw);
    const view = JSON.parse(localStorage.getItem("app_lock_view_v1")!);
    expect(view.vk.kdf).toBeUndefined();
    m.lock();
    const c = countPbkdf2();
    expect(await m.unlock(PIN)).toBe(true);
    expect(c.n()).toBe(1);
    expect(m.viewPolicyOn()).toBe(true);
    expect(m.isUnlocked()).toBe(true);
    expect(await rc32Opens(readRec())).toEqual(SEEDS);
  });

  it("an entry sealed under one record key does not open under another passphrase's key", async () => {
    const { deriveRecordKey, sealWithRecordKey, unsealWithRecordKey } = await import("../src/backup");
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const right = await deriveRecordKey(PIN, salt);
    const wrong = await deriveRecordKey("000000", salt);
    const sealed = await sealWithRecordKey("secret", right);
    expect(await unsealWithRecordKey(sealed, right)).toBe("secret");
    expect(await unsealWithRecordKey(sealed, wrong)).toBeNull();
    // The record key is not extractable: nothing in memory hands out the stretched bits.
    await expect(crypto.subtle.exportKey("raw", right)).rejects.toBeTruthy();
  });
});
