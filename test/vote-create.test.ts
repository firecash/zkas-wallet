import { describe, it, expect, vi, beforeEach } from "vitest";

// Making a poll in the wallet: the definition is made and read back by the real signer; the
// engine, the wallet service and the vote service are stand-ins.

let browser = true;
const announce = vi.fn(async (..._a: unknown[]) => ({ txid: "a1", fee_sompi: 1, positions: [1] }) as { txid: string; fee_sompi: number; positions: number[]; lost?: boolean });
const postText = vi.fn(async (..._a: unknown[]) => ({ txid: "t1", fee_sompi: 1, positions: [2] }));
vi.mock("../src/webengine", async (orig) => {
  const actual = await orig<typeof import("../src/webengine")>();
  return { ...actual, browserModeChosen: () => browser, browserAnnounce: (...a: unknown[]) => announce(...a), browserPostText: (...a: unknown[]) => postText(...a) };
});
const checked = vi.fn(async (..._a: unknown[]) => [{ index: 0, sig: "ps" }]);
vi.mock("../src/signer", async (orig) => {
  const actual = await orig<typeof import("../src/signer")>();
  return { ...actual, fvkHex: async () => "fvk", verifyAndSignPayment: (...a: unknown[]) => checked(...a) };
});
let exactFee = "100000000";
// The wallet's coins that can vote in the poll being announced, as its wallet service sees them.
let votingCoins: number[] = [];
const voteCarrier = vi.fn(async (..._a: unknown[]) => ({ session: "c1", bundle_hex: "bb", disclosure: [], spend_auth: [], fee_sompi_exact: exactFee, to: "zkas:box", positions: [5] }));
vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      voteCarrier: (...a: unknown[]) => voteCarrier(...a),
      submit: async () => ({ txid: "carrier" }),
      voteWeight: async () => ({ poll_id: "", weight_sompi: "0", notes: votingCoins.length, groups: votingCoins.length ? [{ positions: votingCoins, weight_sompi: "0" }] : [] }),
    },
  };
});
vi.mock("../src/lib/privacy", async (orig) => {
  const actual = await orig<typeof import("../src/lib/privacy")>();
  return { ...actual, onionBase: () => null, clearnetAllowed: () => true, isOnionHost: () => false };
});

import "../src/i18n";
import { announcePoll, draftPoll, openedPolls, pendingText, publishText, snapshotOffer, zkasToSompi, type PollDraft, type SnapshotOffer } from "../src/vote";

const OFFER: SnapshotOffer = {
  block: "03".repeat(32),
  daa: 5_000,
  leaves: 100,
  root: "04".repeat(32),
  nullifiers: 5,
  spent_hash: "06".repeat(32),
  tip_daa: 9_000,
  lists_announced: true,
  announced_min_fee_sompi: "100000000",
  announced_min_weight_sompi: "0",
};
const DRAFT: PollDraft = { title: "Fund the audit", choices: ["yes", " no ", ""], days: 2, sealed: false, revote: false, hold: false, quorumZkas: "", text: "" };

beforeEach(() => {
  localStorage.clear();
  browser = true;
  exactFee = "100000000";
  votingCoins = [];
  for (const f of [announce, postText, checked, voteCarrier]) f.mockClear();
});

describe("making a poll", () => {
  it("reads amounts of ZKAS as sompi", () => {
    expect(zkasToSompi("1")).toBe(100_000_000n);
    expect(zkasToSompi(" 0.5 ")).toBe(50_000_000n);
    expect(zkasToSompi("12.00000001")).toBe(1_200_000_001n);
    for (const bad of ["", "1,5", "-1", "1.000000001", "1e3", "abc"]) expect(zkasToSompi(bad)).toBeNull();
  });

  it("takes the service's snapshot offer, or none", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(OFFER), { status: 200 })) as typeof fetch;
    expect(await snapshotOffer()).toEqual(OFFER);
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: "this service offers no snapshot to make polls at" }), { status: 404 })) as typeof fetch;
    expect(await snapshotOffer()).toBeNull();
  });

  it("makes the poll on the device, at the offered snapshot, as typed", async () => {
    const made = await draftPoll(DRAFT, OFFER);
    expect(made.info).toMatchObject({ title: "Fund the audit", choices: ["yes", "no"], snapshot_daa: 5_000, open_daa: 9_900, close_daa: 9_900 + 2 * 86_400, mainnet: true, revote: false, hold: "none", sealed: false });
    // What the service asks before it counts an announced poll; nothing extra where it lists none.
    expect(made.feeSompi).toBe(100_000_000n);
    expect((await draftPoll(DRAFT, { ...OFFER, lists_announced: false })).feeSompi).toBe(0n);
    // Sealed: reveals count for a day after the close. A quorum and a text reach the definition.
    const sealed = await draftPoll({ ...DRAFT, sealed: true, hold: true, revote: true, quorumZkas: "250.5", text: "the proposal" }, OFFER);
    expect(sealed.info).toMatchObject({ sealed: true, reveal_until: 9_900 + 3 * 86_400, hold: "close", revote: true, quorum_sompi: "25050000000" });
    expect(sealed.info.text_hash).not.toBe("00".repeat(32));
    expect(sealed.info.id).not.toBe(made.info.id);
    // Never closing: the one setup under which the count stays true as coins move.
    const never = await draftPoll({ ...DRAFT, days: null, sealed: true }, OFFER);
    expect(never.info).toMatchObject({ never_closes: true, hold: "unspent", any_anchor: true, revote: true, sealed: false });
    // Not a poll: one choice, no title, a quorum that is not an amount.
    await expect(draftPoll({ ...DRAFT, choices: ["only"] }, OFFER)).rejects.toThrow();
    await expect(draftPoll({ ...DRAFT, title: " " }, OFFER)).rejects.toThrow();
    await expect(draftPoll({ ...DRAFT, quorumZkas: "many" }, OFFER)).rejects.toThrow();
  });

  it("makes a private poll from a roll's offered pool: it names the roll, closes, and holds no coins", async () => {
    const rid = "09".repeat(32);
    const asked: string[] = [];
    globalThis.fetch = vi.fn(async (url: unknown) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ ...OFFER, roll: rid }), { status: 200 });
    }) as typeof fetch;
    const offer = await snapshotOffer(rid);
    expect(asked[0]).toMatch(new RegExp(`/rolls/${rid}/snapshot$`));
    const made = await draftPoll({ ...DRAFT, sealed: true, hold: true, roll: rid }, offer!);
    expect(made.info).toMatchObject({ roll: rid, sealed: true, hold: "none", snapshot_daa: 5_000 });
    expect(made.info.id).not.toBe((await draftPoll({ ...DRAFT, sealed: true }, OFFER)).info.id);
    await expect(draftPoll({ ...DRAFT, days: null, roll: rid }, offer!)).rejects.toThrow(/closes/);
  });

  it("announces from this browser's wallet, remembers the poll, and publishes its text", async () => {
    const made = await draftPoll({ ...DRAFT, text: "the proposal" }, OFFER);
    expect(await announcePoll("seed", made.pollHex, "the proposal", made.feeSompi)).toBe(made.info.id);
    expect(announce).toHaveBeenCalledWith("seed", made.pollHex, "100000000");
    expect(openedPolls()).toEqual([made.info.id]);
    expect(pendingText(made.info.id)).toBe("the proposal");
    expect(await publishText("seed", made.pollHex)).toBe(true);
    expect(postText).toHaveBeenCalledWith("seed", made.pollHex, Buffer.from("the proposal").toString("hex"));
    expect(pendingText(made.info.id)).toBeNull();
    expect(await publishText("seed", made.pollHex)).toBe(false);
    // A kept text that is not this poll's is dropped, never paid for.
    localStorage.setItem(`vote_text_pending:${made.info.id}`, "another text");
    postText.mockClear();
    expect(await publishText("seed", made.pollHex)).toBe(false);
    expect(postText).not.toHaveBeenCalled();
  });

  it("a lost answer keeps the poll and its text, and says not to announce again yet", async () => {
    const made = await draftPoll({ ...DRAFT, text: "the proposal" }, OFFER);
    announce.mockResolvedValueOnce({ txid: "", fee_sompi: 1, positions: [1], lost: true });
    await expect(announcePoll("seed", made.pollHex, "the proposal", made.feeSompi)).rejects.toThrow(/before announcing it again/);
    expect(openedPolls()).toEqual([made.info.id]);
    expect(pendingText(made.info.id)).toBe("the proposal");
  });

  it("through a wallet service: the device signs the announcement's fee and no more", async () => {
    browser = false;
    const made = await draftPoll(DRAFT, { ...OFFER, announced_min_fee_sompi: "500000000" });
    exactFee = "500000000";
    expect(await announcePoll("seed", made.pollHex, "", made.feeSompi)).toBe(made.info.id);
    expect(voteCarrier).toHaveBeenCalledWith("fvk", "poll", made.info.id, made.pollHex, [], 500_000_000);
    // Checked on the device as a payment of nothing with a fee of at most the price approved.
    expect(checked.mock.calls[0].slice(2, 5)).toEqual(["zkas:box", 0n, 500_000_000n]);
    // A service that asks for more than was approved gets no signature.
    localStorage.clear();
    checked.mockClear();
    exactFee = "500000001";
    await expect(announcePoll("seed", made.pollHex, "", made.feeSompi)).rejects.toThrow(/larger fee/);
    expect(checked).not.toHaveBeenCalled();
    expect(openedPolls()).toEqual([]);
  });

  it("through a wallet service: the coins that can vote in the poll do not pay for announcing it, unless no other can", async () => {
    browser = false;
    const made = await draftPoll({ ...DRAFT, text: "the proposal" }, OFFER);
    votingCoins = [7, 8];
    await announcePoll("seed", made.pollHex, "the proposal", made.feeSompi);
    expect(voteCarrier.mock.calls.map((c) => c[4])).toEqual([[7, 8]]);
    // The text's payment spares them too.
    voteCarrier.mockClear();
    exactFee = "13000000";
    expect(await publishText("seed", made.pollHex)).toBe(true);
    expect(voteCarrier.mock.calls.map((c) => [c[1], c[4]])).toEqual([["text", [7, 8]]]);
    // Only such coins can pay: the wallet service says so, and is then asked without the list.
    localStorage.clear();
    voteCarrier.mockClear();
    exactFee = "100000000";
    voteCarrier.mockRejectedValueOnce(new Error("posting this costs a 1 ZKAS fee, and the only settled coins that cover it still have to vote or stay registered; receive a coin to pay from"));
    expect(await announcePoll("seed", made.pollHex, "", made.feeSompi)).toBe(made.info.id);
    expect(voteCarrier.mock.calls.map((c) => c[4])).toEqual([[7, 8], []]);
    // Any other refusal is not tried again.
    localStorage.clear();
    voteCarrier.mockClear();
    voteCarrier.mockRejectedValueOnce(new Error("wallet has not established a matured anchor yet"));
    await expect(announcePoll("seed", made.pollHex, "", made.feeSompi)).rejects.toThrow(/matured anchor/);
    expect(voteCarrier).toHaveBeenCalledTimes(1);
  });
});

describe("delegating registered weight", () => {
  const roll = { id: "r1", roll_hex: "aa", tip_daa: 5000, registering: false, frozen: true, info: { id: "r1", title: "roll", delegation: true } } as unknown as import("../src/vote").Roll;
  const TO = "ab".repeat(43);
  // The vote service: its pool for the roll, and what its relay answers to each transfer.
  let relay: (transferHex: string) => Response | Promise<Response>;
  const asked: string[] = [];
  const service = () => {
    asked.length = 0;
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      asked.push(`${init?.body ? "POST" : "GET"} ${String(url).replace(/^.*(?=\/rolls\/)/, "")}`);
      if (!init?.body) return new Response(new Uint8Array([1, 2, 255]), { status: 200 });
      return relay((JSON.parse(String(init.body)) as { transfer_hex: string }).transfer_hex);
    }) as typeof fetch;
  };
  const taken = (txid: string) => new Response(JSON.stringify({ txid, already_posted: false }), { status: 200 });
  const noRelay = () => new Response(JSON.stringify({ error: "this service does not post transfers", code: "no_relay" }), { status: 404 });

  it("builds every transfer on the device from the roll's pool and hands each to the relay", async () => {
    const { delegate, delegations } = await import("../src/vote");
    const web = await import("../src/webengine");
    // Six pool notes: four move in the first transfer, two in the second.
    const built = vi
      .spyOn(web, "devicePoolTransfer")
      .mockImplementation(async (_s, _r, _rec, _to, exclude) =>
        exclude.length === 0
          ? { roll_id: "r1", weight_sompi: "700", notes: 4, positions: [0, 1, 2, 3], left: 2, transfer_hex: "feed" }
          : { roll_id: "r1", weight_sompi: "30", notes: 2, positions: [4, 5], left: 0, transfer_hex: "beef" },
      );
    relay = (hex) => taken(`relay-${hex}`);
    service();
    // Not an address: nothing is asked or built.
    await expect(delegate("seed", "zkas:me", roll, "xyz")).rejects.toThrow();
    expect(asked).toEqual([]);
    expect(await delegate("seed", "zkas:me", roll, ` ${TO.toUpperCase()} `)).toEqual({ weight: 730n, left: 0 });
    expect(asked).toEqual(["GET /rolls/r1/pool", "POST /rolls/r1/transfer", "POST /rolls/r1/transfer"]);
    // The second transfer leaves alone what the first one moves.
    expect(built.mock.calls.map((c) => c.slice(1))).toEqual([["aa", "0102ff", TO, []], ["aa", "0102ff", TO, [0, 1, 2, 3]]]);
    expect(delegations("zkas:me", "r1")).toEqual([
      { to: TO, weight_sompi: "700", txid: "relay-feed", positions: [0, 1, 2, 3] },
      { to: TO, weight_sompi: "30", txid: "relay-beef", positions: [4, 5] },
    ]);

    // No relay: nothing is posted, in either wallet mode (a payment of the wallet beside the
    // transfer would show a holder of its viewing key which votes on the roll were its), and
    // the wallet says so.
    for (const mode of [true, false]) {
      localStorage.clear();
      browser = mode;
      relay = noRelay;
      voteCarrier.mockClear();
      await expect(delegate("seed", "zkas:me", roll, TO)).rejects.toThrow(/does not post delegations/);
      expect(voteCarrier).not.toHaveBeenCalled();
      expect(delegations("zkas:me", "r1")).toEqual([]);
    }
    // With a relay a wallet that uses a wallet service delegates like any other.
    relay = (hex) => taken(`relay-${hex}`);
    expect(await delegate("seed", "zkas:me", roll, TO)).toEqual({ weight: 730n, left: 0 });
    expect(voteCarrier).not.toHaveBeenCalled();
    browser = true;

    // The relay refuses the second transfer: the first stays recorded, and the next press goes
    // on from there.
    localStorage.clear();
    relay = (hex) => (hex === "feed" ? taken("r1") : new Response(JSON.stringify({ error: "the relay is busy", code: "not_posted" }), { status: 503 }));
    await expect(delegate("seed", "zkas:me", roll, TO)).rejects.toThrow(/busy/);
    expect(delegations("zkas:me", "r1").map((d) => d.positions)).toEqual([[0, 1, 2, 3]]);
    relay = (hex) => taken(`relay-${hex}`);
    expect(await delegate("seed", "zkas:me", roll, TO)).toEqual({ weight: 30n, left: 0 });

    // An answer that never came may follow a posted transfer: its notes are not moved again.
    localStorage.clear();
    relay = () => Promise.reject(new TypeError("network"));
    await expect(delegate("seed", "zkas:me", roll, TO)).rejects.toThrow();
    expect(delegations("zkas:me", "r1")).toEqual([{ to: TO, weight_sompi: "700", txid: "", positions: [0, 1, 2, 3] }]);

    // A transfer the engine built for another roll is never posted.
    localStorage.clear();
    built.mockResolvedValue({ roll_id: "other", weight_sompi: "700", notes: 2, positions: [0, 1], left: 0, transfer_hex: "feed" });
    service();
    await expect(delegate("seed", "zkas:me", roll, TO)).rejects.toThrow(/another roll/);
    expect(asked).toEqual(["GET /rolls/r1/pool"]);
    // The service has no pool for the roll: said, nothing built.
    globalThis.fetch = vi.fn(async () => new Response("{}", { status: 409 })) as typeof fetch;
    built.mockClear();
    await expect(delegate("seed", "zkas:me", roll, TO)).rejects.toThrow();
    expect(built).not.toHaveBeenCalled();
  });
});
