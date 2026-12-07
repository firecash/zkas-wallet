import { describe, it, expect } from "vitest";
import { searchNeedle } from "../src/lib/utils";

// History search for "1,5" found nothing in comma languages: rows are searched by "1.50000000".
describe("history search figures", () => {
  it("reads a figure the way the language writes it", () => {
    expect(searchNeedle("1,5", "de")).toBe("1.5");
    expect(searchNeedle("1.000,5", "de")).toBe("1000.5");
    expect(searchNeedle("1 000,5", "fr")).toBe("1000.5");
    expect(searchNeedle("1,000.5", "en")).toBe("1000.5");
    expect(searchNeedle("1.5", "en")).toBe("1.5");
  });
  it("leaves words and addresses alone, lowercased", () => {
    expect(searchNeedle("  Coffee ", "de")).toBe("coffee");
    expect(searchNeedle("zkas:p1,2", "de")).toBe("zkas:p1,2");
  });
});
