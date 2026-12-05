import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { paidLines, withoutLines } from "../src/lib/batchlines";

// L2: a batch that stopped after paying some lines used to leave every line in the form, and
// "Remove the paid lines before trying again" was the only thing standing between a retry and
// paying those recipients twice. The paid lines now leave the form on their own.

describe("batch send after a partial failure", () => {
  it("drops exactly the paid lines, keeps blank lines' numbering and the rest as typed", () => {
    const text = "zkas:a,1\n\nzkas:b,2,rent\nzkas:c,3\nzkas:d,4";
    // `parsed` numbers text lines from 1 and skips blanks: a=1, b=3, c=4, d=5.
    expect(withoutLines(text, paidLines([{ line: 1 }, { line: 3 }]))).toBe("\nzkas:c,3\nzkas:d,4");
  });

  it("handles CRLF input", () => {
    expect(withoutLines("zkas:a,1\r\nzkas:b,2", paidLines([{ line: 1 }]))).toBe("zkas:b,2");
  });

  it("the batch screen removes the paid lines when a later line fails", () => {
    const src = readFileSync("src/pages/WalletTools.tsx", "utf8");
    const i = src.indexOf("if (i === 0) throw e;");
    expect(i).toBeGreaterThan(0);
    const after = src.slice(i, i + 600);
    expect(after).toContain("withoutLines(rows, paidLines(parsed.slice(0, i)))");
    expect(after.indexOf("setRows")).toBeLessThan(after.indexOf("batchSend.partial"));
  });
});
