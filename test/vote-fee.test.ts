import { describe, it, expect, vi, beforeEach } from "vitest";

// Who pays for posting a vote, decided before anything is proven.
//
// The owner's vote on a phone (8 Dec, rc34 b6) failed at the very last step, after minutes of
// proving: the only live poll keeps voted coins unspent ("hold: unspent"), takes later anchors and
// has no relay, so the wallet posts its own ballot and must pay the fee from a settled coin that
// is not voting. The wallet service votes at the newest checkpoint (17-33 minutes back), so every
// settled coin is a voting coin and the carrier was refused every time ("posting this costs a
// fee, and the only settled coins that cover it still have to vote"); retrying never helped.
// Reproduced on a devnet with the phone engine profile behind a 60 KB/s, 300 ms link
// (142:/root/zkas/tipfast-lab/vote). The wallet service now names coins that can pay without
// costing a vote (`payers`) and the smallest voting coin that covers the fee (`fee_coin`); the
// plan keeps that coin out of the vote when nothing else can pay, and says so.

const COINS: Record<number, bigint> = { 1: 500n, 2: 400n, 3: 300n, 4: 200n, 5: 100n, 6: 50n };
let payers: { position: number; value_sompi: string }[] | undefined = [];
let feeCoin: { position: number; value_sompi: string } | null = null;
let coins: number[] = [1, 2, 3, 4, 5, 6];
const voteWeight = vi.fn(async (_p: string, exclude: number[]) => {
  const free = coins.filter((x) => !exclude.includes(x));
  const groups = [];
  for (let i = 0; i < free.length; i += 4) groups.push({ positions: free.slice(i, i + 4), weight_sompi: free.slice(i, i + 4).reduce((t, x) => t + COINS[x], 0n).toString() });
  const fc = feeCoin && free.includes(feeCoin.position) ? feeCoin : null;
  return {
    poll_id: "p1",
    weight_sompi: "1550",
    notes: coins.length,
    groups,
    spent_since_snapshot: false,
    at_daa: 9000,
    ...(payers === undefined ? {} : { payers, fee_coin: fc, carrier_fee_sompi: "40", later_sompi: "0", later_notes: 0, later_ready_secs: null }),
  };
});
let prepared = 0n;
const voteCarrier = vi.fn(async (..._a: unknown[]) => ({ session: "s1", bundle_hex: "bb", disclosure: [], spend_auth: [], fee_sompi_exact: "21", to: "zkas:box", positions: [6] }));
vi.mock("../src/webengine", async (orig) => ({ ...(await orig<typeof import("../src/webengine")>()), browserModeChosen: () => false }));
vi.mock("../src/signer", async (orig) => ({
  ...(await orig<typeof import("../src/signer")>()),
  pollInfo: async () => POLL,
  fvkHex: async () => "fvk",
  signBallot: async () => ({ sigs: [{ index: 0, sig: "bs" }], weightSompi: prepared }),
  verifyAndSignPayment: async () => [{ index: 0, sig: "ps" }],
}));
vi.mock("../src/lib/privacy", async (orig) => ({ ...(await orig<typeof import("../src/lib/privacy")>()), onionBase: () => null, clearnetAllowed: () => true, isOnionHost: () => false }));
vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      voteWeight: (...a: [string, number[]]) => voteWeight(...a),
      votePrepare: async (_f: string, _p: string, choice: number, positions: number[]) => {
        prepared = positions.reduce((t, x) => t + COINS[x], 0n);
        return { session: "v1", poll_id: "p1", choice, weight_sompi: prepared.toString(), notes: positions.length, spent_since_snapshot: false, bundle_hex: "u", spend_auth: [] };
      },
      voteFinish: async () => ({ poll_id: "p1", choice: 0, weight_sompi: prepared.toString(), ballot_hex: "ballot-bytes" }),
      voteCarrier: (...a: unknown[]) => voteCarrier(...a),
      submit: async () => ({ txid: "carrier1" }),
    },
  };
});

import "../src/i18n";
import i18n, { applyLanguage } from "../src/i18n";
import { castVote, feePlanFor, planVote, standing } from "../src/vote";
import { failureText } from "../src/lib/failure";
import type { PollInfo } from "../src/signer";

const ADDR = "zkas:test";
// The live poll's setup: keeps voted coins, takes later anchors, a vote replaces the earlier one.
const POLL = { id: "p1", title: "t", choices: ["yes", "no"], mainnet: true, snapshot_daa: 1000, hold: "unspent", any_anchor: true, revote: true } as PollInfo;

beforeEach(() => {
  localStorage.clear();
  payers = [];
  feeCoin = { position: 6, value_sompi: "50" };
  coins = [1, 2, 3, 4, 5, 6];
  voteCarrier.mockClear();
  voteWeight.mockClear();
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: "this service does not relay ballots", code: "no_relay" }), { status: 404 })) as typeof fetch;
});

describe("who pays for posting a vote", () => {
  const groups = [{ positions: [1, 2, 3, 4] }, { positions: [5, 6] }];
  const h = (over: object) => ({ groups, payers: [], fee_coin: { position: 6, value_sompi: "50" }, carrier_fee_sompi: "40", ...over });

  it("is the relay when one takes the ballots, and the voted coins when the poll keeps none", () => {
    expect(feePlanFor(POLL, false, false, h({}), []).kind).toBe("relay");
    expect(feePlanFor({ ...POLL, hold: "none" }, true, false, h({}), []).kind).toBe("ownCoins");
  });

  it("is a settled coin that is not voting, one per part, leaving out coins kept for other votes and coins too small", () => {
    const p = [{ position: 7, value_sompi: "90" }, { position: 8, value_sompi: "10" }, { position: 9, value_sompi: "60" }];
    expect(feePlanFor(POLL, true, false, h({ payers: p }), [])).toEqual({ kind: "payers", parts: 2 });
    expect(feePlanFor(POLL, true, false, h({ payers: p }), [9])).toEqual({ kind: "payers", parts: 1 });
  });

  it("keeps the smallest voting coin that covers the fee out of the vote when nothing else can pay", () => {
    expect(feePlanFor(POLL, true, false, h({}), [])).toEqual({ kind: "setAside", position: 6, sompi: 50n });
  });

  it("is nothing when the only coin is the one that votes, or no coin covers the fee", () => {
    expect(feePlanFor(POLL, true, false, h({ groups: [{ positions: [6] }] }), []).kind).toBe("noFeeCoin");
    expect(feePlanFor(POLL, true, false, h({ fee_coin: null }), []).kind).toBe("noFeeCoin");
  });

  it("is left to the posting step with this browser's engine and with a wallet service that predates it", () => {
    expect(feePlanFor(POLL, true, true, h({}), []).kind).toBe("unknown");
    expect(feePlanFor(POLL, true, false, { groups }, []).kind).toBe("unknown");
  });

  it("the plan keeps the fee coin out of the vote, casts one part, and the carrier may spend that coin and no other", async () => {
    const plan = await planVote(ADDR, POLL, "00", 0, 8, false, true);
    expect(plan.feeCoin).toEqual({ position: 6, sompi: 50n });
    expect(plan.groups.map((g) => g.positions)).toEqual([[1, 2, 3, 4]]);
    expect(plan.feeLimited).toBe(true);
    expect(plan.remaining).toBe(1);
    const r = await castVote("seed", "mainnet", ADDR, "00", false, plan);
    expect(r.posted).toBe(1);
    // Before: the fee coin was in the list of coins that must not pay, so nothing could.
    const avoid = voteCarrier.mock.calls[0][4] as number[];
    expect(avoid).not.toContain(6);
    expect(avoid).toEqual(expect.arrayContaining([1, 2, 3, 4, 5]));
  });

  it("offers nothing, and says why, when nothing can pay without taking a vote back", async () => {
    coins = [6];
    const plan = await planVote(ADDR, POLL, "00", 0, 8, false, true);
    expect(plan).toMatchObject({ groups: [], feeBlocked: true });
    expect((await standing(ADDR, POLL, "00", false, true)).fee.kind).toBe("noFeeCoin");
  });

  it("casts as many parts as there are settled coins to pay for them", async () => {
    coins = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((x) => COINS[x] !== undefined);
    payers = [{ position: 20, value_sompi: "100" }];
    const plan = await planVote(ADDR, POLL, "00", 0, 8, false, true);
    expect(plan.feeCoin).toBeUndefined();
    expect(plan.groups).toHaveLength(1);
    expect(plan.feeLimited).toBe(true);
  });

  it("keeps the old plan with a wallet service that predates the fee facts", async () => {
    payers = undefined;
    const plan = await planVote(ADDR, POLL, "00", 0, 8, false, true);
    expect(plan.groups.map((g) => g.positions)).toEqual([[1, 2, 3, 4], [5, 6]]);
    expect(plan.feeCoin).toBeUndefined();
  });

  it("says the wallet service's refusal in words, not in its English", async () => {
    await applyLanguage("de");
    expect(i18n.t("voteError.feeCoinVoting")).toMatch(/Münze/);
    const raw = "posting this costs a 0.21 ZKAS fee, and the only settled coins that cover it still have to vote or stay registered; receive a coin to pay from";
    expect(failureText(new Error(raw))).toBe(i18n.t("voteError.feeCoinVoting"));
    expect(failureText(new Error("fvk_hex is not the key of the wallet this token addresses"))).toBe(i18n.t("voteError.otherWallet"));
    expect(failureText(new Error("no wallet loaded for this token; register the key (watch) first"))).toBe(i18n.t("voteError.walletOpening"));
    await applyLanguage("en");
  });
});
