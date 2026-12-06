// The decrypt reveal on the balance: digits settle left to right, and a position that has
// not settled never shows its real digit by design of the function (it shows a random one),
// while separators and the layout hold still.
import { describe, expect, it } from "vitest";
import { markReveal, scrambled, takeReveal } from "../src/lib/reveal";

describe("the decrypt reveal", () => {
  it("keeps separators and length, and settles from the left", () => {
    const real = "125,000.5";
    const zero = () => 0; // every unsettled digit paints as 0
    expect(scrambled(real, 0, zero)).toBe("000,000.0");
    expect(scrambled(real, 3, zero)).toBe("125,000.0");
    expect(scrambled(real, 7, zero)).toBe(real);
    for (let n = 0; n <= 7; n++) expect(scrambled(real, n)).toHaveLength(real.length);
  });

  it("paints only digits where digits are, whatever the random source gives", () => {
    const out = scrambled("1 234,56", 0, () => 0.999);
    expect(out).toBe("9 999,99");
  });

  it("is asked for once per unlock", () => {
    expect(takeReveal()).toBe(false);
    markReveal();
    expect(takeReveal()).toBe(true);
    expect(takeReveal()).toBe(false);
  });
});
