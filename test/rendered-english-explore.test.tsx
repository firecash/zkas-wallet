import { render, screen, cleanup, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyLanguage } from "../src/i18n";
import { englishOnScreen, keptWords } from "./helpers/english-on-screen";

// Explore, rendered in languages written in other scripts, against what the explorer's API
// really sends (English where the server writes words: `nextHalvingDate`, error bodies, country
// names). Any English word on the finished screen fails, whether it came from the catalogue,
// from code (units, "ago", a ratio's "x"), or from the server's JSON. The pool comparison card
// itself is a page in a frame (explorer.zkas.info/live): scripts/i18n-live-frame.mjs renders
// that one per language.

const now = Date.now();
const hex = (c: string) => c.repeat(64);
const state = vi.hoisted(() => ({ fail: false, missing: false }));

vi.mock("../src/api/explorer", async (orig) => {
  const actual = await orig<typeof import("../src/api/explorer")>();
  const fail = () => Promise.reject(new actual.ExplorerError("Internal Server Error: upstream node timed out", 502));
  return {
    ...actual,
    explorerApi: {
      blockdag: vi.fn(async () => state.fail ? fail() : ({
        networkName: "mainnet", blockCount: "121124", headerCount: "121124", tipHashes: [hex("e")], difficulty: 2.777437852369429e16,
        pastMedianTime: String(now), virtualParentHashes: [], pruningPointHash: [hex("8")], virtualDaaScore: "11651825", sink: hex("e"),
      })),
      halving: vi.fn(async () => state.fail ? fail() : ({ nextHalvingTimestamp: Math.floor(now / 1000) + 4 * 86400, nextHalvingDate: "in ~4 days (Dec 12, 2026)", nextHalvingAmount: 21.21 })),
      blockReward: vi.fn(async () => state.fail ? fail() : ({ blockreward: 22.47460615 })),
      pulse: vi.fn(async () => state.fail ? fail() : ({ blocks15m: 927, bps15m: 1.03, averageBlockTime15m: 0.970873786407767, transactions15m: 40, transactions1h: 82, workWindowSeconds: 3600, workBinSeconds: 60, workDifficultyBins: [], workHashrateBins: [], timestamp: now })),
      recentBlocks: vi.fn(async () => state.fail ? fail() : [
        { block_hash: hex("b"), difficulty: 1, daaScore: "11651825", blueScore: "11612294", timestamp: String(now - 4_000), txCount: 2, txs: [
          { txId: hex("1"), outputs: [["2247460615", "shielded"]] },
          { txId: hex("2"), outputs: [["2", "shielded"]] },
        ] },
        { block_hash: hex("c"), difficulty: 1, daaScore: "11651700", blueScore: "11612200", timestamp: String(now - 3 * 3_600_000), txCount: 1, txs: [
          { txId: hex("3"), outputs: [["2247460615", "shielded"]] },
        ] },
        { block_hash: hex("d"), difficulty: 1, daaScore: "11551700", blueScore: "11512200", timestamp: String(now - 3 * 86_400_000), txCount: 1, txs: [
          { txId: hex("4"), outputs: [["2247460615", "shielded"]] },
        ] },
      ]),
      block: vi.fn(async (id: string) => {
        if (state.missing) throw new actual.ExplorerError("Block not found", 404);
        return {
          block_hash: id,
          header: { hash: id, version: 1, timestamp: now - 60_000, daaScore: "11651825", blueScore: "11612294", blueWork: "1", bits: 1, nonce: "12345678901234", pruningPoint: hex("8"), hashMerkleRoot: hex("9"), acceptedIdMerkleRoot: hex("a"), utxoCommitment: hex("f"), parents: [] },
          verboseData: { difficulty: 2.7e16, selectedParentHash: hex("c"), transactionIds: [hex("1"), hex("2")], isChainBlock: true, childrenHashes: [], mergeSetBluesHashes: [], mergeSetRedsHashes: [] },
          transactions: [],
        };
      }),
      transaction: vi.fn(async (id: string) => {
        if (state.missing) throw new actual.ExplorerError("Transaction not found", 404);
        return { transaction_id: id, hash: id, mass: "4096", block_hash: [hex("b")], block_time: now - 60_000, is_accepted: true, confirmations: 1234, accepting_block_hash: hex("b"), accepting_block_blue_score: 11612294, outputs: null };
      }),
    },
  };
});

import { Explorer } from "../src/pages/Explorer";

function mount(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/explore" element={<Explorer />} />
        <Route path="/explore/:kind/:id" element={<Explorer />} />
      </Routes>
    </MemoryRouter>,
  );
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

beforeEach(() => {
  state.fail = false;
  state.missing = false;
  localStorage.clear();
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await applyLanguage("en");
});

const LANGS = ["ru", "ja", "ar"];
const ADDRESS = "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll";

describe.each(LANGS)("Explore says nothing in English (%s)", (lang) => {
  beforeEach(async () => {
    await applyLanguage(lang);
  });
  const kept = () => keptWords(lang);

  it("the dashboard: tiles, feed rows, ages, the next drop, links", async () => {
    mount("/explore");
    await screen.findByRole("tablist");
    await settle();
    expect(englishOnScreen(document.body, kept())).toEqual([]);
    // The rewards tab and its rows.
    const tabs = screen.getAllByRole("tab");
    await act(async () => { tabs[1].click(); });
    expect(englishOnScreen(document.body, kept())).toEqual([]);
  });

  it("the dashboard with the explorer down (the server's own error words never shown)", async () => {
    state.fail = true;
    mount("/explore");
    await settle();
    await settle();
    expect(document.querySelector(".control-notice")).not.toBeNull();
    expect(englishOnScreen(document.body, kept())).toEqual([]);
  });

  it("a stale snapshot ('last updated … ago')", async () => {
    localStorage.setItem("zkas_explorer_dashboard_v3", JSON.stringify({
      dag: { virtualDaaScore: "11651825", difficulty: 2.7e16 }, pulse: { averageBlockTime15m: 1 }, reward: { blockreward: 22.47 },
      halving: { nextHalvingTimestamp: Math.floor(now / 1000) - 2 * 3600, nextHalvingDate: "2 hours ago", nextHalvingAmount: 21.21 },
      blocks: [], savedAt: now - 10 * 60_000,
    }));
    state.fail = true;
    mount("/explore");
    await settle();
    await settle();
    expect(englishOnScreen(document.body, kept())).toEqual([]);
  });

  it("a block, a transaction and an address", async () => {
    for (const path of [`/explore/block/${hex("b")}`, `/explore/tx/${hex("1")}`, `/explore/address/${encodeURIComponent(ADDRESS)}`, `/explore/address/${encodeURIComponent("1234-5678")}`]) {
      const view = mount(path);
      await settle();
      await settle();
      expect(englishOnScreen(document.body, kept()), path).toEqual([]);
      view.unmount();
    }
  });

  it("a block and a transaction that do not exist (the server's 404 text never shown)", async () => {
    state.missing = true;
    for (const path of [`/explore/block/${hex("b")}`, `/explore/tx/${hex("1")}`]) {
      const view = mount(path);
      await settle();
      await settle();
      expect(document.querySelector(".control-error"), path).not.toBeNull();
      expect(englishOnScreen(document.body, kept()), path).toEqual([]);
      view.unmount();
    }
  });
});

describe("the scanner itself", () => {
  it("finds English built in code and English from data, and lets names and ids through", () => {
    const host = document.createElement("div");
    host.innerHTML = `<p>13x bigger crowd</p><p>Блок <span class="mono">${hex("a")}</span> · ZKAS</p><b title="growing">рост</b><p translate="no">GET /api/info 200</p>`;
    const found = englishOnScreen(host, keptWords("ru"));
    expect(found.join("\n")).toMatch(/bigger, crowd/);
    expect(found.join("\n")).toMatch(/growing — title/);
    expect(found.join("\n")).not.toMatch(/ZKAS|GET|api/);
  });
});

// Owner, 1.0.53 desktop: "too much space" between the live view and the figures. "Full view"
// had a band of its own under the frame (~56 px of empty dark box); it sits in the heading now,
// beside the status pill, and the live box ends where the frame ends.
describe("the live view's Full view link", () => {
  it("is in the page heading, and nothing of the app sits under the frame", async () => {
    mount("/explore");
    await screen.findByRole("tablist");
    await settle();
    const side = document.querySelector(".control-heading .control-heading-side");
    expect(side).not.toBeNull();
    const full = side!.querySelector("a.explorer-live-full") as HTMLAnchorElement | null;
    expect(full?.textContent).toBe("Full view ↗");
    expect(full?.getAttribute("href")).toBe("https://explorer.zkas.info/live");
    expect(full?.getAttribute("target")).toBe("_blank");
    expect(side!.querySelector(".status-pill")).not.toBeNull();
    const hero = document.querySelector("section.explorer-live-hero")!;
    expect(hero.querySelector("a.explorer-live-full")).toBeNull();
    expect([...hero.children].map((c) => c.className)).toEqual([expect.stringContaining("explorer-live-box")]);
  });
});
