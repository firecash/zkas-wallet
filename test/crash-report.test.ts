import { describe, expect, it } from "vitest";
import { crashReport } from "../src/lib/crashreport";

// Owner, 9 Dec: the crash screen said only "SyntaxError: Invalid regular expression: invalid group
// specifier name". It now carries what is needed to find the cause: the build, the engine, and where.
describe("the crash screen's technical details", () => {
  it("name the build, the platform, the error and where it came from", () => {
    const err = new SyntaxError("Invalid regular expression: invalid group specifier name");
    err.stack = "SyntaxError: Invalid regular expression\n    at https://wallet.zkas.info/assets/App-x.js:1:2345";
    const r = crashReport(err, "\n    at Home\n    at App", "1.0.52-rc35 · Web");
    expect(r).toContain("ZKas Wallet 1.0.52-rc35 · Web");
    expect(r).toContain("Platform: ");
    expect(r).toContain("Error: SyntaxError: Invalid regular expression: invalid group specifier name");
    expect(r).toContain("App-x.js:1:2345");
    expect(r).toContain("at Home");
  });

  it("copes with a thrown non-Error and no stack", () => {
    const r = crashReport({ name: undefined, message: undefined } as unknown as Error, null, "v");
    expect(r).toContain("Stack:\n(none)");
  });
});
