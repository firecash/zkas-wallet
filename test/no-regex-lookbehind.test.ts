import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Owner, 9 Dec, the rc34 macOS app: "SyntaxError: Invalid regular expression: invalid group specifier
// name" at start. WebKit before Safari 16.4 (older macOS, and iPhones not updated) cannot parse a
// lookbehind, and one regex literal in the main chunk is enough to stop the whole app.
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|js|mjs)$/.test(n) ? [p] : [];
  });
}

describe("no regex lookbehind in the app's code", () => {
  it("none in src/", () => {
    const hits = files("src").flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .map((line, i) => ({ f, i: i + 1, line }))
        .filter(({ line }) => /\(\?<[=!]/.test(line) && !/^\s*(\/\/|\*)/.test(line)),
    );
    expect(hits.map((h) => `${h.f}:${h.i}`)).toEqual([]);
  });
});
