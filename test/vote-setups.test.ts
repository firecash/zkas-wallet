import { describe, it, expect, vi, beforeEach } from "vitest";

// Poll setups on the device: a sealed ballot travels with its reveal, which the relay keeps or this
// wallet publishes after the close; a poll that allows voting again takes the same coins for a new
// choice and the earlier ballot is marked replaced; a private (roll) poll runs only in this
// browser's engine; a roll registration is remembered so its coins are never registered twice.
// The engine, the signer and the vote service are stand-ins; the record logic is the real one.

const COINS: Record<number, bigint> = { 1: 500n, 2: 400n, 3: 300n, 4: 200n, 5: 100n };
let browser = true;
let info: Record<string, unknown> = {};
// What the engine says of each pool note of the wallet (null: an engine that does not say).
let poolNotes: { position: number; weight_sompi: string; standard: boolean }[] | null = null;
const ballot = vi.fn(async (_s: string, _p: string, choice: number, positions: number[]) => ({
  poll_id: "p1",
  choice,
  weight_sompi: positions.reduce((s, p) => s + COINS[p], 0n).toString(),
  ballot_hex: `b${choice}:${positions.join(",")}`,
  reveal_hex: info.sealed ? `r${choice}:${positions.join(",")}` : null,
}));
const selfPost = vi.fn(async (_s: string, _p: string, ballotHex: string, voted: number[]) => ({ txid: `self-${ballotHex}`, fee_sompi: 1, positions: [voted[0]] }));
const postReveals = vi.fn(async (_s: string, _p: string, reveals: string[]) => ({ txid: `rev-${reveals.length}`, fee_sompi: 1, positions: [1] }));
const register = vi.fn(async (_s: string, _r: string, positions: number[], _n: number, _registered: number[]) => ({
  txid: `reg-${positions.join(",")}`,
  fee_sompi: 1,
  positions: [9],
  weight_sompi: positions.reduce((s, p) => s + COINS[p], 0n).toString(),
}));
const groupsOf = (exclude: number[]) => {
  const free = Object.keys(COINS).map(Number).filter((p) => !exclude.includes(p));
  const groups = [];
  for (let i = 0; i < free.length; i += 4) {
    const positions = free.slice(i, i + 4);
    groups.push({ positions, weight_sompi: positions.reduce((s, p) => s + COINS[p], 0n).toString() });
  }
  return groups;
};
vi.mock("../src/webengine", async (orig) => {
  const actual = await orig<typeof import("../src/webengine")>();
  return {
    ...actual,
    browserModeChosen: () => browser,
    browserVoteWeight: async (_p: string, exclude: number[]) => ({ poll_id: "p1", weight_sompi: "1500", notes: 5, groups: groupsOf(exclude) }),
    browserPoolWeight: async (_s: string, _p: string, _r: string, exclude: number[]) => ({
      poll_id: "p1",
      weight_sompi: "1500",
      notes: 5,
      groups: groupsOf(exclude),
      ...(poolNotes ? { each: poolNotes.map((n) => ({ ...n, free: !exclude.includes(n.position) })) } : {}),
    }),
    browserBallot: (...a: [string, string, number, number[]]) => ballot(...a),
    browserPoolBallot: (s: string, p: string, _r: string, c: number, pos: number[]) => ballot(s, p, c, pos),
    browserPostBallot: (...a: [string, string, string, number[]]) => selfPost(...a),
    browserPostReveals: (...a: [string, string, string[]]) => postReveals(...a),
    browserRollWeight: async (r: string, exclude: number[]) => ({ roll_id: r === "bb" ? "r2" : "r1", weight_sompi: "1500", notes: 5, groups: groupsOf(exclude) }),
    browserRegister: (...a: [string, string, number[], number, number[]]) => register(...a),
    browserUnspent: async () => false,
  };
});
vi.mock("../src/signer", async (orig) => {
  const actual = await orig<typeof import("../src/signer")>();
  return {
    ...actual,
    pollTextHash: async (hex: string) => `h(${hex})`,
    fvkHex: async () => "fvk",
    voteAddress: async () => "va",
    // Standard sizes, as the signer splits them: here 1000 + 200 + 200 for 1400.
    registrationParts: async (v: string, n: number) => (n > 1 && v === "1400" ? ["1000", "200", "200"] : [v]),
    signRegistration: (...a: unknown[]) => signRegistration(...a),
    verifyAndSignPayment: async () => [{ index: 0, sig: "ps" }],
    pollInfo: async () => ({ id: "p1", title: "t", choices: ["yes", "no"], text_hash: "", snapshot_block: "", snapshot_daa: 1000, open_daa: 0, close_daa: 9e9, min_weight_sompi: "0", mainnet: true, ...info }),
    rollInfo: async () => ({ id: "r1", title: "roll", snapshot_daa: 1000, register_open: 1001, register_close: 2000, lock_until: 3000, has_lock: true, freeze_daa: 3000, mainnet: true }),
  };
});
// A wallet service: registrations it prepares, the carriers it is asked for.
const signRegistration = vi.fn(async (..._a: unknown[]) => ({ weightSompi: 1400n, sigs: [{ index: 0, sig: "rs" }] }));
const rollPrepare = vi.fn(async (_f: string, _r: string, positions: number[], _v: string, _parts: string[]) => ({ session: `rs-${positions.join(",")}`, roll_id: "r1", weight_sompi: "1400", bundle_hex: "rb", disclosure: [], spend_auth: [] }));
const voteCarrier = vi.fn(async (..._a: unknown[]) => ({ session: "c1", bundle_hex: "bb", disclosure: [], spend_auth: [], fee_sompi_exact: "13000000", to: "zkas:box", positions: [5] }));
vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      voteRollWeight: async (_r: string, exclude: number[]) => ({ roll_id: "r1", weight_sompi: "1500", notes: 5, groups: groupsOf(exclude) }),
      voteRollPrepare: (...a: [string, string, number[], string, string[]]) => rollPrepare(...a),
      voteRollFinish: async (session: string) => ({ roll_id: "r1", weight_sompi: "1400", registration_hex: `reg:${session}` }),
      voteCarrier: (...a: unknown[]) => voteCarrier(...a),
      submit: async () => ({ txid: "reg-carrier" }),
    },
  };
});
vi.mock("../src/lib/deviceseed", () => ({ resolveDeviceSeed: async () => "seed" }));
vi.mock("../src/lib/privacy", async (orig) => {
  const actual = await orig<typeof import("../src/lib/privacy")>();
  return { ...actual, onionBase: () => null, clearnetAllowed: () => true, isOnionHost: () => false };
});

import "../src/i18n";
import { reservations, reserveCoins, reservedPositions } from "../src/reserve";
import { setCountersHoldReveals, spreadReveals, addVoteCounter, checkCount, countDifference, removeVoteCounter, voteCounters, castRecord, castVote, standardCover, releaseRollCoins, chooseVoteService, chosenVoteService, voteServiceBase, forgetOpenedPoll, listPolls, openedPolls, openPoll, planVote, pollKeepsCoins, proposalText, ProposalMismatch, publishReveals, releasePollCoins, registerOnRoll, registrations, rollStanding, standing, unrevealed, type Roll } from "../src/vote";
import type { PollInfo } from "../src/signer";

const ADDR = "zkas:test";
const poll = () => ({ id: "p1", choices: ["yes", "no"], mainnet: true, ...info }) as PollInfo;
const bodies: Record<string, unknown>[] = [];
// Answers the vote service gives to the next POSTs (default: 200 with a txid).
let answers: { status: number; body: unknown }[] = [];

beforeEach(() => {
  localStorage.clear();
  browser = true;
  info = {};
  poolNotes = null;
  bodies.length = 0;
  answers = [];
  for (const f of [ballot, selfPost, postReveals, register]) f.mockClear();
  globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url).endsWith("/pool")) return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    if (!init?.body) return new Response(JSON.stringify({ ballots: [] }), { status: 200 });
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    const a = answers.shift();
    if (a) return new Response(JSON.stringify(a.body), { status: a.status });
    return new Response(JSON.stringify({ txid: `tx${bodies.length}`, held: 1 }), { status: 200 });
  }) as typeof fetch;
});

const vote = async (choice: number, relay = true) => castVote("seed", "mainnet", ADDR, "00", relay, await planVote(ADDR, poll(), "00", choice));

describe("sealed polls", () => {
  it("hands the relay each sealed ballot with its reveal, and then has nothing left to reveal", async () => {
    info = { sealed: true, reveal_until: 9e9 + 10 };
    await vote(1);
    expect(bodies).toEqual([
      { ballot_hex: "b1:1,2,3,4", reveal_hex: "r1:1,2,3,4" },
      { ballot_hex: "b1:5", reveal_hex: "r1:5" },
    ]);
    expect(castRecord(ADDR, "p1").every((b) => b.revealed)).toBe(true);
    expect(unrevealed(ADDR, "p1")).toEqual([]);
  });

  it("keeps the reveal of a ballot this browser posted itself, and publishes all of them in one payment", async () => {
    info = { sealed: true, reveal_until: 9e9 + 10 };
    await vote(0, false);
    expect(unrevealed(ADDR, "p1").map((b) => b.reveal_hex)).toEqual(["r0:1,2,3,4", "r0:5"]);
    expect(await publishReveals("seed", ADDR, "00")).toBe(2);
    expect(postReveals).toHaveBeenCalledWith("seed", "00", ["r0:1,2,3,4", "r0:5"]);
    expect(unrevealed(ADDR, "p1")).toEqual([]);
    expect(await publishReveals("seed", ADDR, "00")).toBe(0);
  });
});

describe("voting again", () => {
  it("a voter who keeps the reveal hands the relay nothing: the wallet posts and later reveals by itself", async () => {
    info = { sealed: true, reveal_until: 9e9 + 10 };
    const plan = await planVote(ADDR, poll(), "00", 1, 1);
    const r = await castVote("seed", "mainnet", ADDR, "00", true, plan, undefined, true);
    expect(r.posted).toBe(1);
    // Nothing went to the service; the ballot was paid for by this wallet.
    expect(bodies).toEqual([]);
    expect(selfPost).toHaveBeenCalledTimes(1);
    expect(unrevealed(ADDR, "p1").length).toBe(1);
  });

  it("a first-wins poll keeps voted coins out of another choice", async () => {
    await vote(0);
    const other = await planVote(ADDR, poll(), "00", 1);
    expect(other.groups).toEqual([]);
  });

  it("a poll that allows it takes the same coins for a new choice and marks the earlier ballots replaced", async () => {
    info = { revote: true };
    await vote(0);
    // The screen offers the choices only while something is free: after a vote everything still is.
    expect((await standing(ADDR, poll(), "00")).freeBallots).toBe(2);
    const again = await planVote(ADDR, poll(), "00", 1);
    expect(again.groups.map((g) => g.positions)).toEqual([[1, 2, 3, 4], [5]]);
    await castVote("seed", "mainnet", ADDR, "00", true, again);
    const record = castRecord(ADDR, "p1");
    expect(record.filter((b) => b.replaced).map((b) => b.choice)).toEqual([0, 0]);
    const s = await standing(ADDR, poll(), "00");
    expect(s.cast.map((b) => b.choice)).toEqual([1, 1]);
    // Nothing is left to vote for the new choice, and the old choice may take them back.
    expect((await planVote(ADDR, poll(), "00", 1)).groups).toEqual([]);
    expect((await planVote(ADDR, poll(), "00", 0)).groups.map((g) => g.positions)).toEqual([[1, 2, 3, 4], [5]]);
  });
});

describe("opening a poll by its id", () => {
  const id = "ab".repeat(32);
  it("keeps the id only if the service knows the poll and its definition has that id", async () => {
    info = { id };
    globalThis.fetch = vi.fn(async (url: unknown) => (String(url).endsWith(`/polls/${id}`) ? new Response(JSON.stringify({ id, poll_hex: "00", totals_sompi: ["0", "0"], tip_daa: 5 }), { status: 200 }) : String(url).endsWith("/polls") ? new Response("[]", { status: 200 }) : new Response("{}", { status: 404 }))) as typeof fetch;
    await expect(openPoll("zz")).rejects.toThrow();
    await expect(openPoll("cd".repeat(32))).rejects.toThrow();
    expect(openedPolls()).toEqual([]);
    await openPoll(id.toUpperCase());
    expect(openedPolls()).toEqual([id]);
    // It is shown with the list, marked as not listed.
    const polls = await listPolls();
    expect(polls.map((p) => [p.id, p.unlisted])).toEqual([[id, true]]);
    forgetOpenedPoll(id);
    expect(await listPolls()).toEqual([]);
  });
});

describe("comparing a count with other counters", () => {
  const ballot = (txid: string, daa: number, extra: Record<string, unknown> = {}) => ({ txid, accepted_daa: daa, counted: true, choice: 0, weight_sompi: "100", ...extra });
  it("while a count runs, compares what cannot change, up to where both have read", () => {
    const a = { counted_to_daa: 50, ballots: [ballot("t1", 10), ballot("t2", 40)] };
    // The other counter is behind: it has not read t2 yet. Not a difference.
    expect(countDifference(a, { counted_to_daa: 30, ballots: [ballot("t1", 10)] })).toBeNull();
    // It has read that far and does not have t2, or has a ballot the first lacks: a difference.
    expect(countDifference(a, { counted_to_daa: 50, ballots: [ballot("t1", 10)] })).toBe("missing");
    expect(countDifference(a, { counted_to_daa: 50, ballots: [ballot("t1", 10), ballot("t2", 40), ballot("tX", 45)] })).toBe("missing");
    // Another weight read from the same ballot.
    expect(countDifference(a, { counted_to_daa: 50, ballots: [ballot("t1", 10, { weight_sompi: "999" }), ballot("t2", 40)] })).toBe("weight");
    // A standing that differs while running is not one (a later ballot may have replaced it there).
    expect(countDifference(a, { counted_to_daa: 60, ballots: [ballot("t1", 10, { counted: false, reason: "a later ballot of the same coins replaced it" }), ballot("t2", 40), ballot("t3", 55)] })).toBeNull();
    // A ballot one counter's node could not judge is not a difference either.
    expect(countDifference(a, { counted_to_daa: 50, ballots: [ballot("t1", 10), { txid: "t2", accepted_daa: 40, counted: false, reason: "the ballot's anchor cannot be checked on this node" }] })).toBeNull();
  });
  it("once both are final, compares every standing, every choice and the totals", () => {
    const fin = (ballots: unknown[], totals: string[]) => ({ counted_to_daa: 90, final: true, totals_sompi: totals, ballots }) as never;
    const a = fin([ballot("t1", 10), ballot("t2", 40, { choice: 1 })], ["100", "100"]);
    expect(countDifference(a, fin([ballot("t1", 10), ballot("t2", 40, { choice: 1 })], ["100", "100"]))).toBeNull();
    expect(countDifference(a, fin([ballot("t1", 10), ballot("t2", 40, { choice: 0 })], ["200", "0"]))).toBe("weight");
    expect(countDifference(a, fin([ballot("t1", 10, { counted: false, reason: "moved" }), ballot("t2", 40, { choice: 1 })], ["0", "100"]))).toBe("weight");
    expect(countDifference(a, fin([ballot("t1", 10), ballot("t2", 40, { choice: 1 })], ["100", "150"]))).toBe("totals");
    expect(countDifference(a, fin([ballot("t1", 10)], ["100", "0"]))).toBe("missing");
  });
  it("asks every counter set on this device and sorts the answers", async () => {
    expect(addVoteCounter("https://one.example/vote")).toBe(true);
    expect(addVoteCounter("https://two.example")).toBe(true);
    expect(addVoteCounter("https://three.example")).toBe(true);
    expect(addVoteCounter("http://not-local.example")).toBe(false);
    expect(voteCounters()).toEqual(["https://one.example/vote", "https://two.example", "https://three.example"]);
    const mine = { counted_to_daa: 50, ballots: [ballot("t1", 10)] };
    globalThis.fetch = vi.fn(async (url: unknown) => {
      const u = String(url);
      if (u.startsWith("https://one.example")) return new Response(JSON.stringify(mine), { status: 200 });
      if (u.startsWith("https://two.example")) return new Response(JSON.stringify({ counted_to_daa: 50, ballots: [] }), { status: 200 });
      if (u.startsWith("https://three.example")) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify(mine), { status: 200 });
    }) as typeof fetch;
    expect(await checkCount("p1")).toEqual({ same: 1, differ: [{ host: "two.example", what: "missing" }], silent: [], absent: ["three.example"] });
    removeVoteCounter("https://two.example");
    expect((await checkCount("p1"))?.differ).toEqual([]);
    localStorage.clear();
    expect(await checkCount("p1")).toBeNull();
  });
});

describe("other counters as further escrows of a sealed vote", () => {
  it("hands the reveals the relay holds to the other counters only when asked, and once each", async () => {
    info = { sealed: true, reveal_until: 2e9 };
    await vote(0);
    // Five coins: two ballots, each with its reveal held by the relay.
    const cast = castRecord(ADDR, "p1");
    expect(cast.map((b) => !!b.revealed && !!b.reveal_hex)).toEqual([true, true]);
    expect(addVoteCounter("https://one.example")).toBe(true);
    expect(addVoteCounter("https://two.example")).toBe(true);
    const posts: string[] = [];
    let twoKnowsThem = false;
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      posts.push(`${String(url)} ${String(init?.body ?? "")}`);
      if (String(url).startsWith("https://two.example") && !twoKnowsThem) return new Response(JSON.stringify({ code: "unknown_ballot" }), { status: 409 });
      return new Response(JSON.stringify({ held: 1 }), { status: 200 });
    }) as typeof fetch;
    // Off by default: nobody else is told the choice.
    expect(await spreadReveals(ADDR, "p1")).toBe(0);
    expect(posts).toEqual([]);
    setCountersHoldReveals(true);
    expect(await spreadReveals(ADDR, "p1")).toBe(2);
    expect(posts).toEqual(cast.flatMap((b) => ["one", "two"].map((h) => `https://${h}.example/polls/p1/reveal {"reveal_hex":"${b.reveal_hex}"}`)));
    expect(castRecord(ADDR, "p1").map((b) => b.escrows)).toEqual([["https://one.example"], ["https://one.example"]]);
    // Later, once the second counter has seen the ballots: it alone is asked again.
    posts.length = 0;
    twoKnowsThem = true;
    expect(await spreadReveals(ADDR, "p1")).toBe(2);
    expect(posts.every((p) => p.startsWith("https://two.example"))).toBe(true);
    expect(posts).toHaveLength(2);
    expect(castRecord(ADDR, "p1")[0].escrows).toEqual(["https://one.example", "https://two.example"]);
    posts.length = 0;
    expect(await spreadReveals(ADDR, "p1")).toBe(0);
    expect(posts).toEqual([]);
  });
  it("never hands out a choice the voter kept on this device", async () => {
    info = { sealed: true, reveal_until: 2e9 };
    await castVote("seed", "mainnet", ADDR, "00", true, await planVote(ADDR, poll(), "00", 0), undefined, true);
    expect(castRecord(ADDR, "p1")[0].revealed).toBeFalsy();
    addVoteCounter("https://one.example");
    setCountersHoldReveals(true);
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    globalThis.fetch = f as typeof fetch;
    expect(await spreadReveals(ADDR, "p1")).toBe(0);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("choosing the vote service", () => {
  it("takes https, or http to this machine; refuses the rest; and goes back to the default", () => {
    expect(chooseVoteService("https://votes.example.org/vote/")).toBe(true);
    expect(chosenVoteService()).toBe("https://votes.example.org/vote");
    expect(voteServiceBase()).toBe("https://votes.example.org/vote");
    expect(chooseVoteService("http://127.0.0.1:8622")).toBe(true);
    for (const bad of ["http://votes.example.org", "javascript:alert(1)", "https://user:pw@votes.example.org", "https://votes.example.org/?x=1", "not a url"]) {
      expect(chooseVoteService(bad)).toBe(false);
    }
    expect(chosenVoteService()).toBe("http://127.0.0.1:8622");
    expect(chooseVoteService("")).toBe(true);
    expect(chosenVoteService()).toBe("");
  });
});

describe("proposal text", () => {
  it("is shown only when it hashes, on this device, to what the poll carries", async () => {
    const p = { ...poll(), text_hash: "h(6869)" };
    globalThis.fetch = vi.fn(async () => new Response(new TextEncoder().encode("hi"), { status: 200 })) as typeof fetch;
    expect(await proposalText(p)).toBe("hi");
    await expect(proposalText({ ...p, text_hash: "h(00)" })).rejects.toBeInstanceOf(ProposalMismatch);
  });
});

describe("private polls and voter rolls", () => {
  it("a private poll is voted on this device, from the pool records the service gives, in either mode", async () => {
    info = { roll: "r1" };
    browser = false;
    expect((await standing(ADDR, poll(), "00")).freeSompi).toBe(1500n);
    browser = true;
    const s = await standing(ADDR, poll(), "00");
    expect(s.freeSompi).toBe(1500n);
    await vote(0);
    expect(ballot).toHaveBeenCalledTimes(2);
    expect(bodies.map((b) => b.ballot_hex)).toEqual(["b0:1,2,3,4", "b0:5"]);
  });

  it("never posts a private poll's vote from this wallet: without a relay nothing is sent", async () => {
    info = { roll: "r1" };
    await expect(vote(0, false)).rejects.toThrow();
    expect(selfPost).not.toHaveBeenCalled();
    // The finished ballot is kept, unposted, for a relay later.
    expect(castRecord(ADDR, "p1").every((b) => !b.txid)).toBe(true);
  });

  it("remembers registrations, never registers a coin twice, and never lets a registered coin pay", async () => {
    const roll = { id: "r1", roll_hex: "aa", tip_daa: 1500, registering: true, frozen: false, info: { id: "r1", title: "roll", has_lock: true, register_close: 9e9 } } as unknown as Roll;
    // In the last minutes of the window nothing is registered: it could be mined too late.
    await expect(registerOnRoll("seed", ADDR, { ...roll, tip_daa: 9e9 - 100 } as Roll, 1, 1)).rejects.toThrow();
    expect(register).not.toHaveBeenCalled();
    expect((await rollStanding(ADDR, roll)).free).toBe(1500n);
    expect(await registerOnRoll("seed", ADDR, roll, 1, 1)).toBe(1400n);
    expect(registrations(ADDR, "r1").map((r) => r.positions)).toEqual([[1, 2, 3, 4]]);
    const st = await rollStanding(ADDR, roll);
    expect([st.registered, st.free]).toEqual([1400n, 100n]);
    await registerOnRoll("seed", ADDR, roll);
    // The second registration was told every coin registered before it.
    expect(register.mock.calls[1][2]).toEqual([5]);
    expect(register.mock.calls[1][4]).toEqual([1, 2, 3, 4]);
    expect((await rollStanding(ADDR, roll)).free).toBe(0n);
  });

  it("with a wallet service: it proves the registration to this device's vote address, this device signs it and pays for its carrier", async () => {
    browser = false;
    const roll = { id: "r1", roll_hex: "aa", tip_daa: 1500, registering: true, frozen: false, info: { id: "r1", title: "roll", standing: true, register_close: 9e9 } } as unknown as Roll;
    signRegistration.mockClear();
    rollPrepare.mockClear();
    voteCarrier.mockClear();
    expect((await rollStanding(ADDR, roll)).free).toBe(1500n);
    expect(await registerOnRoll("seed", ADDR, roll, 1, 1)).toBe(1400n);
    // Prepared for the vote address the device derives; signed on the device against the roll.
    expect(rollPrepare).toHaveBeenCalledWith("fvk", "aa", [1, 2, 3, 4], "va", ["1400"]);
    expect(signRegistration).toHaveBeenCalledWith("seed", "mainnet", "aa", ["1400"], "rb", "[]", "[]");
    // Posted by a carrier that none of the registered coins pays.
    expect(voteCarrier).toHaveBeenCalledWith("fvk", "registration", "r1", "reg:rs-1,2,3,4", [1, 2, 3, 4]);
    expect(registrations(ADDR, "r1").map((r) => [r.positions, r.txid])).toEqual([[[1, 2, 3, 4], "reg-carrier"]]);
    // A standing roll keeps the coins out of payments, under the key the paying side knows.
    expect(reservedPositions("fvk")).toEqual([1, 2, 3, 4]);
    expect(reservedPositions(ADDR)).toEqual([1, 2, 3, 4]);
    // "Stop keeping these coins" releases them under both.
    await releaseRollCoins("seed", ADDR, "r1");
    expect([reservedPositions("fvk"), reservedPositions(ADDR)]).toEqual([[], []]);
    reserveCoins("fvk", [1, 2, 3, 4], null, "roll:r1");
    reserveCoins(ADDR, [1, 2, 3, 4], null, "roll:r1");
    // The service answering for another roll is refused before anything is signed.
    localStorage.clear();
    signRegistration.mockClear();
    rollPrepare.mockResolvedValueOnce({ session: "x", roll_id: "other", weight_sompi: "1", bundle_hex: "rb", disclosure: [], spend_auth: [] });
    await expect(registerOnRoll("seed", ADDR, roll, 1, 1)).rejects.toThrow();
    expect(signRegistration).not.toHaveBeenCalled();
  });

  it("hiding the amount: the wallet service is asked for standard sizes, and the signer is told the same ones", async () => {
    browser = false;
    const roll = { id: "r1", roll_hex: "aa", tip_daa: 1500, registering: true, frozen: false, info: { id: "r1", title: "roll", standing: true, register_close: 9e9 } } as unknown as Roll;
    signRegistration.mockClear();
    rollPrepare.mockClear();
    expect(await registerOnRoll("seed", ADDR, roll, 4, 1)).toBe(1400n);
    expect(rollPrepare).toHaveBeenCalledWith("fvk", "aa", [1, 2, 3, 4], "va", ["1000", "200", "200"]);
    expect(signRegistration).toHaveBeenCalledWith("seed", "mainnet", "aa", ["1000", "200", "200"], "rb", "[]", "[]");
    // For the screen: what standard sizes leave over (the stand-in's parts are below the smallest
    // standard size, so all of it reads as leftover).
    expect(await standardCover([{ weight_sompi: "1400" }])).toEqual({ standard: 0n, leftover: 1400n });
  });

  it("from a pool, each note votes on its own, and the odd-sized remainder stays out unless asked for", async () => {
    info = { roll: "r1" };
    poolNotes = [
      { position: 0, weight_sompi: "10000000000", standard: true },
      { position: 1, weight_sompi: "5000000000", standard: true },
      { position: 2, weight_sompi: "530000000", standard: false },
    ];
    const s = await standing(ADDR, poll(), "00");
    expect([s.freeBallots, s.freeSompi, s.oddLeftOutSompi, s.exposes]).toEqual([2, 15000000000n, 530000000n, false]);
    expect((await planVote(ADDR, poll(), "00", 0)).groups.map((g) => g.positions)).toEqual([[0], [1]]);
    // Asked for: the remainder votes too, and the screen is told that it exposes the vote.
    const all = await standing(ADDR, poll(), "00", true);
    expect([all.freeBallots, all.oddLeftOutSompi, all.exposes]).toEqual([3, 0n, true]);
    expect((await planVote(ADDR, poll(), "00", 0, 8, true)).groups.map((g) => g.positions)).toEqual([[0], [1], [2]]);
    // A wallet that registered one exact amount has nothing standard: its note votes, and exposes.
    poolNotes = [{ position: 0, weight_sompi: "16530000000", standard: false }];
    const exact = await standing(ADDR, poll(), "00");
    expect([exact.freeBallots, exact.oddLeftOutSompi, exact.exposes]).toEqual([1, 0n, true]);
    // Standard notes already voted do not turn the remainder into something to vote by default.
    poolNotes = [
      { position: 0, weight_sompi: "10000000000", standard: true },
      { position: 2, weight_sompi: "530000000", standard: false },
    ];
    localStorage.setItem(`vote:p1:${ADDR}`, JSON.stringify([{ positions: [0], choice: 0, weight_sompi: "10000000000", txid: "t" }]));
    const after = await standing(ADDR, poll(), "00");
    expect([after.freeBallots, after.oddLeftOutSompi]).toEqual([0, 530000000n]);
  });

  it("a private poll is voted on this device with a wallet service too: the service is never asked", async () => {
    browser = false;
    info = { roll: "r1" };
    const plan = await planVote(ADDR, poll(), "00", 0, 1);
    expect(plan.groups.map((g) => g.positions)).toEqual([[1, 2, 3, 4]]);
    const r = await castVote("seed", "mainnet", ADDR, "00", true, plan);
    expect(r.posted).toBe(1);
    expect(bodies).toEqual([{ ballot_hex: "b0:1,2,3,4" }]);
    expect(rollPrepare).not.toHaveBeenCalledWith(expect.anything(), "00", expect.anything(), expect.anything());
  });

  it("a wallet whose every coin would be registered leaves one out to pay the fee", async () => {
    const roll = { id: "r1", roll_hex: "aa", tip_daa: 1500, registering: true, frozen: false, info: { id: "r1", title: "roll", standing: true, register_close: 9e9 } } as unknown as Roll;
    const refuse = new Error("posting a registration costs a 0.1 ZKAS fee, and the only coins that cover it still have to vote or stay registered; receive a coin to pay from");
    // Nothing registered yet and no coin may pay: the group goes again without its last coin.
    register.mockClear();
    const impl = register.getMockImplementation()!;
    register.mockRejectedValueOnce(refuse).mockImplementationOnce(impl).mockRejectedValueOnce(refuse);
    expect(await registerOnRoll("seed", ADDR, roll)).toBe(1200n);
    expect(register.mock.calls.map((c) => c[2])).toEqual([[1, 2, 3, 4], [1, 2, 3], [5]]);
    // The second group was refused after the first stood: it stays free to pay, no error.
    expect(registrations(ADDR, "r1").map((r) => r.positions)).toEqual([[1, 2, 3]]);
    // The coin left out is one no vote depends on: a reserved coin could not pay anyway.
    localStorage.clear();
    register.mockClear();
    reserveCoins(ADDR, [3, 4], null, "poll:other");
    register.mockRejectedValueOnce(refuse).mockImplementationOnce(impl).mockRejectedValueOnce(refuse);
    await registerOnRoll("seed", ADDR, roll);
    expect(register.mock.calls.map((c) => c[2])).toEqual([[1, 2, 3, 4], [1, 3, 4], [5]]);
    // Any other failure is passed on.
    localStorage.clear();
    register.mockRejectedValueOnce(new Error("the node did not answer"));
    await expect(registerOnRoll("seed", ADDR, roll)).rejects.toThrow("the node did not answer");
  });
});

describe("coins a vote depends on are kept out of payments", () => {
  it("a poll that holds its coins reserves each ballot's coins until the hold ends; a poll without a hold reserves nothing", async () => {
    await vote(0);
    expect(reservedPositions(ADDR)).toEqual([]);
    localStorage.clear();
    info = { hold: "close", close_daa: 8e9 };
    await vote(0);
    expect(reservedPositions(ADDR).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(reservations(ADDR).every((r) => r.until_daa === 8e9 && r.ref === "poll:p1")).toBe(true);
    localStorage.clear();
    info = { hold: "unspent", never_closes: true };
    await vote(1);
    expect(reservations(ADDR).every((r) => r.until_daa === null)).toBe(true);
    // The user can release them; payments may then spend them.
    expect(pollKeepsCoins(ADDR, "p1")).toBe(true);
    await releasePollCoins("seed", ADDR, "p1");
    expect(pollKeepsCoins(ADDR, "p1")).toBe(false);
    expect(reservedPositions(ADDR)).toEqual([]);
    localStorage.clear();
    info = { hold: 7e9 };
    await vote(1);
    expect(reservations(ADDR).every((r) => r.until_daa === 7e9)).toBe(true);
  });

  it("a ballot this browser could not pay for is not marked as handed in, and keeps nothing reserved", async () => {
    info = { hold: "close" };
    selfPost.mockRejectedValueOnce(new Error("posting a ballot costs a 0.2 ZKAS fee, and the only coins that cover it still have to vote or stay registered; receive a coin to pay from"));
    const plan = await planVote(ADDR, poll(), "00", 0, 1);
    await expect(castVote("seed", "mainnet", ADDR, "00", false, plan)).rejects.toThrow();
    const s = await standing(ADDR, poll(), "00");
    // Nothing went out: the screen must not say "handed in, may already be posted".
    expect(s.unsettled).toEqual([]);
    expect(reservedPositions(ADDR)).toEqual([]);
    // The finished ballot is kept and posted on the next press without a new proof.
    const again = await planVote(ADDR, poll(), "00", 0, 1);
    expect(again.groups.map((g) => g.positions)).toEqual([[1, 2, 3, 4]]);
    const r = await castVote("seed", "mainnet", ADDR, "00", false, again);
    expect(r.posted).toBe(1);
    expect(ballot).toHaveBeenCalledTimes(1);
  });

  it("plans the ballot that holds a free coin first, so it can pay for the others", async () => {
    reserveCoins(ADDR, [1, 2, 3, 4], null, "roll:r9");
    const plan = await planVote(ADDR, poll(), "00", 0);
    expect(plan.groups.map((g) => g.positions)).toEqual([[5], [1, 2, 3, 4]]);
  });

  it("a ballot the relay certainly did not post leaves nothing reserved; one whose answer was lost stays reserved", async () => {
    info = { hold: "close", close_daa: 8e9 };
    answers = [{ status: 503, body: { error: "busy", code: "not_posted" } }];
    await expect(vote(0)).rejects.toThrow();
    expect(reservedPositions(ADDR)).toEqual([]);
    // No answer at all: it may be on chain, so its coins are kept.
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
      if (!init?.body) return new Response(JSON.stringify({ ballots: [] }), { status: 200 });
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    await expect(vote(0)).rejects.toThrow();
    expect(reservedPositions(ADDR).sort()).toEqual([1, 2, 3, 4]);
  });

  it("a private poll reserves nothing (it is voted with pool notes, not coins); a registration does", async () => {
    info = { roll: "r1", hold: "none" };
    await vote(0);
    expect(reservedPositions(ADDR)).toEqual([]);
    const standing = { id: "r1", roll_hex: "aa", tip_daa: 1500, registering: true, frozen: false, info: { id: "r1", title: "roll", has_lock: false, standing: true, register_close: 9e9 } } as unknown as Roll;
    await registerOnRoll("seed", ADDR, standing, 1, 1);
    expect(reservations(ADDR)).toEqual([1, 2, 3, 4].map((position) => ({ position, until_daa: null, ref: "roll:r1" })));
    localStorage.clear();
    const fixed = { id: "r2", roll_hex: "bb", tip_daa: 1500, registering: true, frozen: false, info: { id: "r2", title: "roll", has_lock: true, lock_until: 6e9, standing: false, register_close: 9e9 } } as unknown as Roll;
    await registerOnRoll("seed", ADDR, fixed, 1, 1);
    expect(reservations(ADDR).every((r) => r.until_daa === 6e9 && r.ref === "roll:r2")).toBe(true);
  });
});
