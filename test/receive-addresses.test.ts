import { beforeEach, describe, expect, it } from "vitest";
import { accountAddress, accountSeedHex, addressAt, addressIndexOf, fvkHex, generateMnemonicWallet, generateWallet } from "../src/signer";
import {
  POOL_SIZE,
  __resetReceiveAddrs,
  adoptFromHistory,
  bindUntied,
  freshAddress,
  isOwnAddress,
  issuedAddresses,
  markUsed,
  paymentsByAddress,
  randomIndex,
  refillPool,
  sameAddressEveryTime,
  setHidden,
  setLabel,
  setSameAddressEveryTime,
  takeFromPool,
  viewingKeyOf,
} from "../src/lib/receiveaddrs";

// Owner, 9 Dec: a new random address each time Receive opens, and a list of the earlier ones.
// Every address of the key pays the same wallet; these tests use the real signer.

const TOKEN = "tok-rcv";

async function wallet() {
  const w = await generateWallet("mainnet");
  localStorage.setItem("wallet_token", TOKEN);
  localStorage.setItem(`device_seed_${TOKEN}`, w.seedHex);
  return { ...w, fvk: await fvkHex(w.seedHex) };
}

beforeEach(() => {
  localStorage.clear();
  __resetReceiveAddrs();
});

describe("random receive addresses", () => {
  it("random indices are whole numbers in 1 ..= 2^63 - 1, and differ", () => {
    const seen = new Set<string>();
    for (let k = 0; k < 200; k++) {
      const i = randomIndex();
      expect(i).toMatch(/^[1-9][0-9]*$/);
      expect(BigInt(i) < 2n ** 63n).toBe(true);
      seen.add(i);
    }
    expect(seen.size).toBe(200);
    // The top bit is cleared and zero is skipped.
    const fixed = [new Uint32Array([0xffffffff, 0xffffffff]), new Uint32Array([0, 0]), new Uint32Array([0, 7])];
    let k = 0;
    const rand = () => fixed[k++];
    expect(randomIndex(rand)).toBe((2n ** 63n - 1n).toString());
    expect(randomIndex(rand)).toBe("7");
  });

  it("each opening takes a new address of this wallet; its index reads back with the key", async () => {
    const w = await wallet();
    expect(await refillPool(TOKEN, w.address)).toBe(POOL_SIZE);
    const a = takeFromPool(TOKEN, w.address, 1_000)!;
    const b = takeFromPool(TOKEN, w.address, 2_000)!;
    expect(a.a).not.toBe(b.a);
    expect(a.a).not.toBe(w.address);
    expect(a.a.startsWith("zkas:")).toBe(true);
    expect(await addressIndexOf(w.fvk, "mainnet", a.a)).toBe(a.i);
    expect(await addressAt(w.fvk, "mainnet", b.i)).toBe(b.a);
    expect(await addressAt(w.fvk, "mainnet", "0")).toBe(w.address);
    // Both recorded, newest first, tied to the wallet's main address; the pool lost exactly those two.
    expect(issuedAddresses(TOKEN, w.address).map((e) => [e.a, e.m])).toEqual([[b.a, w.address], [a.a, w.address]]);
    expect(await refillPool(TOKEN, w.address)).toBe(POOL_SIZE);
  });

  it("with the pool empty one is made on the spot; with the key locked away there is none", async () => {
    const w = await wallet();
    expect(takeFromPool(TOKEN, w.address)).toBeNull();
    const made = await freshAddress(TOKEN, w.address);
    expect(made?.a.startsWith("zkas:")).toBe(true);
    expect(issuedAddresses(TOKEN, w.address)).toHaveLength(1);
    localStorage.removeItem(`device_seed_${TOKEN}`);
    __resetReceiveAddrs();
    expect(await freshAddress(TOKEN, w.address)).toBeNull();
    expect(await refillPool(TOKEN, w.address)).toBe(0);
  });

  it("a key that does not derive the wallet's main address makes nothing", async () => {
    // A key filed under the wrong wallet (an older build's Add account did that): addresses made
    // from it would pay that other wallet.
    const shown = await generateWallet("mainnet");
    const other = await wallet();
    expect(other.address).not.toBe(shown.address);
    expect(await viewingKeyOf(TOKEN, shown.address)).toBeNull();
    expect(await freshAddress(TOKEN, shown.address)).toBeNull();
    expect(await refillPool(TOKEN, shown.address)).toBe(0);
    expect(await adoptFromHistory(TOKEN, shown.address, [{ kind: "received", credits: [{ recipient: other.address, index: "5" }] }])).toBe(0);
    expect(issuedAddresses(TOKEN, shown.address)).toEqual([]);
  });

  it("an account of a recovery phrase gets that account's addresses, also when the slot holds the phrase", async () => {
    const m = await generateMnemonicWallet("mainnet");
    const account1 = await accountAddress(m.mnemonic, "mainnet", 1);
    const fvk1 = await fvkHex(await accountSeedHex(m.mnemonic, 1));
    localStorage.setItem("wallet_token", TOKEN);
    localStorage.setItem(`device_seed_${TOKEN}`, m.mnemonic);
    const made = await freshAddress(TOKEN, account1);
    expect(made).not.toBeNull();
    expect(await addressIndexOf(fvk1, "mainnet", made!.a)).toBe(made!.i);
    // ...and account 0's key (what the phrase alone derives) does not take it.
    expect(await addressIndexOf(await fvkHex(m.mnemonic), "mainnet", made!.a)).toBeNull();
  });

  it("addresses made ahead are only handed out for the wallet they were made for", async () => {
    const w = await wallet();
    await refillPool(TOKEN, w.address);
    const elsewhere = (await generateWallet("mainnet")).address;
    expect(takeFromPool(TOKEN, elsewhere)).toBeNull();
    // The other wallet's lookup dropped them; this wallet makes new ones.
    expect(takeFromPool(TOKEN, w.address)).toBeNull();
    expect(await refillPool(TOKEN, w.address)).toBe(POOL_SIZE);
    expect(takeFromPool(TOKEN, w.address)?.m).toBe(w.address);
  });

  it("a view-only wallet makes them from its viewing key", async () => {
    const w = await wallet();
    localStorage.removeItem(`device_seed_${TOKEN}`);
    localStorage.setItem(`watch_fvk_${TOKEN}`, w.fvk);
    __resetReceiveAddrs();
    const made = await freshAddress(TOKEN, w.address);
    expect(await addressIndexOf(w.fvk, "mainnet", made!.a)).toBe(made!.i);
  });

  it("names, copies, shares and hiding are kept per address", async () => {
    const w = await wallet();
    await refillPool(TOKEN, w.address);
    const a = takeFromPool(TOKEN, w.address)!;
    setLabel(TOKEN, a.i, "  Alice  ");
    markUsed(TOKEN, a.i, "copied", 5);
    markUsed(TOKEN, a.i, "shared", 6);
    let e = issuedAddresses(TOKEN, w.address)[0];
    expect([e.label, e.copied, e.shared]).toEqual(["Alice", 5, 6]);
    setLabel(TOKEN, a.i, "");
    setHidden(TOKEN, a.i, true);
    e = issuedAddresses(TOKEN, w.address)[0];
    expect(e.label).toBeUndefined();
    expect(e.hidden).toBe(true);
  });

  it("after a restore, every address a payment went to comes back to the list", async () => {
    const w = await wallet();
    const i1 = "6501211423170836209";
    const a1 = await addressAt(w.fvk, "mainnet", i1);
    const rows = [
      { kind: "received", timestamp: 300, credits: [{ recipient: a1, index: i1, amountSompi: 5e8 }] },
      { kind: "received", timestamp: 200, credits: [{ recipient: a1, index: i1, amountSompi: 1e8 }] },
      { kind: "received", timestamp: 100, credits: [{ recipient: w.address, index: "0", amountSompi: 2e8 }] },
      { kind: "sent", timestamp: 50, credits: [{ recipient: "zkas:someone", index: null, amountSompi: 1 }] },
      { kind: "received", timestamp: 40 }, // an older engine: no credits
    ];
    expect(await adoptFromHistory(TOKEN, w.address, rows)).toBe(1);
    expect(await adoptFromHistory(TOKEN, w.address, rows)).toBe(0);
    const list = issuedAddresses(TOKEN, w.address);
    expect(list).toEqual([{ i: i1, a: a1, t: 200, m: w.address, found: true }]);
    const paid = paymentsByAddress(rows);
    expect(paid.get(a1)).toEqual({ count: 2, sompi: 6e8, last: 300 });
    expect(paid.get(w.address)?.count).toBe(1);
  });

  it("history cannot put an address in the list that this key does not derive at that index", async () => {
    // In service mode the service writes the history rows. A row naming the service's own address
    // must not land in "Your addresses", where it would be copied and shared as this wallet's.
    const w = await wallet();
    const planted = (await generateWallet("mainnet")).address;
    const real = await addressAt(w.fvk, "mainnet", "77");
    const rows = [
      { kind: "received", timestamp: 10, credits: [{ recipient: planted, index: "42" }] },
      { kind: "received", timestamp: 11, credits: [{ recipient: real, index: "78" }] }, // right address, wrong index
      { kind: "received", timestamp: 12, credits: [{ recipient: real, index: "77" }] },
    ];
    expect(await adoptFromHistory(TOKEN, w.address, rows)).toBe(1);
    expect(issuedAddresses(TOKEN, w.address).map((e) => e.a)).toEqual([real]);
    expect(await isOwnAddress(TOKEN, w.address, planted)).toBe(false);
    // With the key locked away nothing is listed; the next load tries again.
    localStorage.clear();
    __resetReceiveAddrs();
    expect(await adoptFromHistory(TOKEN, w.address, rows)).toBe(0);
  });

  it("a refused history entry is not checked again, and stops hiding the real one at its index", async () => {
    // Two rows name index 90: a planted address first, the real one later. The earliest is checked
    // first and refused; the next history load skips it and lists the real one.
    const w = await wallet();
    const planted = (await generateWallet("mainnet")).address;
    const real = await addressAt(w.fvk, "mainnet", "90");
    const rows = [
      { kind: "received", timestamp: 10, credits: [{ recipient: planted, index: "90" }] },
      { kind: "received", timestamp: 20, credits: [{ recipient: real, index: "90" }] },
    ];
    expect(await adoptFromHistory(TOKEN, w.address, rows)).toBe(0);
    expect(await adoptFromHistory(TOKEN, w.address, rows)).toBe(1);
    expect(issuedAddresses(TOKEN, w.address).map((e) => e.a)).toEqual([real]);
    // Listed now: a third load adds nothing.
    expect(await adoptFromHistory(TOKEN, w.address, rows)).toBe(0);
  });

  it("entries listed before they carried their main address are kept only if the key derives them", async () => {
    const w = await wallet();
    const good = { i: "9", a: await addressAt(w.fvk, "mainnet", "9"), t: 5, label: "Bob" };
    const bad = { i: "10", a: (await generateWallet("mainnet")).address, t: 6 };
    localStorage.setItem(`recv_addrs_${TOKEN}`, JSON.stringify([good, bad]));
    expect(issuedAddresses(TOKEN, w.address)).toEqual([]); // untied entries are never shown
    expect(await bindUntied(TOKEN, w.address)).toBe(1);
    expect(issuedAddresses(TOKEN, w.address)).toEqual([{ ...good, m: w.address }]);
    expect(JSON.parse(localStorage.getItem(`recv_addrs_${TOKEN}`)!)).toHaveLength(1);
  });

  it("Send knows the wallet's own addresses, also ones not in the list", async () => {
    const w = await wallet();
    await refillPool(TOKEN, w.address);
    const listed = takeFromPool(TOKEN, w.address)!;
    const unlisted = await addressAt(w.fvk, "mainnet", "424242");
    const other = (await generateWallet("mainnet")).address;
    expect(await isOwnAddress(TOKEN, w.address, w.address)).toBe(true);
    expect(await isOwnAddress(TOKEN, w.address, listed.a)).toBe(true);
    expect(await isOwnAddress(TOKEN, w.address, unlisted)).toBe(true);
    expect(await isOwnAddress(TOKEN, w.address, other)).toBe(false);
    expect(await isOwnAddress(TOKEN, w.address, "")).toBe(false);
  });

  it("'same address every time' is off unless turned on", () => {
    expect(sameAddressEveryTime()).toBe(false);
    setSameAddressEveryTime(true);
    expect(sameAddressEveryTime()).toBe(true);
    setSameAddressEveryTime(false);
    expect(sameAddressEveryTime()).toBe(false);
  });
});
