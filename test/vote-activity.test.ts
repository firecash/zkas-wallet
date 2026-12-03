import { beforeEach, describe, expect, it } from "vitest";
import { choicesVoted, foldVoteRows, pollByPrefix, rememberTitles, voteOf } from "../src/voteActivity";
import type { ChainHistoryRow } from "../src/api";

const P1 = "aa".repeat(32);
const P2 = "bb".repeat(32);
const row = (txid: string, ts: number, extra: Partial<ChainHistoryRow> = {}): ChainHistoryRow => ({
  kind: "sent",
  txid,
  daaScore: ts / 1000,
  timestamp: ts,
  amountSompi: 0,
  amountZkas: 0,
  feeSompi: 1000,
  ...extra,
});
const vote = (txid: string, ts: number, kind: string, poll: string) => {
  const r = row(txid, ts, { vote: { kind, poll } });
  const v = voteOf(r)!;
  return { ...r, voteAction: v.action, votePoll: v.poll };
};

describe("vote activity", () => {
  beforeEach(() => localStorage.clear());

  it("reads the engine's vote field, and the memo text from an older engine", () => {
    expect(voteOf(row("a", 1, { vote: { kind: "ballot", poll: P1.slice(0, 16) } }))).toEqual({ action: "ballot", poll: P1.slice(0, 16) });
    expect(voteOf(row("a", 1, { vote: { kind: "nonsense", poll: P1.slice(0, 16) } }))).toBeNull();
    expect(voteOf(row("a", 1, { memo: "ZKV1\u0000\u0001\u0002binary" }))).toEqual({ action: "ballot" });
    expect(voteOf(row("a", 1, { memo: "ZKV1 thanks for the coffee" }))).toBeNull();
    expect(voteOf({ ...row("a", 1, { vote: { kind: "ballot", poll: P1.slice(0, 16) } }), kind: "received" })).toBeNull();
  });

  it("folds one vote's ballots into one row, and keeps polls, actions and gaps apart", () => {
    const H = 3_600_000;
    const rows = [
      vote("b4", 10 * H, "ballot", P1.slice(0, 16)),
      vote("b3", 10 * H - 60_000, "ballot", P1.slice(0, 16)),
      vote("b2", 10 * H - 120_000, "ballot", P1.slice(0, 16)),
      vote("r1", 9 * H, "registration", P2.slice(0, 16)),
      vote("q1", 8 * H, "ballot", P2.slice(0, 16)),
      row("pay", 7 * H),
      vote("q0", 7 * H - 1000, "ballot", P2.slice(0, 16)),
      vote("old", 1 * H, "ballot", P2.slice(0, 16)),
    ];
    const out = foldVoteRows(rows);
    expect(out.map((r) => r.txid)).toEqual(["b4", "r1", "q1", "pay", "q0", "old"]);
    expect(out[0].voteTxids).toEqual(["b4", "b3", "b2"]);
    expect(out[0].feeSompi).toBe(3000);
    expect(out[2].voteTxids).toEqual(["q1"]);
    expect(out[3].voteTxids).toBeUndefined();
    // Without a poll prefix (an older engine) nothing is folded: two polls could look alike.
    const bare = foldVoteRows([{ ...row("x", 2), voteAction: "ballot" as const }, { ...row("y", 1), voteAction: "ballot" as const }]);
    expect(bare.map((r) => r.txid)).toEqual(["x", "y"]);
  });

  it("names a poll by its prefix and the choice this wallet voted", () => {
    rememberTitles([{ id: P1, info: { title: "Should ZKAS add offline payments?", choices: ["Yes", "No"] } }]);
    expect(pollByPrefix(P1.slice(0, 16))).toEqual({ id: P1, title: "Should ZKAS add offline payments?", choices: ["Yes", "No"] });
    expect(pollByPrefix(P2.slice(0, 16))).toBeNull();
    expect(pollByPrefix(undefined)).toBeNull();
    localStorage.setItem(`vote:${P1}:zkas:me`, JSON.stringify([{ positions: [1], choice: 1, weight_sompi: "5", txid: "t" }, { positions: [2], choice: 0, weight_sompi: "5", replaced: true, txid: "u" }]));
    expect(choicesVoted("zkas:me", P1, ["Yes", "No"])).toEqual(["No"]);
    expect(choicesVoted("zkas:someone-else", P1, ["Yes", "No"])).toEqual([]);
    expect(choicesVoted(undefined, P1, null)).toEqual([]);
  });
});

describe("vote row fee", () => {
  it("is short in the row", async () => {
    const { shortFee } = await import("../src/voteActivity");
    expect(shortFee(21_422_600)).toBe("0.2142");
    expect(shortFee(100_000_000)).toBe("1");
    expect(shortFee(1_855_400)).toBe("0.0186");
    expect(shortFee(5)).toBe("<0.0001");
    expect(shortFee(0)).toBe("0");
  });
});
