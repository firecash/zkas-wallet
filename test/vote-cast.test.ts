import { describe, it, expect, vi, beforeEach } from "vitest";

// What the device remembers about its ballots decides whether a coin can end up in two
// ballots (the count keeps only the first) and whether a lost answer turns into a lost vote.
// The engine, the signer and the relay are stand-ins; the record logic is the real one.

const COINS: Record<number, bigint> = { 1: 500n, 2: 400n, 3: 300n, 4: 200n, 5: 100n, 6: 50n, 7: 40n, 8: 30n, 9: 20n };
let browser = true;
const ballot = vi.fn(async (_s: string, _p: string, choice: number, positions: number[]) => ({
  poll_id: "p1",
  choice,
  weight_sompi: positions.reduce((s, p) => s + COINS[p], 0n).toString(),
  ballot_hex: `b${choice}:${positions.join(",")}`,
}));
const selfPost = vi.fn(async (_s: string, _p: string, ballotHex: string, _voted: number[]) => ({ txid: `self-${ballotHex}`, fee_sompi: 1 }));
vi.mock("../src/webengine", async (orig) => {
  const actual = await orig<typeof import("../src/webengine")>();
  return {
    ...actual,
    browserModeChosen: () => browser,
    // Groups of up to 4 of the coins not excluded, largest first, as the engine groups them.
    browserVoteWeight: async (_p: string, exclude: number[]) => {
      const free = Object.keys(COINS).map(Number).filter((p) => !exclude.includes(p));
      const groups = [];
      for (let i = 0; i < free.length; i += 4) {
        const positions = free.slice(i, i + 4);
        groups.push({ positions, weight_sompi: positions.reduce((s, p) => s + COINS[p], 0n).toString() });
      }
      return { poll_id: "p1", weight_sompi: "1640", notes: 9, groups };
    },
    browserBallot: (...a: [string, string, number, number[]]) => ballot(...a),
    browserPostBallot: (...a: [string, string, string, number[]]) => selfPost(...a),
  };
});
vi.mock("../src/signer", async (orig) => {
  const actual = await orig<typeof import("../src/signer")>();
  return {
    ...actual,
    pollInfo: async () => ({ id: "p1", title: "t", choices: ["yes", "no"], text_hash: "", snapshot_block: "", snapshot_daa: 1000, open_daa: 0, close_daa: 9e9, min_weight_sompi: "0", mainnet: true }),
  };
});
vi.mock("../src/lib/privacy", async (orig) => {
  const actual = await orig<typeof import("../src/lib/privacy")>();
  return { ...actual, onionBase: () => null, clearnetAllowed: () => true, isOnionHost: () => false };
});
const voteWeight = vi.fn();
vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return { ...actual, api: { ...actual.api, voteWeight: (...a: unknown[]) => voteWeight(...a) } };
});

import "../src/i18n";
import { castRecord, castVote, NotPosted, planVote, standing } from "../src/vote";
import type { PollInfo } from "../src/signer";

const ADDR = "zkas:test";
const POLL = { id: "p1", choices: ["yes", "no"], mainnet: true } as PollInfo;
type Answer = { status: number; body: unknown } | "lost";
let answers: Answer[] = [];
const relayed: string[] = [];

beforeEach(() => {
  localStorage.clear();
  browser = true;
  answers = [];
  relayed.length = 0;
  ballot.mockClear();
  selfPost.mockClear();
  globalThis.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    relayed.push((JSON.parse(String(init?.body)) as { ballot_hex: string }).ballot_hex);
    const a = answers.shift() ?? { status: 200, body: { txid: `tx${relayed.length}` } };
    if (a === "lost") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as typeof fetch;
});

const vote = async (choice: number, relay = true, max = 8) => castVote("seed", "mainnet", ADDR, "00", relay, await planVote(ADDR, POLL, "00", choice, max));

describe("casting a vote", () => {
  it("casts exactly the plan the user confirmed", async () => {
    const plan = await planVote(ADDR, POLL, "00", 0, 2);
    expect(plan.groups.map((g) => g.positions)).toEqual([[1, 2, 3, 4], [5, 6, 7, 8]]);
    expect(plan.weightSompi).toBe(1640n - 20n);
    expect(plan.remaining).toBe(1);
    const r = await castVote("seed", "mainnet", ADDR, "00", true, plan);
    expect(r).toMatchObject({ posted: 2, weightSompi: 1620n, remaining: 1 });
    const s = await standing(ADDR, POLL, "00");
    expect([s.freeBallots, s.freeSompi]).toEqual([1, 20n]);
  });

  it("keeps a ballot whose answer was lost, keeps its coins out of other ballots, and hands the same ballot in again", async () => {
    answers = ["lost"];
    await expect(vote(0, true, 1)).rejects.toBeInstanceOf(NotPosted);
    const [entry] = castRecord(ADDR, "p1");
    expect(entry).toMatchObject({ positions: [1, 2, 3, 4], choice: 0, handed: true, ballot_hex: "b0:1,2,3,4" });
    const s = await standing(ADDR, POLL, "00");
    expect(s.unsettled).toHaveLength(1);
    expect(s.freeSompi).toBe(240n);

    // Voting the other choice leaves those coins alone and the possibly posted ballot in place.
    const other = await planVote(ADDR, POLL, "00", 1);
    expect(other.groups.map((g) => g.positions)).toEqual([[5, 6, 7, 8], [9]]);
    expect(castRecord(ADDR, "p1")).toHaveLength(1);

    // Voting the same choice again sends the same ballot, not a new proof; the relay answers
    // with the carrier that already brought it.
    answers = [{ status: 200, body: { txid: "tx-first", already_posted: true } }];
    const r = await vote(0, true, 1);
    expect(r.posted).toBe(1);
    expect(ballot).toHaveBeenCalledTimes(1);
    expect(relayed).toEqual(["b0:1,2,3,4", "b0:1,2,3,4"]);
    expect(castRecord(ADDR, "p1")[0]).toEqual({ positions: [1, 2, 3, 4], choice: 0, weight_sompi: "1400", txid: "tx-first" });
  });

  it("treats a refusal the relay gave itself as not posted", async () => {
    answers = [{ status: 409, body: { error: "the poll is not open", code: "not_open" } }];
    await expect(vote(0, true, 1)).rejects.toBeInstanceOf(NotPosted);
    const [entry] = castRecord(ADDR, "p1");
    expect(entry.handed).toBeUndefined();
    expect(entry.ballot_hex).toBe("b0:1,2,3,4");
    // Never handed, so another choice may drop it.
    await planVote(ADDR, POLL, "00", 1);
    expect((await standing(ADDR, POLL, "00")).unsettled).toHaveLength(0);
  });

  it("treats a server error as possibly posted", async () => {
    answers = [{ status: 502, body: { error: "the ballot was not posted: submit_transaction did not answer" } }];
    await expect(vote(0, true, 1)).rejects.toBeInstanceOf(NotPosted);
    expect(castRecord(ADDR, "p1")[0].handed).toBe(true);
  });

  it("drops a ballot the relay found invalid, so the next press proves a new one", async () => {
    answers = [{ status: 400, body: { error: "invalid ballot" } }];
    await expect(vote(0, true, 1)).rejects.toBeInstanceOf(NotPosted);
    expect(castRecord(ADDR, "p1")).toEqual([]);
    await vote(0, true, 1);
    expect(ballot).toHaveBeenCalledTimes(2);
  });

  it("records coins that voted in another ballot", async () => {
    answers = [{ status: 409, body: { error: "a note of this ballot has already voted in another ballot", code: "already_voted" } }];
    const r = await vote(0, true, 1);
    expect(r).toMatchObject({ posted: 0, alreadyVoted: 1 });
    expect(castRecord(ADDR, "p1")[0]).toMatchObject({ elsewhere: true });
    expect(castRecord(ADDR, "p1")[0].ballot_hex).toBeUndefined();
  });

  it("reports the ballots already posted when a later one cannot be proven", async () => {
    ballot.mockImplementationOnce(ballot.getMockImplementation()!).mockRejectedValueOnce(new Error("proving failed"));
    const r = await vote(0, true, 2);
    expect(r).toMatchObject({ posted: 1, remaining: 2, stopped: "proving failed" });
  });

  it("refuses a ballot whose weight differs from the confirmed amount", async () => {
    ballot.mockResolvedValueOnce({ poll_id: "p1", choice: 0, weight_sompi: "1", ballot_hex: "x" });
    await expect(vote(0, true, 1)).rejects.toThrow(/differs from the amount you confirmed/);
    expect(relayed).toEqual([]);
  });

  it("pays a self-posted ballot only from coins that have voted, this ballot's included", async () => {
    await vote(0, false, 1);
    await vote(0, false, 1);
    expect(selfPost.mock.calls.map((c) => c[3])).toEqual([[1, 2, 3, 4], [1, 2, 3, 4, 5, 6, 7, 8]]);
  });

  it("names a wallet service that predates voting", async () => {
    browser = false;
    voteWeight.mockRejectedValueOnce(Object.assign(new Error("404 Not Found"), { httpStatus: 404 }));
    await expect(standing(ADDR, POLL, "00")).rejects.toThrow("Your wallet service does not support voting yet.");
    // A 404 walletd explains is its own refusal, passed on as it is.
    voteWeight.mockRejectedValueOnce(Object.assign(new Error("no wallet loaded for this token"), { httpStatus: 404, walletdError: true }));
    await expect(standing(ADDR, POLL, "00")).rejects.toThrow("no wallet loaded for this token");
  });
});
