// "Search this phone for the lost key" (src/lib/keyrecovery.ts): a wallet whose only key was
// overwritten by rc32-rc34's Add account (it was a 64-hex key or a separately imported phrase, so
// the phone's recovery phrase cannot derive it) gets that key back from the WebView's LevelDB
// files, where the old value survives until a compaction. Only a candidate that derives the
// wallet's address is filed; with the app lock on it is filed sealed, and old sealed entries are
// opened with this session's lock secret.
//
// Same stand-in signer as key-slot-heal-hardening.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logFile, tableFile } from "./helpers/leveldb-writer";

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

const OLD_HEX = "d4".repeat(32); // Wallet 1's own key: a legacy 64-hex key, not of the phrase
const T1 = "11111111111111111111111111111111";
const T2 = "22222222222222222222222222222222";
const T3 = "33333333333333333333333333333333";
const PIN = "135790";

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});

async function mods() {
  return { kr: await import("../src/lib/keyrecovery"), lock: await import("../src/applock"), accounts: await import("../src/accounts") };
}

/// The state rc33 left after Add account on a hex Wallet 1 and the build-4 heal: Wallet 1 has no
/// key anywhere, Wallet 2 is account 0 and Wallet 3 account 1 of the phone's phrase.
function overwrittenDevice(w1Address = addrOfKey(OLD_HEX)) {
  localStorage.setItem("wallet_token", T1);
  localStorage.setItem("device_mnemonic", PHRASE);
  localStorage.setItem(`device_seed_${T2}`, acct(0));
  localStorage.setItem(`device_seed_${T3}`, acct(1));
  localStorage.setItem(`device_seed_stray_${T1}_1796725528204`, acct(1));
  localStorage.setItem(`wallet_account_${T2}`, "0");
  localStorage.setItem(`wallet_account_${T3}`, "1");
  localStorage.setItem(
    "wallets_v1",
    JSON.stringify([
      { token: T1, label: "Wallet 1", address: w1Address },
      { token: T2, label: "Wallet 2", address: addrOfKey(acct(0)) },
      { token: T3, label: "Wallet 3", address: addrOfKey(acct(1)) },
    ]),
  );
}

/// The WebView files as they were: Wallet 1's key written, then overwritten with account 1's.
function history(old: string) {
  return [
    { name: "000005.ldb", bytes: tableFile([{ key: `device_seed_${T1}`, value: old, seq: 4 }], { snappy: true }) },
    { name: "000007.log", bytes: logFile([[{ key: `device_seed_${T1}`, value: acct(1) }], [{ key: `device_seed_${T1}`, value: acct(1) }]]) },
  ];
}

describe("phone search for an overwritten key", () => {
  it("a 64-hex Wallet 1: found in the old table and filed under its own token", async () => {
    overwrittenDevice();
    const { kr, accounts } = await mods();
    expect((await kr.keylessWallets()).map((w) => w.token)).toEqual([T1]);
    const files = history(OLD_HEX);
    const r = await kr.searchPhoneForLostKeys(async () => files);
    expect(r).toEqual({ outcome: "recovered", recovered: [T1], stillMissing: 0 });
    expect(localStorage.getItem(`device_seed_${T1}`)).toBe(OLD_HEX);
    expect(accounts.accountOf(T1)).toBeNull(); // a hex key stands alone
    // Nothing else moved; the stray stays.
    expect(localStorage.getItem(`device_seed_${T2}`)).toBe(acct(0));
    expect(localStorage.getItem(`device_seed_stray_${T1}_1796725528204`)).toBe(acct(1));
    // The bytes handed over are wiped.
    expect(files.length).toBe(0);
    expect(await kr.keylessWallets()).toEqual([]);
  });

  it("a separately imported phrase: filed as that phrase, not labelled an account of the phone's phrase", async () => {
    overwrittenDevice(addrOfAccount(SEPARATE, 0));
    const { kr, accounts } = await mods();
    const r = await kr.searchPhoneForLostKeys(async () => history(SEPARATE));
    expect(r.recovered).toEqual([T1]);
    expect(localStorage.getItem(`device_seed_${T1}`)).toBe(SEPARATE);
    expect(accounts.accountOf(T1)).toBeNull();
    expect(localStorage.getItem("device_mnemonic")).toBe(PHRASE);
  });

  it("only keys that derive the wallet's address are filed: other keys in the files change nothing", async () => {
    overwrittenDevice();
    const { kr } = await mods();
    const r = await kr.searchPhoneForLostKeys(async () => history("e5".repeat(32)));
    expect(r).toEqual({ outcome: "none", recovered: [], stillMissing: 1 });
    expect(localStorage.getItem(`device_seed_${T1}`)).toBeNull();
  });

  it("the deep pass finds a key whose record framing is damaged", async () => {
    overwrittenDevice();
    const { kr } = await mods();
    const f = logFile([[{ key: `device_seed_${T1}`, value: OLD_HEX }]]);
    f[4] = 0xff;
    f[5] = 0xff;
    const r = await kr.searchPhoneForLostKeys(async () => [{ name: "000003.log", bytes: f }]);
    expect(r.recovered).toEqual([T1]);
  });

  it("nothing missing: the files are never read", async () => {
    overwrittenDevice();
    localStorage.setItem(`device_seed_${T1}`, OLD_HEX);
    const { kr } = await mods();
    const read = vi.fn(async () => history(OLD_HEX));
    expect((await kr.searchPhoneForLostKeys(read)).outcome).toBe("nothing-missing");
    expect(read).not.toHaveBeenCalled();
  });

  it("a view-only wallet is not missing a key", async () => {
    overwrittenDevice();
    localStorage.setItem(`watch_fvk_${T1}`, "f".repeat(192));
    const { kr } = await mods();
    expect(await kr.keylessWallets()).toEqual([]);
  });

  it("not on Android (no reader): unsupported, nothing written", async () => {
    overwrittenDevice();
    const { kr } = await mods();
    expect((await kr.searchPhoneForLostKeys(async () => null)).outcome).toBe("unsupported");
    expect(kr.phoneSearchAvailable()).toBe(false);
  });
});

describe("with the app lock on", () => {
  it("locked: no search, the files are not read", async () => {
    overwrittenDevice();
    localStorage.setItem(`device_seed_${T1}`, OLD_HEX);
    const { kr, lock } = await mods();
    await lock.enableLock(PIN, "pin");
    lock.lock();
    const read = vi.fn(async () => history(OLD_HEX));
    expect((await kr.searchPhoneForLostKeys(read)).outcome).toBe("locked");
    expect(read).not.toHaveBeenCalled();
  });

  it("a key that only survives SEALED in an older lock record is opened with the session's PIN and filed sealed", async () => {
    overwrittenDevice();
    localStorage.setItem(`device_seed_${T1}`, OLD_HEX);
    const { kr, lock } = await mods();
    await lock.enableLock(PIN, "pin");
    const oldRecord = localStorage.getItem("app_lock_v2")!;
    // The overwrite: Wallet 1's sealed entry gone from the live record (the start of this test
    // case), its plaintext never there; only the old record in the WebView files still holds it.
    const rec = JSON.parse(oldRecord);
    delete rec.wallets[T1];
    localStorage.setItem("app_lock_v2", JSON.stringify(rec));
    expect(await lock.unlock(PIN)).toBe(true);
    expect((await kr.keylessWallets()).map((w) => w.token)).toEqual([T1]);
    const r = await kr.searchPhoneForLostKeys(async () => [{ name: "000004.log", bytes: logFile([[{ key: "app_lock_v2", value: oldRecord }], [{ key: "app_lock_v2", value: JSON.stringify(rec) }]]) }]);
    expect(r.recovered).toEqual([T1]);
    // Sealed, never in the clear on a locked device.
    expect(localStorage.getItem(`device_seed_${T1}`)).toBeNull();
    expect(JSON.parse(localStorage.getItem("app_lock_v2")!).wallets[T1]).toBeTruthy();
    expect(lock.unlockedSeedOf(T1)).toBe(OLD_HEX);
    lock.lock();
    expect(await lock.unlock(PIN)).toBe(true);
    expect(lock.unlockedSeedOf(T1)).toBe(OLD_HEX);
  });

  it("a sealed entry under a different PIN does not open and nothing is filed", async () => {
    overwrittenDevice();
    localStorage.setItem(`device_seed_${T1}`, OLD_HEX);
    const { kr, lock } = await mods();
    await lock.enableLock("246810", "pin");
    const oldRecord = localStorage.getItem("app_lock_v2")!;
    lock.lock();
    localStorage.clear();
    overwrittenDevice();
    await lock.enableLock(PIN, "pin");
    const r = await kr.searchPhoneForLostKeys(async () => [{ name: "000004.log", bytes: logFile([[{ key: "app_lock_v2", value: oldRecord }]]) }]);
    expect(r.outcome).toBe("none");
    expect(JSON.parse(localStorage.getItem("app_lock_v2")!).wallets[T1]).toBeUndefined();
  });
});
