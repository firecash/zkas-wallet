// December 2026, the owner's report: "added second wallet and for the first i see address but
// ... this wallet doesn't hold key".
//
// Reproduced on the Android 15 emulator with the rc33 release APK and the rc34 test builds:
// "Add account" stored the NEW account's key while the OLD wallet was still active, and
// `persistDeviceSeed(secret, forToken)` wrote the plain copy to the ACTIVE wallet's slot whatever
// `forToken` said, then proved it by reading the ACTIVE wallet's key. So:
//   - no app lock: the first wallet's key was OVERWRITTEN by the new account's, and the new
//     account got no slot at all. A first wallet that is account 0 of the device phrase showed
//     "This device cannot spend from this address" on Receive; a SEPARATE wallet (its own phrase)
//     lost its phrase outright ("This device doesn't hold this wallet's key");
//   - app lock on: the seal went to the right token, but the proof read the active wallet's key,
//     so "Add account" always failed with "could not store the account key".
// The same function stored every account a backup-file restore brings back (recreatePhraseAccounts).
//
// These tests drive the real applock (real PBKDF2 / AES-GCM) and the real storage; only the
// signer is replaced by a deterministic stand-in (addresses are "zkas:addr-" + the key's first
// eight characters, so a key derives exactly one address).
import { beforeEach, describe, expect, it, vi } from "vitest";

const PHRASE = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const SEPARATE = "zoo zone zero youth young yellow year yard wrong write wrist wrap";
const acct = (n: number) => String(n).padStart(2, "0").repeat(32); // account n's key, 64 hex
const addrOfKey = (k: string) => `zkas:addr-${k.trim().slice(0, 8).replace(/\s/g, "_")}`;
const addrOfAccount = (phrase: string, n: number) => addrOfKey(phrase === PHRASE ? acct(n) : `${phrase.slice(0, 4)}${n}`);

vi.mock("../src/signer", () => ({
  addressFromSeed: async (seed: string) => addrOfKey(seed),
  accountAddress: async (phrase: string, _net: string, n: number) => addrOfAccount(phrase, n),
  accountSeedHex: async (phrase: string, n: number) => (phrase === PHRASE ? acct(n) : `${phrase.slice(0, 4)}${n}`.padEnd(64, "0")),
  isValidMnemonic: async (s: string) => s.split(" ").length === 12,
  fvkHex: async (s: string) => "f".repeat(192) + s.slice(0, 4),
}));

const T1 = "11111111111111111111111111111111";
const T2 = "22222222222222222222222222222222";
const T3 = "33333333333333333333333333333333";

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});

async function mods() {
  const app = await import("../src/App");
  const lock = await import("../src/applock");
  const ds = await import("../src/lib/deviceseed");
  return { app, lock, ds };
}

describe("storing a key for a wallet that is not the active one (Add account)", () => {
  it("no app lock: the key lands under the NEW wallet and the active wallet keeps its own", async () => {
    const { app } = await mods();
    localStorage.setItem("wallet_token", T1);
    localStorage.setItem("device_mnemonic", PHRASE);
    localStorage.setItem(`device_seed_${T1}`, acct(0));
    expect(await app.persistDeviceSeed(acct(1), T2)).toBe(true);
    expect(localStorage.getItem(`device_seed_${T1}`)).toBe(acct(0));
    expect(localStorage.getItem(`device_seed_${T2}`)).toBe(acct(1));
  });

  it("no app lock: a SEPARATE wallet's own phrase is never replaced", async () => {
    const { app } = await mods();
    localStorage.setItem("wallet_token", T2);
    localStorage.setItem("device_mnemonic", PHRASE);
    localStorage.setItem(`device_seed_${T1}`, acct(0));
    localStorage.setItem(`device_seed_${T2}`, SEPARATE);
    expect(await app.persistDeviceSeed(acct(1), T3)).toBe(true);
    expect(localStorage.getItem(`device_seed_${T2}`)).toBe(SEPARATE);
    expect(localStorage.getItem(`device_seed_${T3}`)).toBe(acct(1));
  });

  it("app lock on: Add account's key is stored (it was refused every time) and sealed under its own token", async () => {
    const { app, lock } = await mods();
    localStorage.setItem("wallet_token", T1);
    localStorage.setItem("device_mnemonic", PHRASE);
    localStorage.setItem(`device_seed_${T1}`, acct(0));
    await lock.enableLock("135790", "pin");
    expect(await app.persistDeviceSeed(acct(1), T2)).toBe(true);
    expect(lock.unlockedSeedOf(T1)).toBe(acct(0));
    expect(lock.unlockedSeedOf(T2)).toBe(acct(1));
    expect(localStorage.getItem(`device_seed_${T1}`)).toBeNull(); // nothing in the clear
    // And after a lock and a fresh unlock both sealed entries open to their own keys.
    lock.lock();
    expect(await lock.unlock("135790")).toBe(true);
    expect(lock.unlockedSeedOf(T1)).toBe(acct(0));
    expect(lock.unlockedSeedOf(T2)).toBe(acct(1));
  });
});

describe("a key slot is never overwritten", () => {
  it("plain: a different key already in the slot is parked as a stray, not lost", async () => {
    const { ds } = await mods();
    localStorage.setItem("wallet_token", T1);
    localStorage.setItem(`device_seed_${T1}`, SEPARATE);
    expect(await ds.persistSeedFor(acct(5), T1)).toBe(true);
    const strays = Object.keys(localStorage).filter((k) => k.startsWith(`device_seed_stray_${T1}_`));
    expect(strays.map((k) => localStorage.getItem(k))).toEqual([SEPARATE]);
  });

  it("sealed: a different sealed key under the token is parked in the record, not replaced", async () => {
    const { lock } = await mods();
    localStorage.setItem("wallet_token", T1);
    localStorage.setItem(`device_seed_${T1}`, SEPARATE);
    await lock.enableLock("135790", "pin");
    expect(await lock.sealNewSeed(T1, acct(5))).toBe(true);
    lock.lock();
    expect(await lock.unlock("135790")).toBe(true);
    const all = lock.allUnlockedSeeds()!;
    expect(all[T1]).toBe(acct(5));
    expect(Object.entries(all).filter(([t]) => t.startsWith(`stray_${T1}_`)).map(([, v]) => v)).toEqual([SEPARATE]);
  });

  it("a failed restore's rollback takes its own key and leaves the parked previous key", async () => {
    const { app, lock } = await mods();
    localStorage.setItem("wallet_token", T1);
    localStorage.setItem(`device_seed_${T1}`, SEPARATE);
    await lock.enableLock("135790", "pin");
    expect(await app.persistDeviceSeed(acct(7))).toBe(true);
    app.rollbackStoredKey(T1);
    const all = lock.allUnlockedSeeds()!;
    expect(all[T1]).toBeUndefined();
    expect(Object.values(all)).toContain(SEPARATE);
    const rec = JSON.parse(localStorage.getItem("app_lock_v2")!);
    expect(Object.keys(rec.wallets).some((t) => t.startsWith(`stray_${T1}_`))).toBe(true);
  });
});

describe("a device the bug already hit heals with no action (healKeySlots)", () => {
  // The exact storage the emulator left after Add account on rc33 / rc34 b2 with no app lock.
  function hitDevice() {
    localStorage.setItem("wallet_token", T1);
    localStorage.setItem("device_mnemonic", PHRASE);
    localStorage.setItem(`device_seed_${T1}`, acct(1)); // overwritten with account 1's key
    localStorage.setItem(`wallet_account_${T1}`, "0");
    localStorage.setItem(`wallet_account_${T2}`, "1");
    localStorage.setItem("account_high_water", "1");
    localStorage.setItem(
      "wallets_v1",
      JSON.stringify([
        { token: T1, label: "Wallet 1", address: addrOfKey(acct(0)) },
        { token: T2, label: "Wallet 2", address: addrOfKey(acct(1)) },
      ]),
    );
  }

  it("Receive no longer says the first wallet cannot be spent from (the phrase derives it)", async () => {
    hitDevice();
    const { ds } = await mods();
    expect(await ds.deviceCanSign(addrOfKey(acct(0)))).toBe(true);
  });

  it("every wallet's key goes back under its own token; the misfiled key is kept, not deleted", async () => {
    hitDevice();
    const { ds } = await mods();
    const r = await ds.healKeySlots();
    expect(r.refiled.sort()).toEqual([T1, T2].sort());
    expect(r.reRegister).toEqual([]);
    expect(await ds.secretOwnsAddress(localStorage.getItem(`device_seed_${T1}`)!, addrOfKey(acct(0)))).toBe(true);
    expect(localStorage.getItem(`device_seed_${T2}`)).toBe(acct(1));
    expect(Object.keys(localStorage).some((k) => k.startsWith(`device_seed_stray_${T1}_`))).toBe(true);
    // Idempotent: a second start changes nothing.
    expect((await ds.healKeySlots()).refiled).toEqual([]);
  });

  it("with an app lock (after a typed unlock) the sealed slots are healed the same way", async () => {
    hitDevice();
    const { ds, lock } = await mods();
    await lock.enableLock("135790", "pin");
    const r = await ds.healKeySlots();
    expect(r.refiled.sort()).toEqual([T1, T2].sort());
    lock.lock();
    expect(await lock.unlock("135790")).toBe(true);
    expect(await ds.secretOwnsAddress(lock.unlockedSeedOf(T1)!, addrOfKey(acct(0)))).toBe(true);
    expect(lock.unlockedSeedOf(T2)).toBe(acct(1));
  });

  it("a first wallet the service re-registered with account 1's key is registered again with its own", async () => {
    hitDevice();
    // The status poll's repair had sent the overwritten slot's viewing key for T1, so the
    // registry (written from the service's answer) now names account 1's address for both.
    localStorage.setItem(
      "wallets_v1",
      JSON.stringify([
        { token: T1, label: "Wallet 1", address: addrOfKey(acct(1)) },
        { token: T2, label: "Wallet 2", address: addrOfKey(acct(1)) },
      ]),
    );
    const { ds } = await mods();
    // The registration itself is the app's (App.tsx reRegisterHere); here it succeeds.
    const r = await ds.healKeySlots(async () => true);
    expect(r.reRegister.map((x) => [x.token, x.address])).toEqual([[T1, addrOfKey(acct(0))]]);
    expect(await ds.secretOwnsAddress(r.reRegister[0].secret, addrOfKey(acct(0)))).toBe(true);
    const reg = JSON.parse(localStorage.getItem("wallets_v1")!);
    expect(reg.find((w: { token: string }) => w.token === T1).address).toBe(addrOfKey(acct(0)));
  });

  it("does nothing while the seeds are sealed (locked, or a view-only session)", async () => {
    hitDevice();
    const { ds, lock } = await mods();
    await lock.enableLock("135790", "pin");
    lock.lock();
    expect((await ds.healKeySlots()).refiled).toEqual([]);
  });
});
