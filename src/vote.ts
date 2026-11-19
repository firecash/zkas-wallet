// Coin-holder voting, client side.
//
// A vote is a BALLOT: a proof that this wallet held coins at a poll's snapshot, with the choice
// signed on this device. Nothing is spent. With a wallet service, the service proves the ballot
// from the viewing key it already has (as it proves payments) and the device signs it for the
// poll's own domain, which no chain accepts as a payment. In browser mode the page does both.
// A relay (the vote service) then posts the finished ballot on chain, where anyone can count
// it; a browser wallet can also post its own, for the transaction fee.
//
// What a posted ballot shows to everyone: its weight, its choice, and the coins it votes with
// (so a later spend of those coins can be linked to the ballot). The screen says so first.

import { api } from "./api";
import i18n from "./i18n";
import { clearnetAllowed, isOnionHost, onionBase } from "./lib/privacy";
import { readLocal, removeLocal, writeLocal } from "./lib/safestore";
import { fvkHex, pollInfo, signBallot, type Network, type PollInfo } from "./signer";
import { browserBallot, browserModeChosen, browserPostBallot, browserUnspent, browserVoteWeight } from "./webengine";

const DEFAULT_VOTE_SERVICE = "https://zkas.info/vote";

function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}

/**
 * The vote service this device may reach, or `null` when it may not reach one (Tor on and no
 * onion to ask). The service sees the ballot and the address it came from, so it is gated like
 * every other clearnet call. `vote_service` in local storage overrides the default.
 */
export function voteServiceBase(): string | null {
  const onion = onionBase();
  if (onion) return `${onion}/vote`;
  const configured = (readLocal("vote_service") ?? "").trim().replace(/\/+$/, "");
  if (configured) return isLocalUrl(configured) || isOnionHost(configured) || clearnetAllowed() ? configured : null;
  if (!clearnetAllowed()) return null;
  if (!("__TAURI_INTERNALS__" in globalThis) && typeof window !== "undefined" && window.location.hostname === "wallet.zkas.info") {
    return `${window.location.origin}/vote`;
  }
  return DEFAULT_VOTE_SERVICE;
}

/** A refusal from the vote service, with its machine-readable reason when it gave one.
 *  `status` 0 means nothing was sent. */
export class VoteServiceError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

async function serviceJson<T>(path: string, body?: unknown, timeoutMs = 20_000): Promise<T> {
  const base = voteServiceBase();
  if (base === null) throw new VoteServiceError("vote-service-unavailable-on-tor", 0, "unavailable");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? { Accept: "application/json" } : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const json = (await res.json().catch(() => null)) as (T & { error?: string; code?: string }) | null;
    if (!res.ok || json === null) throw new VoteServiceError(json?.error ?? `vote service answered ${res.status}`, res.status, json?.code);
    return json;
  } finally {
    clearTimeout(timer);
  }
}

/** One poll as the vote service lists it (`zkas-vote serve`, GET /polls). */
export interface ListedPoll {
  id: string;
  poll_hex: string;
  tip_daa: number;
  /** The service has the poll's snapshot and is counting. */
  ready: boolean;
  open: boolean;
  closed: boolean;
  final: boolean;
  /** Weight per choice, sompi, as decimal strings. */
  totals_sompi: string[];
  ballots_counted: number;
  /** The service posts ballots for this poll right now. */
  relay: boolean;
  /** The service's count has caught up with the chain (absent from an older service). */
  current?: boolean;
}

/** A listed poll with its definition decoded on this device: `info` is what the user is shown. */
export type Poll = ListedPoll & { info: PollInfo };

/** The polls the vote service lists, each checked on-device against its own definition. */
export async function listPolls(): Promise<Poll[]> {
  const listed = await serviceJson<ListedPoll[]>("/polls");
  if (!Array.isArray(listed)) throw new VoteServiceError("vote service answered something that is not a list", 0);
  const out: Poll[] = [];
  for (const p of listed) {
    // The definition is the truth; a listing whose id differs from it, or for another chain, is dropped.
    const info = await pollInfo(String(p.poll_hex ?? "")).catch(() => null);
    if (info && info.mainnet && info.id === p.id && Array.isArray(p.totals_sompi) && p.totals_sompi.length === info.choices.length) out.push({ ...p, info });
  }
  return out;
}

/** What became of the ballots this wallet posted, by carrying transaction. */
export async function ballotOutcomes(pollId: string): Promise<Map<string, { counted: boolean; reason?: string }>> {
  const detail = await serviceJson<{ ballots?: { txid: string; counted: boolean; reason?: string }[] }>(`/polls/${pollId}`);
  return new Map((detail.ballots ?? []).map((b) => [b.txid, { counted: b.counted, reason: b.reason }]));
}

// ---------------------------------------------------------------------------------------------
// What this device has done in a poll. Kept here, per wallet and poll: the chain shows a
// ballot's coins, never whose they are, so only the device knows which ballots are its own.
// ---------------------------------------------------------------------------------------------

export interface CastBallot {
  /** Tree positions of the coins in the ballot. */
  positions: number[];
  choice: number;
  weight_sompi: string;
  /** The transaction that carries it on chain, once posted. */
  txid?: string;
  /** When this device learned `txid` (ms). Cleared once the count has seen the ballot. */
  posted_at?: number;
  /** The finished ballot, kept until the count has seen it, so the same ballot can be handed in
   *  again if its transaction is never mined. */
  ballot_hex?: string;
  /** These coins had already voted in another ballot (from another device or wallet copy). */
  elsewhere?: boolean;
  /** The service's snapshot says this coin was already spent: no ballot with it can count. */
  unusable?: boolean;
  /** The payment this wallet itself made to post the ballot, and the coin that paid its fee. */
  carrier?: { txid: string; positions: number[] };
  /**
   * Handed to the relay (or to the chain) and no answer came back: it may be on chain. Its coins
   * are never put in another ballot, since the count would keep whichever came first, and the
   * entry is kept whatever choice is picked next. Handing the same ballot in again is safe: the
   * relay answers with the transaction that already carries it.
   */
  handed?: boolean;
}

const recordKey = (address: string, pollId: string) => `vote:${pollId}:${address}`;

export function castRecord(address: string, pollId: string): CastBallot[] {
  try {
    const v = JSON.parse(readLocal(recordKey(address, pollId)) ?? "[]") as unknown;
    return Array.isArray(v) ? (v as CastBallot[]).filter((b) => Array.isArray(b?.positions) && Number.isInteger(b.choice)) : [];
  } catch {
    return [];
  }
}

function saveRecord(address: string, pollId: string, record: CastBallot[]): void {
  if (record.length) writeLocal(recordKey(address, pollId), JSON.stringify(record));
  else removeLocal(recordKey(address, pollId));
}

const isDone = (b: CastBallot) => !!b.txid || !!b.elsewhere || !!b.unusable;
/** Transactions this wallet paid to post its own ballots: not "coins spent since the snapshot". */
const ownCarriers = (record: CastBallot[]) => record.flatMap((b) => (b.carrier && /^[0-9a-f]{64}$/i.test(b.carrier.txid) ? [b.carrier.txid] : []));

/** How long a posted ballot may go uncounted before it is offered to be handed in again. A
 *  mined ballot shows in the count within a minute or two. */
const UNCOUNTED_MS = 45 * 60_000;

/**
 * Bring this device's record in line with the service's count (`outcomes`, from
 * [`ballotOutcomes`]). A ballot the count has seen is settled and its copy is dropped. A ballot
 * posted long ago that a caught-up count (`countCurrent`) still has not seen was probably never
 * mined: it goes back to "handed in, no answer", so voting that choice again hands the same
 * ballot in again. Returns whether anything changed.
 */
export function settleRecord(address: string, pollId: string, outcomes: Map<string, unknown>, countCurrent: boolean, now = Date.now()): boolean {
  const record = castRecord(address, pollId);
  let changed = false;
  for (const b of record) {
    if (!b.txid || !b.ballot_hex) continue;
    if (outcomes.has(b.txid)) {
      delete b.ballot_hex;
      delete b.posted_at;
      changed = true;
    } else if (countCurrent && b.posted_at !== undefined && now - b.posted_at > UNCOUNTED_MS) {
      delete b.txid;
      delete b.posted_at;
      b.handed = true;
      changed = true;
    }
  }
  if (changed) saveRecord(address, pollId, record);
  return changed;
}
/** Its coins are spoken for: posted, voted elsewhere, or possibly posted. */
const isCommitted = (b: CastBallot) => isDone(b) || !!b.handed;
const sameCoins = (a: number[], b: number[]) => a.length === b.length && a.every((p, i) => p === b[i]);

// ---------------------------------------------------------------------------------------------
// The wallet's side: a wallet service (it proves, this device signs) or this browser's engine.
// ---------------------------------------------------------------------------------------------

interface Group {
  positions: number[];
  weight_sompi: string;
}

interface Held {
  poll_id: string;
  weight_sompi: string;
  notes: number;
  groups: Group[];
  spent_since_snapshot?: boolean;
}

/** The wallet's coins from the snapshot, grouped into ballots without the coins at `exclude`. */
async function held(pollHex: string, exclude: number[], carriers: string[]): Promise<Held> {
  if (browserModeChosen()) return browserVoteWeight(pollHex, exclude, carriers);
  try {
    return await api.voteWeight(pollHex, exclude);
  } catch (e) {
    // A 404 that walletd did not explain: the service predates voting.
    const m = e as { httpStatus?: number; walletdError?: boolean };
    if (m?.httpStatus === 404 && !m.walletdError) throw new Error(i18n.t("vote.serviceUnsupported"));
    throw e;
  }
}

export interface Standing {
  /** Everything this wallet still holds from the snapshot, sompi. */
  heldSompi: bigint;
  coins: number;
  /** Ballots this device already posted (or found already voted). */
  cast: CastBallot[];
  /** Ballots handed in whose answer never came: they may be posted. */
  unsettled: CastBallot[];
  /** Weight not voted yet, and the ballots it takes. */
  freeSompi: bigint;
  freeBallots: number;
  /** Coins spent after the snapshot count in the poll but cannot be voted from here. */
  spentSinceSnapshot: boolean;
}

/** Where this wallet stands in a poll: what it can vote with and what it already voted. */
export async function standing(address: string, poll: PollInfo, pollHex: string): Promise<Standing> {
  const record = castRecord(address, poll.id);
  const h = await held(pollHex, record.filter(isCommitted).flatMap((b) => b.positions), ownCarriers(record));
  if (h.poll_id !== poll.id) throw new Error("the wallet answered for a different poll");
  return {
    heldSompi: BigInt(h.weight_sompi),
    coins: h.notes,
    cast: record.filter((b) => !!b.txid || !!b.elsewhere),
    unsettled: record.filter((b) => b.handed && !isDone(b)),
    freeSompi: h.groups.reduce((s, g) => s + BigInt(g.weight_sompi), 0n),
    freeBallots: h.groups.length,
    spentSinceSnapshot: !!h.spent_since_snapshot,
  };
}

/** Exactly what one press of Vote casts: shown on the confirm button, then cast as shown. */
export interface VotePlan {
  pollId: string;
  choice: number;
  groups: Group[];
  weightSompi: bigint;
  /** Ballots left for a later press. */
  remaining: number;
}

/** The record without ballots that were built for another choice and never left this device
 *  (nobody has seen them); everything committed is kept. */
const recordFor = (address: string, pollId: string, choice: number) => castRecord(address, pollId).filter((b) => isCommitted(b) || b.choice === choice);

/**
 * The ballots a press of Vote for `choice` would cast: first the finished ballots for that
 * choice that are not known to be posted, as they are, then new groups of the coins no ballot
 * of this device holds (one ballot per 4 coins), at most `maxBallots` in all.
 *
 * The wallet is asked for what is left, never for "group 3" again: the grouping shifts when the
 * wallet spends a coin. Two ballots therefore never share a coin (the count would drop the later
 * one whole).
 */
export async function planVote(address: string, poll: PollInfo, pollHex: string, choice: number, maxBallots = 8): Promise<VotePlan> {
  const record = recordFor(address, poll.id, choice);
  const pending: Group[] = record.filter((b) => !isDone(b) && b.choice === choice).map((b) => ({ positions: b.positions, weight_sompi: b.weight_sompi }));
  const h = await held(pollHex, record.flatMap((b) => b.positions), ownCarriers(record));
  if (h.poll_id !== poll.id) throw new Error("the wallet answered for a different poll");
  const all = [...pending, ...h.groups];
  const groups = all.slice(0, maxBallots);
  return { pollId: poll.id, choice, groups, weightSompi: groups.reduce((s, g) => s + BigInt(g.weight_sompi), 0n), remaining: all.length - groups.length };
}

export type VoteStage = "proving" | "signing" | "posting";

export interface CastResult {
  /** Ballots posted by this call, and their weight. */
  posted: number;
  weightSompi: bigint;
  /** Ballots whose coins turned out to have voted already. */
  alreadyVoted: number;
  /** Ballots still to cast (press again). */
  remaining: number;
  /** Why this call stopped before casting everything it planned, if it did. */
  stopped?: string;
}

/** Thrown when nothing was posted. `reason` says why; a ballot finished before the failure is
 *  saved on this device and posted as it is on the next press. */
export class NotPosted extends Error {
  constructor(readonly reason: Error) {
    super(reason.message);
  }
}

/**
 * Whether a failed hand-in certainly left nothing on chain. Only an answer the vote service
 * gave itself says so: a refusal, or a failure it marks `not_posted` (busy, catching up; nothing
 * was sent). So does nothing being sent at all. A lost answer, a timeout, or a server error
 * without that mark may come after the carrier went out.
 */
const certainlyNotPosted = (e: unknown) => e instanceof VoteServiceError && (e.status === 0 || e.code === "not_posted" || (e.status >= 400 && e.status < 500));

/**
 * Cast the ballots of `plan` (from [`planVote`], shown to and confirmed by the user) for
 * `pollHex`.
 *
 * `pollHex` and the plan's choice are what the user approved on a screen built from
 * `pollInfo(pollHex)`. `relay` is the service's offer to post ballots; without it a browser
 * wallet posts its own.
 */
export async function castVote(
  seed: string,
  network: Network,
  address: string,
  pollHex: string,
  relay: boolean,
  plan: VotePlan,
  onStage?: (stage: VoteStage, ballot: number, ballots: number) => void,
): Promise<CastResult> {
  const approved = await pollInfo(pollHex);
  const choice = plan.choice;
  if (!approved.mainnet || network !== "mainnet") throw new Error("this poll belongs to another network");
  if (plan.pollId !== approved.id) throw new Error("the vote was planned for another poll");
  if (!Number.isInteger(choice) || choice < 0 || choice >= approved.choices.length) throw new Error("the poll has no such choice");
  const browser = browserModeChosen();
  const record = recordFor(address, approved.id, choice);
  // A copy: a group whose coins partly voted elsewhere is replaced by one ballot per coin below.
  const groups = [...plan.groups];
  if (groups.length === 0 && record.length === 0) throw new Error("this wallet holds no coins from the poll's snapshot");
  const fvk = browser ? "" : await fvkHex(seed);
  const out: CastResult = { posted: 0, weightSompi: 0n, alreadyVoted: 0, remaining: plan.remaining };
  // Stop here: report what went out, or throw when nothing did.
  const stop = (i: number, e: unknown): CastResult => {
    saveRecord(address, approved.id, record);
    if (out.posted === 0 && out.alreadyVoted === 0) throw new NotPosted(e as Error);
    out.remaining += groups.length - i;
    out.stopped = (e as Error)?.message ?? String(e);
    return out;
  };
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    let entry = record.find((b) => !isDone(b) && b.choice === choice && sameCoins(b.positions, g.positions));
    if (!entry) {
      // A coin another ballot of this device holds (another tab voted meanwhile) is never put in
      // a second one.
      if (record.some((b) => b.positions.some((p) => g.positions.includes(p)))) {
        return stop(i, new Error("your coins changed since you confirmed; check the amount and vote again"));
      }
      try {
        onStage?.("proving", i, groups.length);
        let ballotHex: string;
        let weight: bigint;
        if (browser) {
          const b = await browserBallot(seed, pollHex, choice, g.positions);
          if (b.poll_id !== approved.id || b.choice !== choice) throw new Error("the wallet built a different vote; nothing was posted");
          ballotHex = b.ballot_hex;
          weight = BigInt(b.weight_sompi);
        } else {
          const prep = await api.votePrepare(fvk, pollHex, choice, g.positions);
          // The service's own description of what it built is not trusted; the signer below
          // refuses anything that is not a ballot of the approved poll and choice. These are
          // the earlier, clearer errors.
          if (prep.poll_id !== approved.id || prep.choice !== choice) throw new Error("the wallet service prepared a different vote; nothing was signed");
          onStage?.("signing", i, groups.length);
          const signed = await signBallot(seed, network, pollHex, choice, prep.bundle_hex, JSON.stringify(prep.spend_auth));
          ballotHex = (await api.voteFinish(prep.session, signed.sigs)).ballot_hex;
          weight = signed.weightSompi;
        }
        // The weight confirmed on screen is the weight cast. (A coin voted on its own after its
        // group was refused carries no figure of its own: the group's was confirmed.)
        if (g.weight_sompi !== "" && weight.toString() !== g.weight_sompi) throw new Error("the ballot's weight differs from the amount you confirmed; nothing was posted");
        entry = { positions: g.positions, choice, weight_sompi: weight.toString(), ballot_hex: ballotHex };
      } catch (e) {
        return stop(i, e);
      }
      record.push(entry);
      saveRecord(address, approved.id, record);
    }
    onStage?.("posting", i, groups.length);
    const ballotHex = entry.ballot_hex!;
    // Marked before it leaves: if the answer is lost, the coins stay with this ballot.
    entry.handed = true;
    saveRecord(address, approved.id, record);
    try {
      let txid: string | null = null;
      if (relay) {
        try {
          txid = (await serviceJson<{ txid: string }>(`/polls/${approved.id}/ballot`, { ballot_hex: ballotHex }, 120_000)).txid;
        } catch (e) {
          // "no_relay": the service will not post this one. A browser wallet then posts its own.
          if (!(e instanceof VoteServiceError && e.code === "no_relay" && browser)) throw e;
        }
      }
      if (txid === null) {
        if (!browser) throw new VoteServiceError("nobody posts ballots for this poll right now", 0, "no_relay");
        // The fee is paid from a coin that has voted (this ballot's own, or an earlier one's) or
        // came after the snapshot: a snapshot coin spent before it votes could no longer vote.
        if (entry.carrier) {
          // An earlier payment for this ballot got no answer. It is counted (done), still on its
          // way (wait: a second payment would only buy a ballot the count drops), or was never
          // mined and its coin has come back (pay again).
          const counted = await ballotOutcomes(approved.id).catch(() => null);
          if (counted?.has(entry.carrier.txid)) txid = entry.carrier.txid;
          else if (await browserUnspent(entry.carrier.positions)) delete entry.carrier;
          else throw new Error("An earlier attempt to post this ballot may still be on its way. Try again in a few minutes.");
        }
        if (txid === null) {
          const voted = record.filter(isCommitted).flatMap((b) => b.positions);
          const sent = await browserPostBallot(seed, pollHex, ballotHex, voted);
          entry.carrier = { txid: sent.txid, positions: sent.positions };
          saveRecord(address, approved.id, record);
          if (sent.lost) throw new Error("The connection dropped while the ballot was being posted, so it is not known whether it went out. Try again in a few minutes.");
          txid = sent.txid;
        }
      }
      // The ballot itself stays until the count has seen it (settleRecord).
      entry.txid = txid;
      entry.posted_at = Date.now();
      delete entry.handed;
      out.posted += 1;
      out.weightSompi += BigInt(entry.weight_sompi);
    } catch (e) {
      const code = e instanceof VoteServiceError ? e.code : undefined;
      if (code === "already_voted" || code === "spent_at_snapshot") {
        // A coin of this ballot is in another counted ballot (the relay answers a copy of THIS
        // ballot with its txid), or was spent at the snapshot. The refusal does not say which
        // coin, so the others are not written off with it: each coin of the group is tried in a
        // ballot of its own, right after this one, and only a coin refused alone is set aside.
        delete entry.ballot_hex;
        delete entry.handed;
        if (entry.positions.length > 1) {
          record.splice(record.indexOf(entry), 1);
          groups.splice(i + 1, 0, ...entry.positions.map((p) => ({ positions: [p], weight_sompi: "" })));
        } else if (code === "already_voted") {
          entry.elsewhere = true;
          out.alreadyVoted += 1;
        } else {
          entry.unusable = true;
          out.stopped = (e as Error).message;
        }
      } else {
        if (certainlyNotPosted(e)) delete entry.handed;
        // The relay checked the ballot and found it invalid: it is dropped, and the next press
        // builds a new one from the same coins instead of handing this one in again.
        if (e instanceof VoteServiceError && e.status === 400) record.splice(record.indexOf(entry), 1);
        return stop(i, e);
      }
    }
    saveRecord(address, approved.id, record);
  }
  return out;
}
