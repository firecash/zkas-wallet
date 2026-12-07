// rc34 audit P1-12: "Show all" re-downloaded up to 5,000 rows every 15 s. After the first full
// load it now asks for the newest page and stitches it on (mergeHistoryHead).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { mergeHistoryHead } from "../src/App";
import type { ChainHistory, ChainHistoryRow } from "../src/api";

const row = (n: number): ChainHistoryRow => ({ kind: "coinbase", txid: n.toString(16).padStart(64, "0"), daaScore: n, timestamp: n * 1000, amountSompi: 100, amountZkas: 0.000001, feeSompi: 0 });
/// Newest first, like the daemon.
const hist = (newest: number, count: number, total = newest): ChainHistory => ({
  recoverableHistory: true,
  total,
  rows: Array.from({ length: count }, (_, i) => row(newest - i)),
});

describe("Show all keeps up with the newest page", () => {
  it("puts new rows on top and keeps the rest", () => {
    const held = hist(3000, 3000);
    const head = hist(3004, 50, 3004);
    const m = mergeHistoryHead(held, head)!;
    expect(m.rows.length).toBe(3004);
    expect(m.rows[0].daaScore).toBe(3004);
    expect(m.rows[3003].daaScore).toBe(1);
    expect(new Set(m.rows.map((r) => r.txid)).size).toBe(3004);
  });

  it("nothing new: the same list", () => {
    const held = hist(3000, 3000);
    expect(mergeHistoryHead(held, hist(3000, 50))!.rows.length).toBe(3000);
  });

  it("asks for the whole list again when the page cannot cover the gap or rows went away", () => {
    const held = hist(3000, 3000);
    expect(mergeHistoryHead(held, hist(3100, 50, 3100))).toBeNull();
    expect(mergeHistoryHead(held, hist(2000, 50, 2000))).toBeNull();
  });

  it("stays within the 5,000-row ceiling", () => {
    const held = hist(5000, 5000);
    const m = mergeHistoryHead(held, hist(5010, 50, 5010))!;
    expect(m.rows.length).toBe(5000);
    expect(m.rows[0].daaScore).toBe(5010);
  });

  it("the History poll uses it after the first full load", () => {
    const src = readFileSync("src/App.tsx", "utf8");
    expect(src).toContain(".history(held ? HISTORY_PAGE : showAll ? HISTORY_MAX : HISTORY_PAGE)");
    expect(src).toContain("mergeHistoryHead(held, h)");
    expect(src).toContain(".then((h) => live && took(h, held))");
  });
});
