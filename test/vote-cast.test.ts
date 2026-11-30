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
const selfPost = vi.fn(async (_s: string, _p: string, ballotHex: string, voted: number[]): Promise<{ txid: string; fee_sompi: number; positions: number[]; lost?: boolean }> => ({
  txid: `self-${ballotHex}`,
  fee_sompi: 1,
  positions: [voted[0]],
}));
// Whether the coin that paid an earlier carrier is back in the wallet (the carrier was never mined).
let feeCoinBack = false;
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
    browserUnspent: async () => feeCoinBack,
  };
});
vi.mock("../src/signer", async (orig) => {
  const actual = await orig<typeof import("../src/signer")>();
  return {
    ...actual,
    pollInfo: async () => ({ id: "p1", title: "t", choices: ["yes", "no"], text_hash: "", snapshot_block: "", snapshot_daa: 1000, open_daa: 0, close_daa: 9e9, min_weight_sompi: "0", mainnet: true }),
    fvkHex: async () => "fvk",
    signBallot: async () => ({ sigs: [{ index: 0, sig: "bs" }], weightSompi: prepared }),
    verifyAndSignPayment: (...a: unknown[]) => verifyPayment(...a),
  };
});
vi.mock("../src/lib/privacy", async (orig) => {
  const actual = await orig<typeof import("../src/lib/privacy")>();
  return { ...actual, onionBase: () => null, clearnetAllowed: () => true, isOnionHost: () => false };
});
const voteWeight = vi.fn();
// A wallet service: what it prepared last (its weight), the carriers it was asked for, the submits.
let prepared = 0n;
const voteCarrier = vi.fn(async (..._a: unknown[]) => ({ session: "s1", bundle_hex: "bb", disclosure: [], spend_auth: [], fee_sompi_exact: "21000000", to: "zkas:box", positions: [9] }));
const submit = vi.fn(async (..._a: unknown[]): Promise<{ txid: string }> => ({ txid: "carrier1" }));
const verifyPayment = vi.fn(async (..._a: unknown[]) => [{ index: 0, sig: "ps" }]);
vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      voteWeight: (...a: unknown[]) => voteWeight(...a),
      votePrepare: async (_f: string, _p: string, choice: number, positions: number[]) => {
        prepared = positions.reduce((t, x) => t + COINS[x], 0n);
        return { session: "v1", poll_id: "p1", choice, weight_sompi: prepared.toString(), notes: positions.length, spent_since_snapshot: false, bundle_hex: `u${choice}:${positions.join(",")}`, spend_auth: [] };
      },
      voteFinish: async () => ({ poll_id: "p1", choice: 0, weight_sompi: prepared.toString(), ballot_hex: "ballot-bytes" }),
      voteCarrier: (...a: unknown[]) => voteCarrier(...a),
      submit: (...a: unknown[]) => submit(...a),
    },
  };
});

import "../src/i18n";
import { castRecord, castVote, NotPosted, planVote, settleRecord, standing } from "../src/vote";
import type { PollInfo } from "../src/signer";

const ADDR = "zkas:test";
const POLL = { id: "p1", choices: ["yes", "no"], mainnet: true } as PollInfo;
type Answer = { status: number; body: unknown } | "lost";
let answers: Answer[] = [];
const relayed: string[] = [];
let counted: string[] = [];

beforeEach(() => {
  localStorage.clear();
  browser = true;
  feeCoinBack = false;
  answers = [];
  counted = [];
  relayed.length = 0;
  ballot.mockClear();
  selfPost.mockClear();
  globalThis.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    // GET /polls/:id, the count: `counted` lists the carriers it has seen.
    if (!init?.body) return new Response(JSON.stringify({ ballots: counted.map((txid) => ({ txid, counted: true })) }), { status: 200 });
    relayed.push((JSON.parse(String(init?.body)) as { ballot_hex: string }).ballot_hex);
    const a = answers.shift() ?? { status: 200, body: { txid: `tx${relayed.length}` } };
    if (a === "lost") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as typeof fetch;
});

/** What a vote service that relays nothing answers for a ballot its count has not seen. */
const NO_RELAY: Answer = { status: 404, body: { error: "this service does not relay ballots", code: "no_relay" } };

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
    expect(castRecord(ADDR, "p1")[0]).toMatchObject({ positions: [1, 2, 3, 4], choice: 0, weight_sompi: "1400", txid: "tx-first" });
    expect(castRecord(ADDR, "p1")[0].handed).toBeUndefined();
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

  it("treats a failure the relay marks as not posted as not posted", async () => {
    answers = [{ status: 503, body: { error: "the relay is busy checking other ballots; retry in a moment", code: "not_posted" } }];
    await expect(vote(0, true, 1)).rejects.toBeInstanceOf(NotPosted);
    const [entry] = castRecord(ADDR, "p1");
    expect(entry.handed).toBeUndefined();
    expect(entry.ballot_hex).toBe("b0:1,2,3,4");
    // Nothing went out, so the coins are free for the other choice.
    expect((await planVote(ADDR, POLL, "00", 1)).groups[0].positions).toEqual([1, 2, 3, 4]);
  });

  it("sets aside only the coin that voted in another ballot, and votes the rest of its group", async () => {
    const refused = { status: 409, body: { error: "a note of this ballot has already voted in another ballot", code: "already_voted" } };
    // The group of four is refused; alone, coin 2 is refused and coins 1, 3 and 4 are posted.
    answers = [refused, { status: 200, body: { txid: "t1" } }, refused];
    const r = await vote(0, true, 1);
    expect(relayed).toEqual(["b0:1,2,3,4", "b0:1", "b0:2", "b0:3", "b0:4"]);
    expect(r).toMatchObject({ posted: 3, weightSompi: 1000n, alreadyVoted: 1 });
    const record = castRecord(ADDR, "p1");
    expect(record.filter((b) => b.elsewhere).map((b) => b.positions)).toEqual([[2]]);
    expect(record.filter((b) => b.txid).map((b) => b.positions)).toEqual([[1], [3], [4]]);
    // Coin 2 is not offered again; the rest of the wallet is.
    expect((await planVote(ADDR, POLL, "00", 0)).groups.map((g) => g.positions)).toEqual([[5, 6, 7, 8], [9]]);
  });

  it("goes on to the other ballots when the service's snapshot has a coin as spent", async () => {
    const spent = { status: 409, body: { error: "a note of this ballot was already spent at the snapshot", code: "spent_at_snapshot" } };
    // Group 1-4 refused; alone, coin 1 is refused, 2-4 are posted; then group 5-8 is posted.
    answers = [spent, spent];
    const r = await vote(0, true, 2);
    expect(r).toMatchObject({ posted: 4, alreadyVoted: 0, stopped: "a note of this ballot was already spent at the snapshot" });
    expect(castRecord(ADDR, "p1").filter((b) => b.unusable).map((b) => b.positions)).toEqual([[1]]);
    const s = await standing(ADDR, POLL, "00");
    expect(s.cast.every((b) => !b.unusable)).toBe(true);
    expect((await planVote(ADDR, POLL, "00", 0)).groups.map((g) => g.positions)).toEqual([[9]]);
  });

  it("drops its copy of a ballot once the count has seen it, and offers one the count never saw again", async () => {
    await vote(0, true, 2);
    const [a, b] = castRecord(ADDR, "p1");
    expect([a.txid, b.txid, a.ballot_hex, b.ballot_hex]).toEqual(["tx1", "tx2", "b0:1,2,3,4", "b0:5,6,7,8"]);
    const soon = a.posted_at! + 60_000;
    const late = a.posted_at! + 46 * 60_000;
    // Not long enough ago, or a count that is behind: nothing is concluded.
    expect(settleRecord(ADDR, "p1", new Map(), true, soon)).toBe(false);
    expect(settleRecord(ADDR, "p1", new Map(), false, late)).toBe(false);
    // The count saw tx1 and, long after, still not tx2.
    expect(settleRecord(ADDR, "p1", new Map([["tx1", {}]]), true, late)).toBe(true);
    const [seen, missing] = castRecord(ADDR, "p1");
    expect(seen).toEqual({ positions: [1, 2, 3, 4], choice: 0, weight_sompi: "1400", txid: "tx1" });
    expect(missing).toMatchObject({ handed: true, ballot_hex: "b0:5,6,7,8" });
    expect(missing.txid).toBeUndefined();
    expect((await standing(ADDR, POLL, "00")).unsettled).toHaveLength(1);
    // Voting that choice again hands the same ballot in again; its coins stayed out of other ballots.
    ballot.mockClear();
    const r = await vote(0, true, 1);
    expect(r.posted).toBe(1);
    expect(ballot).not.toHaveBeenCalled();
    expect(relayed[relayed.length - 1]).toBe("b0:5,6,7,8");
  });

  it("does not pay for a second carrier while its own earlier one may still be on its way", async () => {
    selfPost.mockResolvedValueOnce({ txid: "c1", fee_sompi: 1, positions: [4], lost: true });
    await expect(vote(0, false, 1)).rejects.toThrow(/not known whether it went out/);
    expect(castRecord(ADDR, "p1")[0]).toMatchObject({ handed: true, carrier: { txid: "c1", positions: [4] } });
    // Its coin is still held back and the count has not seen the ballot (a service that does
    // not relay refuses a ballot it has not seen): wait.
    answers = [NO_RELAY];
    await expect(vote(0, false, 1)).rejects.toThrow(/may still be on its way/);
    expect(selfPost).toHaveBeenCalledTimes(1);
    // The count has seen it: done, at no further cost.
    counted = ["c1"];
    expect(await vote(0, false, 1)).toMatchObject({ posted: 1 });
    expect(selfPost).toHaveBeenCalledTimes(1);
    expect(castRecord(ADDR, "p1")[0]).toMatchObject({ txid: "c1" });
  });

  it("pays again when its earlier carrier was never mined and the coin came back", async () => {
    selfPost.mockResolvedValueOnce({ txid: "c1", fee_sompi: 1, positions: [4], lost: true });
    await expect(vote(0, false, 1)).rejects.toBeInstanceOf(NotPosted);
    feeCoinBack = true;
    answers = [NO_RELAY];
    expect(await vote(0, false, 1)).toMatchObject({ posted: 1 });
    expect(selfPost).toHaveBeenCalledTimes(2);
    expect(castRecord(ADDR, "p1")[0]).toMatchObject({ txid: "self-b0:1,2,3,4", carrier: { txid: "self-b0:1,2,3,4" } });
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

  it("with a wallet service and no relay the wallet posts its own ballot: the service prepares the carrier, this device signs it as a payment of nothing", async () => {
    browser = false;
    voteWeight.mockImplementation(async (_p: string, exclude: number[]) => {
      const free = Object.keys(COINS).map(Number).filter((x) => !exclude.includes(x));
      const groups = [];
      for (let i = 0; i < free.length; i += 4) groups.push({ positions: free.slice(i, i + 4), weight_sompi: free.slice(i, i + 4).reduce((t, x) => t + COINS[x], 0n).toString() });
      return { poll_id: "p1", weight_sompi: "1640", notes: 9, groups };
    });
    const r = await vote(0, false, 1);
    expect(r.posted).toBe(1);
    // The fee coin is never one that has yet to vote here.
    expect(voteCarrier).toHaveBeenCalledWith("fvk", "ballot", "p1", "ballot-bytes", [5, 6, 7, 8, 9]);
    // Checked on the device as a payment of 0 with a bounded fee, then submitted.
    expect(verifyPayment).toHaveBeenCalledWith("seed", "mainnet", "zkas:box", 0n, 100_000_000n, "bb", "[]", "[]");
    expect(submit).toHaveBeenCalledWith("s1", [{ index: 0, sig: "ps" }]);
    expect(castRecord(ADDR, "p1")[0].txid).toBe("carrier1");
    // A fee above what the wallet signs for a vote: nothing is signed, nothing is marked.
    localStorage.clear();
    verifyPayment.mockClear();
    voteCarrier.mockResolvedValueOnce({ session: "s2", bundle_hex: "bb", disclosure: [], spend_auth: [], fee_sompi_exact: "100000001", to: "zkas:box", positions: [9] });
    await expect(vote(0, false, 1)).rejects.toBeInstanceOf(NotPosted);
    expect(verifyPayment).not.toHaveBeenCalled();
    expect((await standing(ADDR, POLL, "00")).unsettled).toEqual([]);
    // A submit that got no answer: the ballot is kept as possibly on its way.
    localStorage.clear();
    submit.mockRejectedValueOnce(Object.assign(new Error("timeout"), { timedOut: true }));
    await expect(vote(0, false, 1)).rejects.toBeInstanceOf(NotPosted);
    // Its id is not known (it covers the signatures): the carrier is remembered by its coin.
    expect(castRecord(ADDR, "p1")[0].carrier).toMatchObject({ txid: "", positions: [9] });
    // On the next press the count is asked about the ballot itself; it has it, so nothing is paid again.
    submit.mockClear();
    answers = [{ status: 200, body: { txid: "onchain", already_posted: true } }];
    expect((await vote(0, false, 1)).posted).toBe(1);
    expect(submit).not.toHaveBeenCalled();
    expect(castRecord(ADDR, "p1")[0].txid).toBe("onchain");
    // The node refused the carrier: the wallet service says so, and nothing is kept as "on its way".
    localStorage.clear();
    submit.mockRejectedValueOnce(Object.assign(new Error("The node would not accept this payment"), { httpStatus: 502 }));
    await expect(vote(0, false, 1)).rejects.toBeInstanceOf(NotPosted);
    expect(castRecord(ADDR, "p1")[0].carrier).toBeUndefined();
    expect((await standing(ADDR, POLL, "00")).unsettled).toEqual([]);
    voteWeight.mockReset();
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
