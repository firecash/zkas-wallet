import { afterEach, describe, expect, it } from "vitest";
import i18n, { formatAmount } from "../src/i18n";

describe("formatAmount: amounts for display", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("groups thousands and drops trailing zeros (exactly, from the daemon's string)", async () => {
    await i18n.changeLanguage("en");
    expect(formatAmount("125000.00000000")).toBe("125,000");
    expect(formatAmount("12345678901234.12345678")).toBe("12,345,678,901,234.12345678");
    expect(formatAmount(1500)).toBe("1,500");
    expect(formatAmount(0.0001)).toBe("0.0001");
    expect(formatAmount(-0)).toBe("0");
  });

  it("keeps a fixed number of places when asked (the balance tween)", async () => {
    await i18n.changeLanguage("en");
    expect(formatAmount(125000.5, 2)).toBe("125,000.50");
  });

  it("uses the UI language's separators", async () => {
    await i18n.changeLanguage("de");
    expect(formatAmount("125000.5")).toBe("125.000,5");
  });

  it("writes Western digits in Arabic, Persian and Urdu, like the addresses", async () => {
    for (const lang of ["ar", "fa", "ur"]) {
      await i18n.changeLanguage(lang);
      expect(formatAmount("125000.25")).toMatch(/^125.000.25$/);
      expect(formatAmount("125000.25")).not.toMatch(/[٠-٩۰-۹]/);
    }
  });

  it("passes anything that is not a plain decimal through untouched", async () => {
    await i18n.changeLanguage("en");
    expect(formatAmount("1,5")).toBe("1,5");
    expect(formatAmount("")).toBe("");
  });
});
