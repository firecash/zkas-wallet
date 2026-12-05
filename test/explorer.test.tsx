import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { blockdag } = vi.hoisted(() => ({
  blockdag: vi.fn(async () => ({
    networkName: "mainnet", blockCount: "10", headerCount: "10", tipHashes: [], difficulty: 2.98e16,
    pastMedianTime: "0", virtualParentHashes: [], pruningPointHash: [], virtualDaaScore: "11416891", sink: "00",
  })),
}));

const now = Date.now();
const hex = (c: string) => c.repeat(64);
vi.mock("../src/api/explorer", () => ({
  explorerApi: {
    blockdag,
    halving: vi.fn(async () => ({ nextHalvingTimestamp: Math.floor(now / 1000) + 4 * 86400, nextHalvingDate: "in ~4 days", nextHalvingAmount: 21.21 })),
    blockReward: vi.fn(async () => ({ blockreward: 22.47460615 })),
    pulse: vi.fn(async () => ({ blocks15m: 900, bps15m: 1, averageBlockTime15m: 0.99, transactions15m: 1, transactions1h: 1, workWindowSeconds: 3600, workBinSeconds: 60, workDifficultyBins: [], workHashrateBins: [], timestamp: 0 })),
    recentBlocks: vi.fn(async () => [
      { block_hash: hex("b"), difficulty: 1, daaScore: "2", blueScore: "2", timestamp: String(now), txCount: 2, txs: [
        { txId: hex("1"), outputs: [["2247460615", "shielded"]] },
        { txId: hex("2"), outputs: [["2", "shielded"]] },
      ] },
      // The same payment seen again in a merging block counts once.
      { block_hash: hex("c"), difficulty: 1, daaScore: "1", blueScore: "1", timestamp: String(now - 1000), txCount: 2, txs: [
        { txId: hex("3"), outputs: [["2247460615", "shielded"]] },
        { txId: hex("2"), outputs: [["2", "shielded"]] },
      ] },
    ]),
    transaction: vi.fn(),
    block: vi.fn(),
  },
}));

import { Explorer } from "../src/pages/Explorer";

afterEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

function mount() {
  return render(
    <MemoryRouter initialEntries={["/explore"]}>
      <Routes><Route path="/explore" element={<Explorer />} /></Routes>
    </MemoryRouter>,
  );
}

describe("explorer dashboard", () => {
  it("refreshes once on mount without entering a request loop", async () => {
    mount();
    await waitFor(() => expect(screen.getByText("Live")).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(blockdag).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });

  it("shows the explorer's four numbers in plain words", async () => {
    mount();
    await screen.findByText("Blocks so far");
    expect(screen.getByRole("heading", { level: 1, name: "Network" })).toBeInTheDocument();
    expect(screen.getByText("11,416,891")).toBeInTheDocument();
    expect(screen.getByText("0.99 s")).toBeInTheDocument();
    expect(screen.getByText("59.6 PH/s")).toBeInTheDocument();
    expect(screen.getByText("22.47 ZKAS")).toBeInTheDocument();
    expect(screen.getByText("100% to the miner")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/DAA|Blue score|BlockDAG explorer|Mandatory privacy/i);
  });

  it("splits activity into sealed private payments and public block rewards, without tx counts", async () => {
    const user = userEvent.setup();
    mount();
    const tabs = await screen.findByRole("tablist", { name: "Recent activity" });
    const panel = () => screen.getByRole("tabpanel");
    expect(within(panel()).getAllByText("Private payment")).toHaveLength(1);
    expect(within(panel()).getByText("Amount and parties sealed")).toBeInTheDocument();
    await user.click(within(tabs).getByRole("tab", { name: "Block rewards" }));
    expect(within(panel()).getAllByText("22.47 ZKAS")).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/Payments: \d|\btx\b/);
  });

  it("links to the explorer's miners and nodes, and says when the reward next drops", async () => {
    mount();
    expect(await screen.findByRole("link", { name: /Miners/ })).toHaveAttribute("href", "https://explorer.zkas.info/analytics");
    expect(screen.getByRole("link", { name: /Nodes/ })).toHaveAttribute("href", "https://explorer.zkas.info/map");
    expect(screen.getByText("Next reward drop")).toBeInTheDocument();
    expect(screen.getByText(/in 4 days, to 21.21 ZKAS a block/)).toBeInTheDocument();
  });
});
