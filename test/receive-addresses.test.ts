import { beforeEach, describe, expect, it } from "vitest";
import { addressAt, addressIndexOf, fvkHex, generateWallet } from "../src/signer";
import {
  POOL_SIZE,
  __resetReceiveAddrs,
  adoptFromHistory,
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
    expect(await refillPool(TOKEN, "mainnet")).toBe(POOL_SIZE);
    const a = takeFromPool(TOKEN, 1_000)!;
    const b = takeFromPool(TOKEN, 2_000)!;
    expect(a.a).not.toBe(b.a);
    expect(a.a).not.toBe(w.address);
    expect(a.a.startsWith("zkas:")).toBe(true);
    expect(await addressIndexOf(w.fvk, "mainnet", a.a)).toBe(a.i);
    expect(await addressAt(w.fvk, "mainnet", b.i)).toBe(b.a);
    expect(await addressAt(w.fvk, "mainnet", "0")).toBe(w.address);
    // Both recorded, newest first; the pool lost exactly those two.
    expect(issuedAddresses(TOKEN).map((e) => e.a)).toEqual([b.a, a.a]);
    expect(await refillPool(TOKEN, "mainnet")).toBe(POOL_SIZE);
  });

  it("with the pool empty one is made on the spot; with the key locked away there is none", async () => {
    await wallet();
    expect(takeFromPool(TOKEN)).toBeNull();
    const made = await freshAddress(TOKEN, "mainnet");
    expect(made?.a.startsWith("zkas:")).toBe(true);
    expect(issuedAddresses(TOKEN)).toHaveLength(1);
    localStorage.removeItem(`device_seed_${TOKEN}`);
    __resetReceiveAddrs();
    expect(await freshAddress(TOKEN, "mainnet")).toBeNull();
    expect(await refillPool(TOKEN, "mainnet")).toBe(0);
  });

  it("a view-only wallet makes them from its viewing key", async () => {
    const w = await wallet();
    localStorage.removeItem(`device_seed_${TOKEN}`);
    localStorage.setItem(`watch_fvk_${TOKEN}`, w.fvk);
    __resetReceiveAddrs();
    const made = await freshAddress(TOKEN, "mainnet");
    expect(await addressIndexOf(w.fvk, "mainnet", made!.a)).toBe(made!.i);
  });

  it("names, copies, shares and hiding are kept per address", async () => {
    await wallet();
    await refillPool(TOKEN, "mainnet");
    const a = takeFromPool(TOKEN)!;
    setLabel(TOKEN, a.i, "  Alice  ");
    markUsed(TOKEN, a.i, "copied", 5);
    markUsed(TOKEN, a.i, "shared", 6);
    let e = issuedAddresses(TOKEN)[0];
    expect([e.label, e.copied, e.shared]).toEqual(["Alice", 5, 6]);
    setLabel(TOKEN, a.i, "");
    setHidden(TOKEN, a.i, true);
    e = issuedAddresses(TOKEN)[0];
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
    expect(adoptFromHistory(TOKEN, rows)).toBe(1);
    expect(adoptFromHistory(TOKEN, rows)).toBe(0);
    const list = issuedAddresses(TOKEN);
    expect(list).toEqual([{ i: i1, a: a1, t: 200, found: true }]);
    const paid = paymentsByAddress(rows);
    expect(paid.get(a1)).toEqual({ count: 2, sompi: 6e8, last: 300 });
    expect(paid.get(w.address)?.count).toBe(1);
  });

  it("Send knows the wallet's own addresses, also ones not in the list", async () => {
    const w = await wallet();
    await refillPool(TOKEN, "mainnet");
    const listed = takeFromPool(TOKEN)!;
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
