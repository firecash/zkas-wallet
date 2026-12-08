// "Remove wallet" deleted every key parked under the removed wallet's token, and its slot. Since
// keys are parked instead of overwritten, a key there can be another wallet's (the one "Add
// account" wrote into the wrong slot) or a lost key nothing here can name. keepUnprovenStrays
// (lib/strayrescue.ts) runs first and keeps every key that is not provably the removed wallet's own.
import { beforeEach, describe, expect, it, vi } from "vitest";

const PHRASE = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const acct = (n: number) => String(n).padStart(2, "0").repeat(32);
const LOST = "ab".repeat(32); // a legacy hex key no wallet here derives any more
const addrOfKey = (k: string) => `zkas:addr-${k.trim().slice(0, 8).replace(/\s/g, "_")}`;

vi.mock("../src/signer", () => ({
  addressFromSeed: async (seed: string) => addrOfKey(seed),
  accountAddress: async (phrase: string, _net: string, n: number) => addrOfKey(phrase === PHRASE ? acct(n) : `${phrase.slice(0, 4)}${n}`),
  accountSeedHex: async (phrase: string, n: number) => (phrase === PHRASE ? acct(n) : `${phrase.slice(0, 4)}${n}`.padEnd(64, "0")),
  isValidMnemonic: async (s: string) => s.split(" ").length === 12,
  fvkHex: async (s: string) => "f".repeat(192) + s.slice(0, 4),
}));

const T1 = "11111111111111111111111111111111";
const T2 = "22222222222222222222222222222222";

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem("wallet_token", T1);
  localStorage.setItem("device_mnemonic", PHRASE);
  localStorage.setItem(
    "wallets_v1",
    JSON.stringify([
      { token: T1, label: "Wallet 1", address: addrOfKey(LOST) },
      { token: T2, label: "Wallet 2", address: addrOfKey(acct(1)) },
    ]),
  );
});

const kept = () => Object.keys(localStorage).filter((k) => k.startsWith("device_seed_stray_kept_")).map((k) => localStorage.getItem(k));

describe("Remove wallet never destroys a key that is not provably the removed wallet's", () => {
  it("plain: the slot's foreign key and an unknown parked key are kept; the wallet's own key goes", async () => {
    const { keepUnprovenStrays } = await import("../src/lib/strayrescue");
    localStorage.setItem(`device_seed_${T1}`, acct(1)); // wallet 2's key in wallet 1's slot
    localStorage.setItem(`device_seed_stray_${T1}_1`, "cd".repeat(32)); // a key nothing names
    localStorage.setItem(`device_seed_stray_${T1}_2`, LOST); // wallet 1's own key
    expect(await keepUnprovenStrays(T1, addrOfKey(LOST))).toBe(2);
    expect(kept().sort()).toEqual([acct(1), "cd".repeat(32)].sort());
    expect(localStorage.getItem(`device_seed_stray_${T1}_2`)).toBe(LOST); // left for the removal
    expect(localStorage.getItem(`device_seed_${T1}`)).toBeNull();
  });

  it("plain: a key another wallet already holds is not duplicated", async () => {
    const { keepUnprovenStrays } = await import("../src/lib/strayrescue");
    localStorage.setItem(`device_seed_${T2}`, acct(1));
    localStorage.setItem(`device_seed_${T1}`, acct(1));
    expect(await keepUnprovenStrays(T1, addrOfKey(LOST))).toBe(0);
    expect(kept()).toEqual([]);
  });

  it("sealed: the same, and an entry this session cannot open is kept unopened", async () => {
    localStorage.setItem(`device_seed_${T1}`, acct(1));
    localStorage.setItem(`device_seed_${T2}`, acct(2)); // another wallet, so the lock has two entries
    const lock = await import("../src/applock");
    await lock.enableLock("135790", "pin");
    // Park wallet 1's own key and an unknown one under it, sealed.
    expect(await lock.sealNewSeed(T1, LOST)).toBe(true); // parks acct(1) as stray_T1_*
    expect(await lock.sealNewSeed(T1, "cd".repeat(32))).toBe(true); // parks LOST
    const { keepUnprovenStrays } = await import("../src/lib/strayrescue");
    expect(await keepUnprovenStrays(T1, addrOfKey(LOST))).toBe(2);
    const values = Object.entries(lock.allUnlockedSeeds() ?? {}).filter(([k]) => k.startsWith("stray_kept_")).map(([, v]) => v);
    expect(values.sort()).toEqual([acct(1), "cd".repeat(32)].sort());
    // Locked: nothing can be checked, so everything parked is kept.
    expect(await lock.sealNewSeed(T2, LOST)).toBe(true); // parks acct(2) under T2
    lock.lock();
    expect(await keepUnprovenStrays(T2, addrOfKey(LOST))).toBe(2); // the slot and its stray
    expect(lock.hasSealedSeed(T2)).toBe(false);
  });

  it("Remove wallet itself keeps them (forgetWalletLock and the sweep run after)", async () => {
    localStorage.setItem(`device_seed_${T1}`, acct(1));
    localStorage.setItem(`device_seed_stray_${T1}_1`, "cd".repeat(32));
    const { keepUnprovenStrays } = await import("../src/lib/strayrescue");
    const { wipeWalletState } = await import("../src/walletstate");
    await keepUnprovenStrays(T1, addrOfKey(LOST));
    wipeWalletState(T1);
    expect(kept().sort()).toEqual([acct(1), "cd".repeat(32)].sort());
  });
});
