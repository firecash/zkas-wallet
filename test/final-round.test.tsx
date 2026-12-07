// Final speed round: kept tab screens, the eye in the tap's frame, vote rows that follow the
// ballot record.
import { useEffect, useState } from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { KeptScreens, keptScreen } from "../src/keptScreens";
import { HistoryList, type HistoryFormat, type HistoryListRow } from "../src/HistoryList";
import { MASK, setBalancesHidden } from "../src/hidebal";
import { bumpVoteRecordRev } from "../src/voteRev";
import { saveStatusCache, type Status } from "../src/api";

describe("kept tab screens", () => {
  it("maps routes to the three kept screens", () => {
    expect(keptScreen("/")).toBe("wallet");
    expect(keptScreen("/settings")).toBe("wallet");
    expect(keptScreen("/explore/block/abc")).toBe("explore");
    expect(keptScreen("/services")).toBe("services");
    expect(keptScreen("/vote")).toBeNull();
  });

  it("keeps the wallet's state, stops its timers while hidden and hands it the location it was shown at", () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    let go: (p: string) => void = () => {};
    function Wallet() {
      const [n, setN] = useState(0);
      const where = useLocation().pathname;
      seen.push(where);
      useEffect(() => {
        const id = setInterval(() => setN((x) => x + 1), 1000);
        return () => clearInterval(id);
      }, []);
      return <p data-testid="wallet">ticks {n}</p>;
    }
    function Shell() {
      go = useNavigate();
      return <KeptScreens />;
    }
    function Root() {
      return <Outlet />;
    }
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route element={<Root />}>
            <Route element={<Shell />}>
              <Route path="/" element={<Wallet />} />
              <Route path="/explore" element={<p>explore</p>} />
              <Route path="/vote" element={<p>vote</p>} />
            </Route>
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    act(() => void vi.advanceTimersByTime(3000));
    expect(screen.getByTestId("wallet").textContent).toBe("ticks 3");
    const node = screen.getByTestId("wallet");
    act(() => go("/explore"));
    // Hidden, not unmounted; its interval is cleared.
    expect(node.isConnected).toBe(true);
    act(() => void vi.advanceTimersByTime(5000));
    act(() => go("/vote"));
    act(() => go("/"));
    // The same DOM node, the same state: no remount, and no ticks counted while away.
    expect(screen.getByTestId("wallet")).toBe(node);
    expect(node.textContent).toBe("ticks 3");
    expect(seen.every((p) => p === "/")).toBe(true);
    act(() => void vi.advanceTimersByTime(1000));
    expect(node.textContent).toBe("ticks 4");
    vi.useRealTimers();
  });
});

const FMT: HistoryFormat = {
  confBadge: () => "",
  fmtClock: (ms) => new Date(ms).toISOString().slice(11, 16),
  dayLabel: (d) => (d === null ? "undated" : new Date(d).toISOString().slice(0, 10)),
  localTxToRow: () => ({}) as never,
};
const LOOKUPS = { name: (_a: string | null | undefined, f: string) => f, label: () => "a label" };
const POLL = "ab".repeat(32);
const ADDRESS = "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll";
const TXID = "cd".repeat(32);

describe("History rows", () => {
  afterEach(() => {
    act(() => setBalancesHidden(false));
    localStorage.clear();
  });

  it("the eye marks the page in the same call, and masked rows hold no figure", () => {
    const now = Date.now();
    const list: HistoryListRow[] = [{ t: "chain", ts: now, daaScore: 1, row: { kind: "received", txid: TXID, daaScore: 1, timestamp: now, amountSompi: 123e8, amountZkas: 123, feeSompi: 0, memo: "rent" } as never }];
    const { container, rerender } = render(<HistoryList rows={list} limit={50} resetKey="" foldVotes hide={false} price={null} justSent={null} lookups={LOOKUPS} fmt={FMT} onOpen={() => {}} />);
    expect(container.textContent).toContain("123");
    expect(container.querySelector(".hb-real")).not.toBeNull();
    setBalancesHidden(true);
    expect(document.documentElement.hasAttribute("data-hide-bal")).toBe(true);
    act(() => rerender(<HistoryList rows={list} limit={50} resetKey="" foldVotes hide price={null} justSent={null} lookups={LOOKUPS} fmt={FMT} onOpen={() => {}} />));
    expect(container.querySelector(".txrow-amt")?.textContent).toBe(MASK);
    expect(container.textContent).not.toContain("123");
    expect(container.textContent).not.toContain("rent");
    expect(container.textContent).not.toContain("a label");
    expect(container.querySelector(".hb-real")).toBeNull();
    setBalancesHidden(false);
    expect(document.documentElement.hasAttribute("data-hide-bal")).toBe(false);
  });

  it("a memoised vote row names the new choice when the ballot record changes under it", () => {
    saveStatusCache({ has_wallet: true, address: ADDRESS, network: "mainnet", synced: true, balance_fc: "1", spendable_fc: "1", balance_sompi: "100000000", note_count: 1 } as unknown as Status);
    localStorage.setItem("vote_titles", JSON.stringify({ [POLL]: { t: "Fund the audit?", c: ["Yes", "No"] } }));
    const record = (choice: number) => localStorage.setItem(`vote:${POLL}:${ADDRESS}`, JSON.stringify([{ choice, positions: [], txid: TXID }]));
    record(0);
    const now = Date.now();
    const list: HistoryListRow[] = [{ t: "chain", ts: now, daaScore: 1, row: { kind: "sent", txid: TXID, daaScore: 1, timestamp: now, amountSompi: 0, amountZkas: 0, feeSompi: 2e4, voteAction: "ballot", votePoll: POLL.slice(0, 16) } as never }];
    const { container } = render(<HistoryList rows={list} limit={50} resetKey="" foldVotes={false} hide={false} price={null} justSent={null} lookups={LOOKUPS} fmt={FMT} onOpen={() => {}} />);
    expect(container.querySelector(".txrow-vote-head")?.textContent).toContain("Yes");
    record(1);
    act(() => bumpVoteRecordRev());
    expect(container.querySelector(".txrow-vote-head")?.textContent).toContain("No");
  });
});
