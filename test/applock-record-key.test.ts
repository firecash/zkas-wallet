import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// One PBKDF2 per unlock, not one per wallet.
//
// The lock record seals every wallet's seed and the recovery phrase under one passphrase. Each
// entry used to run its own PBKDF2-SHA256 (600k), serially, on every unlock: 2.7 s in Chromium,
// 10-13 s in WebKit with a few wallets (5 Dec). Now the passphrase is stretched once into a
// record key (same PBKDF2, same 600k) and each entry's AES key is HKDF-derived from it with the
// entry's own salt. Records written before that are opened in their old form and re-sealed on
// the next successful unlock. These tests use the real WebCrypto.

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

describe("app lock: one record key", () => {
  it("a new lock seals every entry under one record key, and unlocking runs PBKDF2 once", async () => {
    for (const [tok, seed] of Object.entries(SEEDS)) localStorage.setItem(`device_seed_${tok}`, seed);
    localStorage.setItem("device_mnemonic", PHRASE);
    localStorage.setItem("wallet_token", "tokA");
    const m = await import("../src/applock");
    await m.enableLock(PIN, "pin");
    const rec = readRec();
    expect(rec.kdfSaltB64).toBeTruthy();
    expect(Object.values(rec.wallets).every((e) => e.kdf === "hkdf1")).toBe(true);
    expect(rec.mnemonic?.kdf).toBe("hkdf1");
    // Distinct entry salts: every entry still has its own key.
    expect(new Set(Object.values(rec.wallets).map((e) => e.saltB64)).size).toBe(3);
    m.lock();

    const c = countPbkdf2();
    expect(await m.unlock(PIN)).toBe(true);
    expect(c.n(), "one stretch for four entries").toBe(1);
    expect(m.allUnlockedSeeds()).toEqual(SEEDS);
    expect(m.unlockedMnemonic()).toBe(PHRASE);
  });

  it("an old record opens, is re-sealed in the new form, and keeps opening", async () => {
    await writeOldFormatRecord();
    const before = readRec();
    expect(before.kdfSaltB64).toBeUndefined();
    const m = await import("../src/applock");

    expect(await m.unlock(PIN)).toBe(true);
    expect(m.allUnlockedSeeds()).toEqual(SEEDS);
    expect(m.unlockedMnemonic()).toBe(PHRASE);

    const after = readRec();
    expect(after.kdfSaltB64).toBeTruthy();
    expect(Object.keys(after.wallets).sort()).toEqual(["tokA", "tokB", "tokC"]);
    expect(Object.values(after.wallets).every((e) => e.kdf === "hkdf1")).toBe(true);
    expect(after.mnemonic?.kdf).toBe("hkdf1");
    // Really re-sealed, not relabelled.
    expect(after.wallets.tokA.ciphertextB64).not.toBe(before.wallets.tokA.ciphertextB64);
    expect(after.kind).toBe("pin");

    // A fresh start (no session state) opens the migrated record with one PBKDF2.
    m.lock();
    vi.resetModules();
    const m2 = await import("../src/applock");
    const c = countPbkdf2();
    expect(await m2.unlock(PIN)).toBe(true);
    expect(c.n()).toBe(1);
    expect(m2.allUnlockedSeeds()).toEqual(SEEDS);
    expect(m2.unlockedMnemonic()).toBe(PHRASE);
  });

  it("a wrong PIN against an old record changes nothing and is counted", async () => {
    await writeOldFormatRecord();
    const raw = localStorage.getItem("app_lock_v2");
    const m = await import("../src/applock");
    expect(await m.unlock("000000")).toBe(false);
    expect(localStorage.getItem("app_lock_v2"), "no migration without the right secret").toBe(raw);
    expect(m.isUnlocked()).toBe(false);
    expect(m.lockFailures()).toBe(1);
  });

  it("the wrong-PIN throttle still holds after migration", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    await writeOldFormatRecord({ tokA: SEEDS.tokA }, null);
    const m = await import("../src/applock");
    expect(await m.unlock(PIN)).toBe(true); // migrates
    expect(readRec().wallets.tokA.kdf).toBe("hkdf1");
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

  it("a corrupt entry stays exactly as it was; the others migrate", async () => {
    await writeOldFormatRecord();
    const rec = readRec();
    const corrupt = { ...rec.wallets.tokB, ciphertextB64: rec.wallets.tokA.ciphertextB64 };
    rec.wallets.tokB = corrupt; // a torn write: B's salt/iv with A's ciphertext
    localStorage.setItem("app_lock_v2", JSON.stringify(rec));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const m = await import("../src/applock");
    expect(await m.unlock(PIN)).toBe(true);
    expect(warn).toHaveBeenCalled();
    const after = readRec();
    expect(after.wallets.tokB, "never re-sealed: there is nothing true to seal").toEqual(corrupt);
    expect(after.wallets.tokA.kdf).toBe("hkdf1");
    expect(after.wallets.tokC.kdf).toBe("hkdf1");
    expect(m.allUnlockedSeeds()).toEqual({ tokA: SEEDS.tokA, tokC: SEEDS.tokC });
  });

  it("a record that cannot be written stays in the old form and still unlocks", async () => {
    await writeOldFormatRecord();
    const raw = localStorage.getItem("app_lock_v2");
    const real = localStorage.setItem.bind(localStorage);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((k: string, v: string) => {
      if (k === "app_lock_v2") throw new DOMException("QuotaExceededError");
      real(k, v);
    });
    const m = await import("../src/applock");
    expect(await m.unlock(PIN)).toBe(true);
    expect(localStorage.getItem("app_lock_v2")).toBe(raw);
    expect(m.allUnlockedSeeds()).toEqual(SEEDS);
    vi.restoreAllMocks();
    // ...and migrates on the next unlock once it can.
    m.lock();
    expect(await m.unlock(PIN)).toBe(true);
    expect(readRec().kdfSaltB64).toBeTruthy();
  });

  it("a mixed record (an entry added after an old lock) opens and ends up all new", async () => {
    await writeOldFormatRecord({ tokA: SEEDS.tokA, tokB: SEEDS.tokB }, PHRASE);
    const m = await import("../src/applock");
    expect(await m.unlock(PIN)).toBe(true);
    // Simulate the previous release adding nothing and this one adding a wallet mid-session...
    expect(await m.sealNewSeed("tokC", SEEDS.tokC)).toBe(true);
    // ...then an old-form entry appearing (e.g. written by another tab still on the old build).
    const { seal } = await import("../src/backup");
    const rec = readRec();
    rec.wallets.tokD = await seal("44".repeat(32), PIN);
    localStorage.setItem("app_lock_v2", JSON.stringify(rec));
    m.lock();
    expect(await m.unlock(PIN)).toBe(true);
    expect(m.allUnlockedSeeds()).toEqual({ ...SEEDS, tokD: "44".repeat(32) });
    expect(Object.values(readRec().wallets).every((e) => e.kdf === "hkdf1")).toBe(true);
  });

  it("sealing a new wallet in an unlocked session costs no further PBKDF2", async () => {
    await writeOldFormatRecord({ tokA: SEEDS.tokA }, null);
    const m = await import("../src/applock");
    expect(await m.unlock(PIN)).toBe(true);
    const c = countPbkdf2();
    expect(await m.sealNewSeed("tokB", SEEDS.tokB)).toBe(true);
    expect(await m.sealNewMnemonic(PHRASE)).toBe(true);
    expect(c.n()).toBe(0);
    m.lock();
    expect(await m.unlock(PIN)).toBe(true);
    expect(m.allUnlockedSeeds()).toEqual({ tokA: SEEDS.tokA, tokB: SEEDS.tokB });
    expect(m.unlockedMnemonic()).toBe(PHRASE);
  });

  it("a legacy per-wallet lock migrates straight to the record-key form", async () => {
    const { seal } = await import("../src/backup");
    localStorage.setItem("app_lock_v1_tokA", JSON.stringify({ ...(await seal(SEEDS.tokA, PIN)), kind: "passphrase" }));
    localStorage.setItem("app_lock_v1_tokB", JSON.stringify({ ...(await seal(SEEDS.tokB, PIN)), kind: "passphrase" }));
    const m = await import("../src/applock");
    expect(await m.unlock(PIN)).toBe(true);
    const rec = readRec();
    expect(rec.kind).toBe("passphrase");
    expect(rec.kdfSaltB64).toBeTruthy();
    expect(Object.values(rec.wallets).every((e) => e.kdf === "hkdf1")).toBe(true);
    m.lock();
    expect(await m.unlock(PIN)).toBe(true);
    expect(m.allUnlockedSeeds()).toEqual({ tokA: SEEDS.tokA, tokB: SEEDS.tokB });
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
