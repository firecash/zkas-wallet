import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, waitFor } from "@testing-library/react";

// What a vote row in History says, and its sheet: the weight voted, what the count made of it
// (counted, not yet, sealed, refused, replaced by a later vote), a vote service out of reach,
// and a vote and the later vote that replaced it kept as two rows.

vi.mock("../src/lib/privacy", async (orig) => ({ ...(await orig<typeof import("../src/lib/privacy")>()), onionBase: () => null, clearnetAllowed: () => true, isOnionHost: () => false }));

import { applyLanguage } from "../src/i18n";
import { VoteDetail, VoteRowContent, type VoteRow } from "../src/VoteActivityView";
import { foldVoteRows, rememberTitles } from "../src/voteActivity";

const ADDR = "zkas:me";
const POLL = "ab".repeat(32);
const row = (txid: string, ts = 1_000_000): VoteRow =>
  ({ kind: "sent", txid, timestamp: ts, daaScore: 1, amountZkas: 0, amountSompi: 0, feeSompi: 13_217_000, voteAction: "ballot", votePoll: POLL.slice(0, 16) }) as unknown as VoteRow;
const f = { time: "12:00", fee: "0.13", hidden: false };
let ballots: unknown[] | "down" = [];

beforeEach(() => {
  localStorage.clear();
  rememberTitles([{ id: POLL, info: { title: "Is ZKas cool?", choices: ["yes", "no"] } }]);
  ballots = [];
  globalThis.fetch = vi.fn(async () => {
    if (ballots === "down") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify({ ballots }), { status: 200 });
  }) as typeof fetch;
});
afterEach(async () => {
  cleanup();
  await applyLanguage("en");
});

const record = (entries: object[]) => localStorage.setItem(`vote:${POLL}:${ADDR}`, JSON.stringify(entries));
// The sheet draws in a portal on the page body.
const sheet = (r: VoteRow) => {
  render(<VoteDetail row={r} address={ADDR} f={f} onClose={() => undefined} onOpenPoll={() => undefined} copy={async () => true} />);
  return { container: document.body };
};

describe("a vote in History", () => {
  it("names the answer, the weight and that the count has it", async () => {
    record([{ positions: [1], choice: 0, weight_sompi: "10000000005", txid: "t1" }]);
    ballots = [{ txid: "t1", counted: true }];
    const { container } = sheet(row("t1"));
    expect(container.textContent).toContain("Voted · yes");
    expect(container.textContent).toContain("100.00000005 ZKAS");
    await waitFor(() => expect(container.textContent).toContain("Counted"));
  });

  it("says when the count has not seen it yet, and when the vote service cannot be reached", async () => {
    record([{ positions: [1], choice: 1, weight_sompi: "500", txid: "t2" }]);
    const { container } = sheet(row("t2"));
    expect(container.textContent).toContain("Checking the count");
    await waitFor(() => expect(container.textContent).toContain("Not counted yet"));
    cleanup();
    ballots = "down";
    const again = sheet(row("t2"));
    await waitFor(() => expect(again.container.textContent).toContain("could not be reached"));
  });

  it("says a sealed vote is sealed, in the row and in the sheet", async () => {
    record([{ positions: [1], choice: 0, weight_sompi: "500", txid: "t3", reveal_hex: "00" }]);
    ballots = [{ txid: "t3", counted: false, sealed: true }];
    const r = render(<VoteRowContent row={row("t3")} address={ADDR} f={f} />);
    expect(r.container.textContent).toMatch(/· sealed/);
    cleanup();
    const { container } = sheet(row("t3"));
    await waitFor(() => expect(container.textContent).toContain("Sealed until the poll closes"));
  });

  it("says a vote the count refused was not counted, in the reader's language", async () => {
    await applyLanguage("de");
    record([{ positions: [1], choice: 0, weight_sompi: "500", txid: "t4" }]);
    ballots = [{ txid: "t4", counted: false, reason: "spent at the snapshot" }];
    const { container } = sheet(row("t4"));
    await waitFor(() => expect(container.textContent).toContain("Nicht gezählt."));
  });

  it("keeps a vote and the later vote that replaced it apart, and says which was replaced", async () => {
    record([
      { positions: [1], choice: 0, weight_sompi: "500", txid: "old", replaced: true },
      { positions: [1], choice: 1, weight_sompi: "500", txid: "new" },
    ]);
    const rows = foldVoteRows([row("new", 2_000_000), row("old", 1_900_000)], ADDR);
    expect(rows).toHaveLength(2);
    const r = render(<VoteRowContent row={rows[1] as VoteRow} address={ADDR} f={f} />);
    expect(r.container.textContent).toContain("Voted · yes");
    expect(r.container.textContent).toMatch(/· replaced/);
    cleanup();
    const { container } = sheet(rows[1] as VoteRow);
    expect(container.textContent).toContain("Replaced by your later vote");
    // Parts of one vote still fold into one row.
    record([{ positions: [1], choice: 0, weight_sompi: "500", txid: "p1" }, { positions: [2], choice: 0, weight_sompi: "700", txid: "p2" }]);
    expect(foldVoteRows([row("p2", 2_000_000), row("p1", 1_990_000)], ADDR)).toHaveLength(1);
  });
});
