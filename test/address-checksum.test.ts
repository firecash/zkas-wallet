// The Send form checks an address in full on this device: a typo stops at the field.
// `looksLikeAddress` is a pattern (prefix, alphabet, length) and passes an address with one
// character changed; the signer's own parser does not.
import { describe, expect, it } from "vitest";
import { addressChecksum, checkAddress, _resetAddressCheckForTests } from "../src/lib/addresscheck";
import { looksLikeAddress } from "../src/lib/utils";
import { addressGroups } from "../src/components/AddressText";

const GOOD = "zkas:pyf4tnzqnta2vs9ezgr2wsmknwpa6ghs0gutct09jcy726e6lv9h8ehter9qdmympqpfjzggav0u255";
const TYPO = GOOD.slice(0, -1) + "q";

describe("the address checksum at the field", () => {
  it("has no answer before the signer has loaded, and never refuses on a guess", () => {
    _resetAddressCheckForTests();
    expect(addressChecksum(GOOD)).toBeNull();
    expect(addressChecksum(TYPO)).toBeNull();
  });

  it("accepts a real address and refuses one with a single changed character", async () => {
    expect(looksLikeAddress(TYPO)).toBe(true); // the pattern alone lets it through
    expect(await checkAddress(GOOD)).toBe(true);
    expect(await checkAddress(TYPO)).toBe(false);
    // Once loaded, the field's own check answers at once.
    expect(addressChecksum(GOOD)).toBe(true);
    expect(addressChecksum(TYPO)).toBe(false);
  });

  it("refuses a transposition and a changed character in the middle", async () => {
    const swapped = GOOD.slice(0, 20) + GOOD[21] + GOOD[20] + GOOD.slice(22);
    expect(swapped).not.toBe(GOOD);
    expect(await checkAddress(swapped)).toBe(false);
    const mid = GOOD.slice(0, 40) + (GOOD[40] === "q" ? "p" : "q") + GOOD.slice(41);
    expect(await checkAddress(mid)).toBe(false);
  });

  it("checks a testnet address by its own prefix", async () => {
    expect(await checkAddress("zkastest:p8cktzysquhcen3l50uhnq6cagj2ypn8ylc04g0jex92nadvfkk33a8vv053cjkz5y0vrtqzar583nz")).toBe(true);
  });
});

describe("an address shown in full", () => {
  it("is grouped in sixes after the prefix, and the groups join back to the exact address", () => {
    const g = addressGroups(GOOD);
    expect(g.join("")).toBe(GOOD);
    expect(g[0]).toBe("zkas:pyf4tn");
    expect(g.slice(1, -1).every((x) => x.length === 6)).toBe(true);
    // A one or two character tail joins the group before it.
    expect(g[g.length - 1].length).toBeGreaterThanOrEqual(3);
  });

  it("never drops or adds a character for any length", () => {
    for (let n = 1; n < 90; n++) {
      const a = "zkas:" + "q".repeat(n);
      expect(addressGroups(a).join("")).toBe(a);
    }
    expect(addressGroups("")).toEqual([]);
  });
});
