// Review of the Add-account key-slot fix (80298db): the paths that could still lose, misfile or
// leak a key after it.
//
//   1. Parked keys were named `stray_<token>_<ms>`. Two parks from one slot in the same
//      millisecond got the same name and the second overwrote the first: the "never overwrite"
//      rule broken by its own parking.
//   2. `sealNewSeed` read the lock record, awaited the seal, then wrote the record it had read.
//      Two seals in flight (the start-up heal and Add account, two accounts of a backup restore)
//      each wrote their own copy and the later one dropped the other's entry.
//   3. A lock during the heal (auto-lock, or "Require PIN for payments and keys" dropping the
//      seeds) made the seal fail and the heal wrote the key IN THE CLEAR on a locked device.
//   4. The heal re-registered a wallet with the wallet service and rewrote its registry address
//      with no check of WHICH service holds it: `api.watch` goes to the one configured now, so a
//      wallet from an own server got its viewing key sent to the hosted service.
//
// Same stand-in signer as add-account-key-slot.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PHRASE = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const SEPARATE = "zoo zone zero youth young yellow year yard wrong write wrist wrap";
const acct = (n: number) => String(n).padStart(2, "0").repeat(32);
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
afterEach(() => {
  vi.restoreAllMocks();
});

async function mods() {
  const app = await import("../src/App");
  const lock = await import("../src/applock");
  const ds = await import("../src/lib/deviceseed");
  const api = await import("../src/api");
  return { app, lock, ds, api };
}

const plainStrays = (t: string) =>
  Object.keys(localStorage)
    .filter((k) => k.startsWith(`device_seed_stray_${t}_`))
    .map((k) => localStorage.getItem(k));

function hitDevice(addrT1 = addrOfKey(acct(0)), base?: string) {
  localStorage.setItem("wallet_token", T1);
  localStorage.setItem("device_mnemonic", PHRASE);
  localStorage.setItem(`device_seed_${T1}`, acct(1));
  localStorage.setItem(`wallet_account_${T1}`, "0");
  localStorage.setItem(`wallet_account_${T2}`, "1");
  localStorage.setItem("account_high_water", "1");
  localStorage.setItem(
    "wallets_v1",
    JSON.stringify([
      { token: T1, label: "Wallet 1", address: addrT1, base },
      { token: T2, label: "Wallet 2", address: addrOfKey(acct(1)), base },
    ]),
  );
}

describe("a parked key is never overwritten by the next park", () => {
  it("plain: three keys stored into one slot in the same millisecond keep both earlier ones", async () => {
    const { ds } = await mods();
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    localStorage.setItem(`device_seed_${T1}`, SEPARATE);
    expect(await ds.persistSeedFor(acct(5), T1)).toBe(true);
    expect(await ds.persistSeedFor(acct(6), T1)).toBe(true);
    expect(localStorage.getItem(`device_seed_${T1}`)).toBe(acct(6));
    expect(plainStrays(T1).sort()).toEqual([SEPARATE, acct(5)].sort());
  });

  it("sealed: the same, inside the lock record", async () => {
    const { lock } = await mods();
    localStorage.setItem("wallet_token", T1);
    localStorage.setItem(`device_seed_${T1}`, SEPARATE);
    await lock.enableLock("135790", "pin");
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    expect(await lock.sealNewSeed(T1, acct(5))).toBe(true);
    expect(await lock.sealNewSeed(T1, acct(6))).toBe(true);
    vi.restoreAllMocks();
    lock.lock();
    expect(await lock.unlock("135790")).toBe(true);
    const all = lock.allUnlockedSeeds()!;
    expect(all[T1]).toBe(acct(6));
    const parked = Object.entries(all)
      .filter(([t]) => t.startsWith(`stray_${T1}_`))
      .map(([, v]) => v);
    expect(parked.sort()).toEqual([SEPARATE, acct(5)].sort());
  });
});

describe("two seals in flight", () => {
  it("both entries survive (the later record write dropped the earlier one's entry)", async () => {
    const { lock } = await mods();
    localStorage.setItem("wallet_token", T1);
    localStorage.setItem(`device_seed_${T1}`, acct(0));
    await lock.enableLock("135790", "pin");
    const [a, b] = await Promise.all([lock.sealNewSeed(T2, acct(1)), lock.sealNewSeed(T3, acct(2))]);
    expect(a && b).toBe(true);
    lock.lock();
    expect(await lock.unlock("135790")).toBe(true);
    expect(lock.unlockedSeedOf(T1)).toBe(acct(0));
    expect(lock.unlockedSeedOf(T2)).toBe(acct(1));
    expect(lock.unlockedSeedOf(T3)).toBe(acct(2));
  });
});

describe("a lock during the heal", () => {
  it("never leaves a key in the clear, and the heal reports itself unfinished", async () => {
    hitDevice();
    const { ds, lock } = await mods();
    await lock.enableLock("135790", "pin");
    const run = ds.healKeySlots();
    lock.lock(); // the auto-lock, or the PIN policy dropping the seeds, while the heal works
    const r = await run;
    expect(Object.keys(localStorage).filter((k) => k.startsWith("device_seed_") || k.startsWith("seed_unsealed_"))).toEqual([]);
    expect(r.complete).toBe(false);
    // The next unlock runs it to the end and every wallet has its own key, sealed.
    expect(await lock.unlock("135790")).toBe(true);
    const again = await ds.healKeySlots();
    expect(again.complete).toBe(true);
    expect(await ds.secretOwnsAddress(lock.unlockedSeedOf(T1)!, addrOfKey(acct(0)))).toBe(true);
    expect(lock.unlockedSeedOf(T2)).toBe(acct(1));
  });
});

describe("re-registering a wallet the service registered with another account's key", () => {
  const dup = addrOfKey(acct(1)); // what the service (and so the registry) shows for BOTH wallets

  it("without a registration that succeeded nothing about that wallet changes", async () => {
    hitDevice(dup);
    const { ds } = await mods();
    for (const register of [undefined, async () => false, async () => Promise.reject(new Error("offline"))]) {
      const r = await ds.healKeySlots(register);
      expect(r.reRegister).toEqual([]);
      const reg = JSON.parse(localStorage.getItem("wallets_v1")!);
      expect(reg.find((w: { token: string }) => w.token === T1).address).toBe(dup);
      // Its slot still matches what the service shows for it: no key is moved for an address
      // the service is not showing.
      expect(localStorage.getItem(`device_seed_${T1}`)).toBe(acct(1));
    }
  });

  it("the viewing key goes only to the service that already holds the wallet", async () => {
    hitDevice(dup, "https://own.example:8800");
    const { app, api } = await mods();
    localStorage.setItem("walletd_base", "https://wallet.zkas.info/daemon");
    const watch = vi.spyOn(api.api, "watch").mockResolvedValue({ address: addrOfKey(acct(0)) });
    expect(await app.reRegisterHere(T1, PHRASE, addrOfKey(acct(0)))).toBe(false);
    expect(watch).not.toHaveBeenCalled();
    // ...and a wallet with no service on record is not sent anywhere either.
    hitDevice(dup);
    expect(await app.reRegisterHere(T1, PHRASE, addrOfKey(acct(0)))).toBe(false);
    expect(watch).not.toHaveBeenCalled();
    // The service that holds it: registered there, under that wallet's token.
    hitDevice(dup, "https://wallet.zkas.info/daemon/");
    expect(await app.reRegisterHere(T1, PHRASE, addrOfKey(acct(0)))).toBe(true);
    expect(watch).toHaveBeenCalledTimes(1);
    expect(watch.mock.calls[0][2]).toBe(T1);
  });
});

// 5. On rc32-rc34 the overwrite also hit a wallet whose own key the device never held (a view-only
//    wallet) or no longer holds (a separate wallet whose phrase was replaced): its slot kept ANOTHER
//    wallet's key. The heal found no key for it and left that key there, so a view-only wallet
//    stopped being view-only (`isWatchOnly` is "a viewing key and no seed") and showed as a wallet
//    with a foreign key ("This device cannot spend from this address"). Found on the emulator
//    (rc33 -> this build, view-only wallet active during Add account).
describe("a slot left holding ANOTHER wallet's key, with no key of its own anywhere", () => {
  const W = "44444444444444444444444444444444";
  function viewOnlyHit() {
    localStorage.setItem("wallet_token", T1);
    localStorage.setItem("device_mnemonic", PHRASE);
    localStorage.setItem(`device_seed_${T1}`, acct(0));
    localStorage.setItem(`watch_fvk_${W}`, "a".repeat(192));
    localStorage.setItem(`device_seed_${W}`, acct(1)); // account 1's key, written into the view-only wallet's slot
    localStorage.setItem(`wallet_account_${T1}`, "0");
    localStorage.setItem(`wallet_account_${T2}`, "1");
    localStorage.setItem(
      "wallets_v1",
      JSON.stringify([
        { token: T1, label: "Wallet 1", address: addrOfKey(acct(0)) },
        { token: W, label: "Wallet 3", address: "zkas:addr-someone" },
        { token: T2, label: "Wallet 4", address: addrOfKey(acct(1)) },
      ]),
    );
  }

  it("plain: the foreign key is moved aside once its own wallet holds it; nothing is deleted", async () => {
    viewOnlyHit();
    const { ds } = await mods();
    const r = await ds.healKeySlots();
    expect(r.complete).toBe(true);
    expect(localStorage.getItem(`device_seed_${T2}`)).toBe(acct(1));
    expect(localStorage.getItem(`device_seed_${W}`)).toBeNull();
    expect(plainStrays(W)).toEqual([acct(1)]);
    const wo = await import("../src/lib/watchonly");
    localStorage.setItem("wallet_token", W);
    expect(wo.isWatchOnly()).toBe(true);
  });

  it("sealed: the same inside the lock record", async () => {
    viewOnlyHit();
    const { ds, lock } = await mods();
    await lock.enableLock("135790", "pin");
    await ds.healKeySlots();
    lock.lock();
    expect(await lock.unlock("135790")).toBe(true);
    expect(lock.unlockedSeedOf(T2)).toBe(acct(1));
    expect(lock.unlockedSeedOf(W)).toBeNull();
    const all = lock.allUnlockedSeeds()!;
    expect(Object.entries(all).filter(([t]) => t.startsWith(`stray_${W}_`)).map(([, v]) => v)).toEqual([acct(1)]);
  });

  it("a key no other wallet here holds a copy of stays where it is", async () => {
    viewOnlyHit();
    localStorage.setItem("wallets_v1", JSON.stringify([{ token: W, label: "Wallet 3", address: "zkas:addr-someone" }]));
    const { ds } = await mods();
    await ds.healKeySlots();
    expect(localStorage.getItem(`device_seed_${W}`)).toBe(acct(1));
  });
});

// 6. With "Require PIN for payments and keys" the seeds are open only inside the typed unlock:
//    the policy drops them the moment the PIN's action is done. The heal waited for a moment the
//    seeds were readable (the App effect, then a 5 s re-check) and never got one: on the emulator
//    (rc33 -> this build, policy on) the first wallet still held account 1's sealed key after an
//    unlock and a PIN-typed Reveal. It now runs inside the typed unlock, before the policy drops
//    the seeds (applock `onSeedsOpened`, registered by App).
describe("with PIN for payments on", () => {
  it("the heal runs inside the typed unlock, while the seeds are open", async () => {
    hitDevice();
    const { lock } = await mods(); // importing App registers the heal on onSeedsOpened
    lock.setViewDeriver(async (seed: string) => ({ fvk: "f".repeat(192), address: addrOfKey(seed) }));
    await lock.enableLock("135790", "pin");
    expect(await lock.enableViewPolicy("135790", { graceMin: 0 })).not.toBeNull();
    lock.lock();
    lock.onTypedUnlock(() => {
      lock.dropSeeds(); // what the policy does with grace 0
    });
    expect(await lock.unlock("135790")).toBe(true);
    expect(lock.seedsHeld()).toBe(false);
    // Open them again only to look.
    lock.onTypedUnlock(null);
    expect(await lock.unlock("135790")).toBe(true);
    const ds = await import("../src/lib/deviceseed");
    expect(await ds.secretOwnsAddress(lock.unlockedSeedOf(T1)!, addrOfKey(acct(0)))).toBe(true);
    expect(lock.unlockedSeedOf(T2)).toBe(acct(1));
    // ...and the view-only session's viewing key for the first wallet is its own again.
    expect(lock.sessionView(T1)?.address).not.toBe(addrOfKey(acct(1)));
  });
});
