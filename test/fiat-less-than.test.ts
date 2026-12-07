import { describe, it, expect } from "vitest";
import "../src/i18n";
import { fiatValue, withApprox } from "../src/price";

// "≈ less than $0.01 today" stacked three qualifiers on one figure. A figure under the smallest
// unit is already a bound: no "≈" or "~" in front of it, and the payment sheet adds no "today".
const price = { usdPerZkas: 0.002, kasPerZkas: 0.01, asOf: Date.now() };

describe("a figure under one cent", () => {
  it("is said as a bound, with nothing in front", () => {
    const v = fiatValue(0.5, price, Date.now(), "USD", "en");
    expect(v?.tiny).toBe(true);
    expect(v?.text).toMatch(/^less than/);
    expect(withApprox(v!.text)).toBe(v!.text);
  });
  it("an ordinary figure keeps its ≈", () => {
    const v = fiatValue(5000, price, Date.now(), "USD", "en");
    expect(v?.tiny).toBeUndefined();
    expect(withApprox(v!.text)).toMatch(/^≈ /);
  });
});
