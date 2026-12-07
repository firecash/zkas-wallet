import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Two things about the vote service and the wallet's answer that the screen depends on:
//  · every request to the vote service ends: a service that accepts the connection and never
//    answers used to leave "Keep this page open" spinning for ever (pool records, proposal text,
//    delegation's pool);
//  · the number of parts is the wallet's real count, not the 256 groups it lists at most: a
//    wallet of 1,000+ coins was told "256 parts", then "248 more parts" after the first 8.

vi.mock("../src/webengine", async (orig) => ({ ...(await orig<object>()), browserModeChosen: () => false }));
vi.mock("../src/lib/privacy", async (orig) => ({ ...(await orig<object>()), onionBase: () => null, clearnetAllowed: () => true, isOnionHost: () => false }));
const voteWeight = vi.fn();
vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return { ...actual, api: { ...actual.api, voteWeight: (...a: unknown[]) => voteWeight(...a) } };
});

import "../src/i18n";
import i18n from "../src/i18n";
import { failureText } from "../src/lib/failure";
import { planVote, proposalText, standing, hexOf, VoteServiceError } from "../src/vote";
import type { PollInfo } from "../src/signer";

const POLL = { id: "p1", choices: ["yes", "no"], mainnet: true, text_hash: "00" } as PollInfo;

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("vote service requests end", () => {
  it("the proposal text gives up when the service never answers", async () => {
    vi.useFakeTimers();
    let aborted = false;
    globalThis.fetch = vi.fn(
      (_u: unknown, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            rej(new DOMException("The operation was aborted.", "AbortError"));
          });
        }),
    ) as typeof fetch;
    const p = proposalText(POLL);
    const caught = p.catch((e) => e);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(aborted).toBe(true);
    const e = await caught;
    expect(e).toBeInstanceOf(VoteServiceError);
    // Said in the person's language as "the vote service is not answering", not the abort text.
    expect(failureText(e)).toBe(i18n.t("voteError.serviceDown"));
  });
});

describe("parts to vote with", () => {
  const groups = Array.from({ length: 256 }, (_, i) => ({ positions: [4 * i, 4 * i + 1, 4 * i + 2, 4 * i + 3], weight_sompi: "100" }));
  it("counts the wallet's real number of ballots, not the 256 it lists", async () => {
    voteWeight.mockResolvedValue({ poll_id: "p1", weight_sompi: "1000000", notes: 1203, ballots: 301, groups, spent_since_snapshot: false });
    const s = await standing("zkas:a", POLL, "00");
    expect(s.freeBallots).toBe(301);
    const plan = await planVote("zkas:a", POLL, "00", 0, 8);
    expect(plan.groups).toHaveLength(8);
    expect(plan.remaining).toBe(293);
  });
  it("an older service without the count falls back to what it listed", async () => {
    voteWeight.mockResolvedValue({ poll_id: "p1", weight_sompi: "1000", notes: 12, groups: groups.slice(0, 3), spent_since_snapshot: false });
    expect((await standing("zkas:a", POLL, "00")).freeBallots).toBe(3);
    expect((await planVote("zkas:a", POLL, "00", 0, 2)).remaining).toBe(1);
  });
});

describe("bytes to hex", () => {
  it("matches the per-byte form", () => {
    const b = new Uint8Array(1000).map((_, i) => (i * 37) & 255);
    expect(hexOf(b)).toBe(Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""));
    expect(hexOf(new Uint8Array())).toBe("");
  });
});
