// The device's master phrase is the key of every account derived from it, and it must never be
// replaced. Two paths did:
//
//   1. In a view-only session ("Require PIN for payments and keys", opened with the fingerprint)
//      the phrase is sealed and unreadable, `masterMnemonic()` is "", and `hasMaster()` read
//      false. Creating a wallet there took the "first phrase on this device" branch and wrote a
//      SECOND master, as a flagged plaintext copy (the seal cannot run without the PIN).
//   2. The next typed unlock ran `resealFallbacks`, which sealed that plaintext phrase straight
//      over the sealed original. Every account of the original lost the phrase that restores it.
import { beforeEach, describe, expect, it, vi } from "vitest";

const PHRASE = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const SECOND = "zoo zone zero youth young yellow year yard wrong write wrist wrap";
const acct = (n: number) => String(n).padStart(2, "0").repeat(32);
const addrOfKey = (k: string) => `zkas:addr-${k.trim().slice(0, 8).replace(/\s/g, "_")}`;

vi.mock("../src/signer", () => ({
  addressFromSeed: async (seed: string) => addrOfKey(seed),
  accountAddress: async (phrase: string, _net: string, n: number) => addrOfKey(phrase === PHRASE ? acct(n) : `${phrase.slice(0, 4)}${n}`),
  accountSeedHex: async (phrase: string, n: number) => (phrase === PHRASE ? acct(n) : `${phrase.slice(0, 4)}${n}`.padEnd(64, "0")),
  isValidMnemonic: async (s: string) => s.split(" ").length === 12,
  fvkHex: async (s: string) => "f".repeat(192) + s.slice(0, 4),
}));

const T1 = "11111111111111111111111111111111";

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});

async function lockedDeviceWithPolicy() {
  localStorage.setItem("wallet_token", T1);
  localStorage.setItem("device_mnemonic", PHRASE);
  localStorage.setItem(`device_seed_${T1}`, acct(0));
  localStorage.setItem(`wallet_account_${T1}`, "0");
  localStorage.setItem("wallets_v1", JSON.stringify([{ token: T1, label: "Wallet 1", address: addrOfKey(acct(0)) }]));
  const lock = await import("../src/applock");
  const accounts = await import("../src/accounts");
  lock.setViewDeriver(async (seed: string) => ({ fvk: "f".repeat(192), address: addrOfKey(seed) }));
  await lock.enableLock("135790", "pin");
  const vk = await lock.enableViewPolicy("135790", { graceMin: 0 });
  expect(vk).not.toBeNull();
  lock.lock();
  return { lock, accounts, vk: vk! };
}

describe("the master phrase is never replaced", () => {
  it("a view-only session still knows the device has a master, and refuses a second one", async () => {
    const { lock, accounts, vk } = await lockedDeviceWithPolicy();
    expect(await lock.unlockView(vk)).toBe(true);
    expect(lock.viewOnlySession()).toBe(true);
    expect(accounts.masterMnemonic()).toBe(""); // sealed: unreadable without the PIN
    expect(accounts.hasMaster()).toBe(true);
    expect(await accounts.setMasterMnemonic(SECOND)).toBe(false);
    expect(localStorage.getItem("device_mnemonic")).toBeNull();
    expect(localStorage.getItem("mnemonic_unsealed")).toBeNull();
    // The PIN opens the original, unchanged.
    expect(await lock.unlock("135790")).toBe(true);
    expect(accounts.masterMnemonic()).toBe(PHRASE);
  });

  it("an unlocked device keeps its master when asked to store another", async () => {
    localStorage.setItem("device_mnemonic", PHRASE);
    const accounts = await import("../src/accounts");
    expect(await accounts.setMasterMnemonic(SECOND)).toBe(false);
    expect(await accounts.setMasterMnemonic(PHRASE)).toBe(true);
    expect(accounts.masterMnemonic()).toBe(PHRASE);
  });

  it("a plaintext fallback phrase is parked, not sealed over the sealed master, at the next unlock", async () => {
    const { lock, accounts } = await lockedDeviceWithPolicy();
    // The state the old view-only create left behind.
    localStorage.setItem("device_mnemonic", SECOND);
    localStorage.setItem("mnemonic_unsealed", "1");
    expect(await lock.unlock("135790")).toBe(true);
    expect(accounts.masterMnemonic()).toBe(PHRASE);
    const parked = Object.entries(lock.allUnlockedSeeds() ?? {}).filter(([k]) => k.startsWith("stray_mnemonic_"));
    expect(parked.map(([, v]) => v)).toEqual([SECOND]);
    // Sealed now: no plaintext phrase left behind.
    expect(localStorage.getItem("device_mnemonic")).toBeNull();
    expect(localStorage.getItem("mnemonic_unsealed")).toBeNull();
    // And it survives a lock: the next unlock opens both again.
    lock.lock();
    expect(await lock.unlock("135790")).toBe(true);
    expect(accounts.masterMnemonic()).toBe(PHRASE);
    expect(Object.values(lock.allUnlockedSeeds() ?? {})).toContain(SECOND);
  });

  it("a fallback that IS the sealed master is simply resealed", async () => {
    const { lock, accounts } = await lockedDeviceWithPolicy();
    localStorage.setItem("device_mnemonic", PHRASE);
    localStorage.setItem("mnemonic_unsealed", "1");
    expect(await lock.unlock("135790")).toBe(true);
    expect(accounts.masterMnemonic()).toBe(PHRASE);
    expect(Object.keys(lock.allUnlockedSeeds() ?? {}).some((k) => k.startsWith("stray_mnemonic_"))).toBe(false);
    expect(localStorage.getItem("device_mnemonic")).toBeNull();
  });
});
