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
//
// A poll's setup changes this. A sealed poll's ballot hides its choice until a reveal, published
// after the close (the relay holds it and publishes it, or this wallet does). A poll that allows
// voting again takes a new ballot of the same coins over the earlier one. A private poll is voted
// from a voter roll's pool with a vote key only this device derives, so a ballot shows nothing of
// the coins; such polls, and registering on a roll, run in this browser's own wallet engine.

import { api } from "./api";
import i18n from "./i18n";
import { clearnetAllowed, isOnionHost, onionBase } from "./lib/privacy";
import { readLocal, removeLocal, writeLocal } from "./lib/safestore";
import { bumpVoteRecordRev } from "./voteRev";
import { rememberTitles } from "./voteActivity";
import { resolveDeviceSeed } from "./lib/deviceseed";
import { hasReservation, noteTipDaa, releaseReservations, reserveCoins, reservedPositions, unreserveCoins } from "./reserve";
import { ballotSalt, fvkHex, makePoll, pollInfo, pollTextHash, registrationParts, rollInfo, signBallot, signRegistration, verifyAndSignPayment, voteAddress, signSealedBallot, type Network, type PollInfo, type RollInfo } from "./signer";
import {
  browserBallot,
  browserModeChosen,
  browserPoolBallot,
  browserPoolWeight,
  browserPostBallot,
  browserAnnounce,
  browserPostReveals,
  browserPostText,
  devicePoolTransfer,
  browserRegister,
  browserRollWeight,
  browserUnspent,
  browserVoteWeight,
} from "./webengine";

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

/** The vote service the user chose on this device ("" = the default). */
export function chosenVoteService(): string {
  return (readLocal("vote_service") ?? "").trim().replace(/\/+$/, "");
}

/**
 * Use another vote service on this device, or the default again (`""`). Anyone can run one
 * (`zkas-vote serve`); what it lists is checked on this device against each definition, and its
 * count can be checked by anyone. Only `https:` addresses, or plain `http:` to this machine or
 * to an onion service. Returns whether the address was taken.
 */
export function chooseVoteService(url: string): boolean {
  const clean = url.trim().replace(/\/+$/, "");
  if (!clean) {
    removeLocal("vote_service");
    return true;
  }
  if (!serviceUrlOk(clean)) return false;
  writeLocal("vote_service", clean);
  return true;
}

/** An address a vote service may have: `https:`, or plain `http:` to this machine or an onion service. */
function serviceUrlOk(clean: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  return parsed.protocol === "https:" || (parsed.protocol === "http:" && (isLocalUrl(clean) || isOnionHost(clean)));
}

// ---------------------------------------------------------------------------------------------
// Other counters. A vote service's count is that service's word: it can leave ballots out or
// count ones that never were. Anyone can recount from the chain (`zkas-vote tally`); a wallet
// cannot (it does not hold the chain's ballots, nor the spent set a count needs). What a wallet
// can do is ask services run by other people and compare, ballot by ballot. With one honest
// counter among them a false count shows.
// ---------------------------------------------------------------------------------------------

const COUNTERS_KEY = "vote_counters";
const MAX_COUNTERS = 5;

/** The other vote services this device compares counts with. */
export function voteCounters(): string[] {
  try {
    const v = JSON.parse(readLocal(COUNTERS_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && serviceUrlOk(s)).slice(0, MAX_COUNTERS) : [];
  } catch {
    return [];
  }
}

/** Add a counter. `false`: not an address a vote service may have, or the list is full. */
export function addVoteCounter(url: string): boolean {
  const clean = url.trim().replace(/\/+$/, "");
  const now = voteCounters();
  if (!clean || !serviceUrlOk(clean) || now.length >= MAX_COUNTERS) return false;
  if (!now.includes(clean)) writeLocal(COUNTERS_KEY, JSON.stringify([...now, clean]));
  return true;
}

export function removeVoteCounter(url: string): void {
  writeLocal(COUNTERS_KEY, JSON.stringify(voteCounters().filter((u) => u !== url)));
}

const ESCROW_KEY = "vote_counters_escrow";

/** Whether the other counters are also given this device's sealed votes to open (off unless the
 *  user turns it on: each of them then knows those choices before the close). */
export function countersHoldReveals(): boolean {
  return readLocal(ESCROW_KEY) === "1";
}

export function setCountersHoldReveals(on: boolean): void {
  if (on) writeLocal(ESCROW_KEY, "1");
  else removeLocal(ESCROW_KEY);
}

/** One counter's view of a poll, as far as a comparison needs it. */
export interface CountView {
  counted_to_daa?: number;
  final?: boolean;
  totals_sompi?: string[];
  ballots?: { txid: string; accepted_daa?: number; reveal?: boolean; counted?: boolean; sealed?: boolean; choice?: number; weight_sompi?: string; reason?: string; unchecked?: boolean }[];
}

export type CountDifference = "missing" | "weight" | "totals";

/**
 * How two counts of one poll differ, or `null` when they do not.
 *
 * Two honest counters need not be at the same height, and a ballot's standing changes as the
 * chain goes on (a later ballot replaces it, its coins move, its reveal arrives). So while either
 * count is still running only what cannot change is compared, for the stretch both have read:
 * which carriers each saw, and the weight each read from a ballot. Once both are final,
 * everything is: each ballot's standing and choice, and the totals.
 */
export function countDifference(a: CountView, b: CountView): CountDifference | null {
  const upTo = Math.min(a.counted_to_daa ?? 0, b.counted_to_daa ?? 0);
  const both = !!a.final && !!b.final;
  const index = (v: CountView) => new Map((v.ballots ?? []).filter((x) => !x.reveal && (both || (x.accepted_daa ?? 0) <= upTo)).map((x) => [x.txid, x]));
  const [ma, mb] = [index(a), index(b)];
  // A counter whose node could not judge a ballot (its anchor block's tree is gone there) says
  // so; that is not a different count.
  const unjudged = (x?: { unchecked?: boolean; reason?: string }) => !!x?.unchecked || (!!x?.reason && /anchor/i.test(x.reason) && /cannot|unchecked|no tree|keeps no/i.test(x.reason));
  for (const txid of new Set([...ma.keys(), ...mb.keys()])) {
    const [x, y] = [ma.get(txid), mb.get(txid)];
    if (!x || !y) return "missing";
    if (unjudged(x) || unjudged(y)) continue;
    if (x.weight_sompi !== undefined && y.weight_sompi !== undefined && x.weight_sompi !== y.weight_sompi) return "weight";
    if (both && (!!x.counted !== !!y.counted || (x.counted && x.choice !== y.choice))) return "weight";
  }
  if (both && JSON.stringify(a.totals_sompi ?? []) !== JSON.stringify(b.totals_sompi ?? [])) return "totals";
  return null;
}

export interface CountCheck {
  /** Counters with the same count. */
  same: number;
  /** Counters that count the poll differently, and how. */
  differ: { host: string; what: CountDifference }[];
  /** Counters that did not answer, and ones that do not count this poll. */
  silent: string[];
  absent: string[];
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Compare this poll's count at the chosen vote service with every other counter's. `null` when
 *  no other counter is set, or none may be reached (Tor mode). */
export async function checkCount(pollId: string): Promise<CountCheck | null> {
  const others = voteCounters().filter((u) => u !== voteServiceBase() && (isLocalUrl(u) || isOnionHost(u) || clearnetAllowed()));
  if (!others.length) return null;
  const mine = await serviceJson<CountView>(`/polls/${pollId}`, undefined, 60_000);
  const out: CountCheck = { same: 0, differ: [], silent: [], absent: [] };
  for (const base of others) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60_000);
    try {
      const res = await fetch(`${base}/polls/${pollId}`, { headers: { Accept: "application/json" }, signal: ctrl.signal });
      if (res.status === 404) {
        out.absent.push(hostOf(base));
        continue;
      }
      if (!res.ok) throw new Error(String(res.status));
      const what = countDifference(mine, (await res.json()) as CountView);
      if (what) out.differ.push({ host: hostOf(base), what });
      else out.same += 1;
    } catch {
      out.silent.push(hostOf(base));
    } finally {
      clearTimeout(timer);
    }
  }
  return out;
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

/** Bytes from the vote service, read with a time limit like `serviceJson`'s: a service that
 *  takes the connection and never answers would otherwise leave the vote spinning for ever. The
 *  body is read inside the limit too, since a stalled body hangs as well as a stalled answer. */
async function serviceBytes(path: string, timeoutMs = 30_000): Promise<Uint8Array> {
  const base = voteServiceBase();
  if (base === null) throw new VoteServiceError("vote-service-unavailable-on-tor", 0, "unavailable");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(base + path, { signal: ctrl.signal });
    if (!res.ok) throw new VoteServiceError(`vote service answered ${res.status}`, res.status);
    return new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    // Out of time: said as the service being down (lib/failure.ts), not as the browser's English
    // abort text. Only reads come through here, so nothing can have been posted.
    if (ctrl.signal.aborted) throw new VoteServiceError("vote service answered 0", 0, "timeout");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
/** Bytes as lowercase hex. One table lookup per byte into one array joined once: a pool of a
 *  few MB as one string per byte was a memory spike on a cheap phone. */
export function hexOf(bytes: Uint8Array): string {
  const out = new Array<string>(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = HEX[bytes[i]];
  return out.join("");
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
  /** Sealed polls: ballots not revealed yet and their weight (sompi, decimal string). */
  ballots_sealed?: number;
  sealed_sompi?: string;
  /** Everything that existed at the snapshot (sompi, decimal string): what turnout is a share of.
   *  Absent when the service's node no longer answers for that block. */
  supply_sompi?: string;
  /** The service holds the poll's full proposal text. */
  has_text?: boolean;
  /** Not in the service's list: shown because this device opened it by its id. */
  unlisted?: boolean;
}

/** A listed poll with its definition decoded on this device: `info` is what the user is shown. */
export type Poll = ListedPoll & { info: PollInfo };

// Polls this device opened by id: a poll announced on chain is counted by the service before it
// shows in the list (it is listed once holders second it), and its id is enough to vote in it.
const OPENED_KEY = "vote_opened";
const MAX_OPENED = 20;
const isPollId = (s: string) => /^[0-9a-f]{64}$/.test(s);

/** The ids this device opened, newest first. */
export function openedPolls(): string[] {
  try {
    const v = JSON.parse(readLocal(OPENED_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && isPollId(s)).slice(0, MAX_OPENED) : [];
  } catch {
    return [];
  }
}

/** Open a poll by its id: kept only if the service knows it and its definition has that id. */
export async function openPoll(id: string): Promise<void> {
  const clean = id.trim().toLowerCase();
  if (!isPollId(clean)) throw new VoteServiceError("not a poll id", 0, "unknown");
  const p = await serviceJson<ListedPoll>(`/polls/${clean}`);
  const info = await pollInfo(String(p.poll_hex ?? "")).catch(() => null);
  if (!info || !info.mainnet || info.id !== clean) throw new VoteServiceError("the service answered for another poll", 0, "unknown");
  writeLocal(OPENED_KEY, JSON.stringify([clean, ...openedPolls().filter((x) => x !== clean)].slice(0, MAX_OPENED)));
}

export function forgetOpenedPoll(id: string): void {
  writeLocal(OPENED_KEY, JSON.stringify(openedPolls().filter((x) => x !== id)));
}

// ---------------------------------------------------------------------------------------------
// Making a poll. A poll states the chain's facts at its snapshot block; a wallet has no node to
// read them from, so it takes the snapshot a vote service offers (`GET /snapshot`). Those facts
// are the service's word: a poll made from wrong ones is refused by every counter that checks
// it, so the worst a lying service does is waste the announcement's fee. The definition is made
// by the device's signer, shown as the device decodes it, and announced on chain in a payment
// this wallet pays for; a service that lists announced polls then counts it.
// ---------------------------------------------------------------------------------------------

export interface SnapshotOffer {
  block: string;
  daa: number;
  leaves: number;
  root: string;
  nullifiers: number;
  spent_hash: string;
  tip_daa: number;
  /** Whether this service lists polls announced on chain, what an announcement must have paid
   *  for that, and the weight that must vote in it before it shows in the list. */
  lists_announced: boolean;
  announced_min_fee_sompi: string;
  announced_min_weight_sompi: string;
}

/** The snapshot the vote service offers to make polls at (for a poll voted from a roll's pool:
 *  that pool's facts); `"preparing"` while the service is still building it (minutes after it
 *  starts, and once a day), `null` when it offers none. */
export async function snapshotOffer(rollId?: string): Promise<SnapshotOffer | "preparing" | null> {
  try {
    const o = await serviceJson<SnapshotOffer>(rollId ? `/rolls/${rollId}/snapshot` : "/snapshot", undefined, 120_000);
    return typeof o?.block === "string" && Number.isSafeInteger(o.daa) && Number.isSafeInteger(o.tip_daa) ? o : null;
  } catch (e) {
    return /being prepared/i.test((e as Error).message) ? "preparing" : null;
  }
}

export interface PollDraft {
  title: string;
  choices: string[];
  /** How long voting runs, in days; `null`: the poll never closes (it then counts, at any time,
   *  the coins still unspent, and a holder may vote again). */
  days: number | null;
  /** Choices stay hidden until the close; reveals count for a day after it. */
  sealed: boolean;
  /** A later ballot of the same coins replaces the earlier one. */
  revote: boolean;
  /** Coins must stay unspent until the close for their ballot to count. */
  hold: boolean;
  /** The weight that must be counted for the result to stand, in ZKAS ("" for none). */
  quorumZkas: string;
  /** The full proposal ("" for none). */
  text: string;
  /** A voter roll's id: the poll is voted, privately, from that roll's pool (the offer is then
   *  that pool's). Such a poll closes, and holds no coins (the roll does that). */
  roll?: string;
}

/** From the service's tip to the opening: the announcement has to be mined and listed first. */
const OPEN_DELAY_DAA = 900;
/** How long reveals of a sealed poll count after its close. */
const REVEAL_WINDOW_DAA = 86_400;
const DAA_PER_DAY = 86_400;

const hexOfText = (text: string) => Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, "0")).join("");

/** A whole or decimal amount of ZKAS as sompi; `null` when it is not an amount. */
export function zkasToSompi(text: string): bigint | null {
  const m = /^(\d{1,11})(?:\.(\d{1,8}))?$/.exec(text.trim());
  return m ? BigInt(m[1]) * 100_000_000n + BigInt((m[2] ?? "").padEnd(8, "0")) : null;
}

/**
 * The poll `draft` describes at the offered snapshot, made on the device. Returns its bytes, what
 * the device reads back from them (what the confirm screen shows), and the fee its announcement
 * pays. Throws with the reason when the draft is not a poll.
 */
export async function draftPoll(draft: PollDraft, offer: SnapshotOffer, network: Network = "mainnet"): Promise<{ pollHex: string; info: PollInfo; feeSompi: bigint }> {
  if (draft.roll && draft.days === null) throw new Error("a poll voted from a roll closes");
  const never = draft.days === null;
  const open = offer.tip_daa + OPEN_DELAY_DAA;
  const close = never ? null : open + Math.round(draft.days! * DAA_PER_DAY);
  const quorum = draft.quorumZkas.trim() ? zkasToSompi(draft.quorumZkas) : 0n;
  if (quorum === null) throw new Error("the quorum is not an amount of ZKAS");
  const pollHex = await makePoll(network, {
    snapshot: { block: offer.block, daa: offer.daa, leaves: offer.leaves, root: offer.root, nullifiers: offer.nullifiers, spent_hash: offer.spent_hash },
    title: draft.title,
    choices: draft.choices.map((c) => c.trim()).filter((c) => c),
    open_daa: open,
    close_daa: close,
    min_weight_sompi: "1",
    text_hex: draft.text.trim() ? hexOfText(draft.text.trim()) : undefined,
    // A poll that never closes counts coins while they are unspent, anchored anywhere, and the
    // latest ballot of a coin: the only setup under which its count stays true as coins move.
    revote: never || draft.revote,
    hold: never ? "unspent" : draft.hold && !draft.roll ? "close" : "none",
    any_anchor: never,
    reveal_until: !never && draft.sealed ? close! + REVEAL_WINDOW_DAA : null,
    quorum_sompi: quorum > 0n ? quorum.toString() : null,
    roll: draft.roll ?? null,
  });
  const info = await pollInfo(pollHex);
  let fee = 0n;
  try {
    fee = offer.lists_announced ? BigInt(offer.announced_min_fee_sompi) : 0n;
  } catch {
    fee = 0n;
  }
  return { pollHex, info, feeSompi: fee };
}

/**
 * [`servicePost`] for something about a poll that is not a ballot (its announcement, its text),
 * paid by preference with a coin that cannot vote in the poll: a coin from the snapshot that pays
 * leaves the wallet, and its maker could then not vote with it. The wallet service is first asked
 * to leave this wallet's snapshot coins alone; when no other coin can pay, one of them does. (The
 * browser engine makes the same choice itself.)
 */
async function servicePostSparing(seed: string, network: Network, kind: "poll" | "text", idHex: string, bodyHex: string, pollHex: string, feeSompi = 0n) {
  const kept = reservedPositions(await fvkHex(seed));
  const voting = await api
    .voteWeight(pollHex, [])
    .then((w) => w.groups.flatMap((g) => g.positions))
    .catch(() => [] as number[]);
  if (voting.length) {
    try {
      return await servicePost(seed, network, kind, idHex, bodyHex, [...new Set([...kept, ...voting])], feeSompi);
    } catch (e) {
      // Only its refusal for want of another coin (or of room in the list) is tried again.
      if (!/only (settled )?coins that cover it|no settled coin|too many avoid_positions/.test((e as Error)?.message ?? "")) throw e;
    }
  }
  return servicePost(seed, network, kind, idHex, bodyHex, kept, feeSompi);
}

const PENDING_TEXT = (pollId: string) => `vote_text_pending:${pollId}`;

/** The proposal text of a poll this device announced that it has not published yet. */
export function pendingText(pollId: string): string | null {
  return readLocal(PENDING_TEXT(pollId));
}

/**
 * Announce a poll made by [`draftPoll`], paying `feeSompi` (at least; never under the network's
 * minimum), and keep it among the polls this device opened. With a proposal text, the text is
 * kept on the device until [`publishText`] has posted it. Returns the poll's id.
 */
export async function announcePoll(seed: string, pollHex: string, text: string, feeSompi: bigint, network: Network = "mainnet"): Promise<string> {
  const info = await pollInfo(pollHex);
  const sent = browserModeChosen() ? await browserAnnounce(seed, pollHex, feeSompi.toString()) : await servicePostSparing(seed, network, "poll", info.id, pollHex, pollHex, feeSompi);
  // Remembered also when the answer was lost: the announcement may have gone out, and the poll
  // then shows here by itself.
  writeLocal(OPENED_KEY, JSON.stringify([info.id, ...openedPolls().filter((x) => x !== info.id)].slice(0, MAX_OPENED)));
  if (text.trim()) writeLocal(PENDING_TEXT(info.id), text.trim());
  if (sent.lost) throw new Error("The connection dropped while the poll was being announced. Look for it in the list in a few minutes before announcing it again.");
  return info.id;
}

/** Publish the proposal text this device keeps for a poll it announced. `false`: none kept. */
export async function publishText(seed: string, pollHex: string, network: Network = "mainnet"): Promise<boolean> {
  const info = await pollInfo(pollHex);
  const text = pendingText(info.id);
  if (!text) return false;
  const textHex = hexOfText(text);
  if ((await pollTextHash(textHex)) !== info.text_hash) {
    removeLocal(PENDING_TEXT(info.id));
    return false;
  }
  const dropped = "The connection dropped while the text was being published. Try again in a few minutes.";
  const sent = browserModeChosen() ? await browserPostText(seed, pollHex, textHex) : await servicePostSparing(seed, network, "text", info.id, textHex, pollHex);
  if (sent.lost) throw new Error(dropped);
  removeLocal(PENDING_TEXT(info.id));
  return true;
}

/** The polls the vote service lists, each checked on-device against its own definition, then
 *  the ones this device opened by id that the list does not hold yet. */
export async function listPolls(): Promise<Poll[]> {
  const inList = await serviceJson<ListedPoll[]>("/polls");
  if (!Array.isArray(inList)) throw new VoteServiceError("vote service answered something that is not a list", 0);
  const listed: ListedPoll[] = [...inList];
  for (const id of openedPolls()) {
    if (inList.some((p) => p.id === id)) continue;
    const p = await serviceJson<ListedPoll>(`/polls/${id}`).catch(() => null);
    if (p && p.id === id) listed.push({ ...p, unlisted: true });
  }
  const out: Poll[] = [];
  for (const p of listed) {
    noteTipDaa(p.tip_daa);
    // The definition is the truth; a listing whose id differs from it, or for another chain, is dropped.
    const info = await pollInfo(String(p.poll_hex ?? "")).catch(() => null);
    if (info && info.mainnet && info.id === p.id && Array.isArray(p.totals_sompi) && p.totals_sompi.length === info.choices.length) out.push({ ...p, info });
  }
  rememberTitles(out);
  return out;
}

/** What became of the ballots this wallet posted, by carrying transaction. */
export async function ballotOutcomes(pollId: string): Promise<Map<string, { counted: boolean; sealed?: boolean; reason?: string }>> {
  const detail = await serviceJson<{ ballots?: { txid: string; counted: boolean; sealed?: boolean; reason?: string }[] }>(`/polls/${pollId}`);
  // `sealed`: on chain and valid, waiting for its reveal (neither counted nor refused).
  return new Map((detail.ballots ?? []).map((b) => [b.txid, { counted: b.counted, sealed: b.sealed, reason: b.reason }]));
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
  carrier?: { txid: string; positions: number[]; at?: number };
  /**
   * Handed to the relay (or to the chain) and no answer came back: it may be on chain. Its coins
   * are never put in another ballot, since the count would keep whichever came first, and the
   * entry is kept whatever choice is picked next. Handing the same ballot in again is safe: the
   * relay answers with the transaction that already carries it.
   */
  handed?: boolean;
  /** Sealed polls: what opens the ballot after the close. Kept until it is published. */
  reveal_hex?: string;
  /** The reveal is published (by this wallet) or held by the relay that posted the ballot. */
  revealed?: boolean;
  /** A later ballot of the same coins replaced this one (polls that allow voting again). */
  replaced?: boolean;
  /** Other vote services that hold this ballot's reveal too ([`spreadReveals`]). */
  escrows?: string[];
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
  bumpVoteRecordRev();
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
/** Its coins are spoken for: posted, voted elsewhere, or possibly posted, and not replaced. */
const isCommitted = (b: CastBallot) => (isDone(b) || !!b.handed) && !b.replaced;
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
  /** Ballots it takes to vote with every coin. A wallet service lists at most 256 groups; this
   *  is the full count (absent from an older service, and from this browser's engine, which
   *  lists them all). */
  ballots?: number;
  spent_since_snapshot?: boolean;
  /** Private polls: weight in odd-sized pool notes that is left out (sompi). */
  odd_left_out?: string;
  /** Private polls: a ballot offered here carries an odd-sized note, whose weight can point at its owner. */
  exposes?: boolean;
  /** Settled coins newer than the tree the groups are taken at: they vote nothing here and can
   *  pay a vote transaction's fee without costing a vote (smallest first). Absent from a wallet
   *  service that predates them and from this browser's engine. */
  payers?: Coin[];
  /** The smallest coin of the groups that covers `carrier_fee_sompi`. */
  fee_coin?: Coin | null;
  /** The most one vote transaction's fee can be, sompi. */
  carrier_fee_sompi?: string;
  /** Coins too new to vote here (a payment's change included), sompi, and how many. */
  later_sompi?: string;
  later_notes?: number;
  /** Polls that take later anchors: about when the newest of those coins can vote, seconds. */
  later_ready_secs?: number | null;
  /** The DAA score of the tree the groups are taken at (the snapshot, or a later checkpoint). */
  at_daa?: number;
}

/** A coin as the wallet service names it. */
interface Coin {
  position: number;
  value_sompi: string;
}

/**
 * Who pays for posting this wallet's ballots, decided before anything is proven.
 *
 * - `relay`: the vote service posts them (or nothing is posted from here: a private poll).
 * - `ownCoins`: the poll does not keep voted coins, so a coin that has voted pays.
 * - `payers`: settled coins that are not voting pay, one per part (`parts` of them now).
 * - `setAside`: every settled coin is voting and the poll keeps voted coins unspent, so the
 *   smallest one that covers the fee stays out of this vote and pays (one part per press).
 * - `noFeeCoin`: nothing can pay without taking a vote back (one coin, or none covers the fee).
 * - `unknown`: this browser's engine or an older wallet service; the posting step decides.
 */
export type FeePlan =
  | { kind: "relay" }
  | { kind: "ownCoins" }
  | { kind: "payers"; parts: number }
  | { kind: "setAside"; position: number; sompi: bigint }
  | { kind: "noFeeCoin" }
  | { kind: "unknown" };

export function feePlanFor(
  poll: PollInfo,
  selfPost: boolean,
  h: { groups: { positions: number[] }[]; payers?: Coin[]; fee_coin?: Coin | null; carrier_fee_sompi?: string },
  reserved: number[],
): FeePlan {
  if (!selfPost || poll.roll) return { kind: "relay" };
  if ((poll.hold ?? "none") === "none") return { kind: "ownCoins" };
  // This browser's engine and walletd both name the coins that can pay; one that predates
  // that leaves it to the posting step, as before.
  if (!Array.isArray(h.payers)) return { kind: "unknown" };
  const kept = new Set(reserved);
  const fee = BigInt(h.carrier_fee_sompi ?? "0");
  const usable = h.payers.filter((c) => !kept.has(c.position) && BigInt(c.value_sompi) >= fee);
  if (usable.length) return { kind: "payers", parts: usable.length };
  const coin = h.fee_coin;
  // In a poll that takes a new vote over an earlier one, the smallest coin may be one that is
  // kept for its earlier vote: the posting step then finds a coin, as before.
  if (coin && kept.has(coin.position)) return { kind: "unknown" };
  const voting = h.groups.reduce((n, g) => n + g.positions.length, 0);
  if (coin && !kept.has(coin.position) && voting >= 2) return { kind: "setAside", position: coin.position, sompi: BigInt(coin.value_sompi) };
  return { kind: "noFeeCoin" };
}

/** Ballots needed for every free coin: the wallet's own count when it gave one (it lists at most
 *  256 groups), else the groups it listed. */
const ballotCount = (h: Held) => Math.max(h.groups.length, Number.isSafeInteger(h.ballots) ? (h.ballots as number) : 0);

/** A private poll's pool records, from the vote service, as hex: what this device replays with
 *  its vote key to find its pool notes (it never asks anyone which note is about to vote). The
 *  engine checks them against the poll's pool root. */
async function poolRecords(pollId: string): Promise<string> {
  // A pool can be large (a record per registered note): more time than a JSON answer.
  return hexOf(await serviceBytes(`/polls/${pollId}/pool`, 120_000));
}

/** The service's text does not hash to what the poll carries. */
export class ProposalMismatch extends Error {}

/**
 * A poll's full proposal text from the vote service, returned only if it is the text the poll
 * was defined with: its hash is computed on this device and compared with the definition's.
 */
export async function proposalText(poll: PollInfo): Promise<string> {
  const bytes = await serviceBytes(`/polls/${poll.id}/text`);
  if (bytes.length > 256 * 1024) throw new ProposalMismatch("too long");
  const hex = hexOf(bytes);
  if ((await pollTextHash(hex)) !== poll.text_hash) throw new ProposalMismatch("hash");
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/** The wallet's coins from the snapshot (or, in a private poll, its pool notes), grouped into
 *  ballots without the positions at `exclude`. */
async function held(pollHex: string, exclude: number[], carriers: string[], info?: PollInfo, address?: string, oddToo = false): Promise<Held> {
  if (info?.roll) {
    // From the roll's pool: built on this device in every mode (the vote key never leaves it).
    const seed = await resolveDeviceSeed(address ?? "");
    const w = await browserPoolWeight(seed, pollHex, await poolRecords(info.id), exclude);
    if (!w.each) return w;
    // One pool note per ballot: a ballot shows its notes together and their sum, which would
    // tie a wallet's standard-size notes back into its amount. A wallet that registered standard
    // sizes leaves its odd-sized remainder out unless the user says otherwise: that note's size
    // can point at the wallet, and its choice with it.
    const hides = w.each.some((n) => n.standard);
    const free = w.each.filter((n) => n.free);
    const use = free.filter((n) => oddToo || !hides || n.standard);
    const left = free.filter((n) => !use.includes(n)).reduce((s, n) => s + BigInt(n.weight_sompi), 0n);
    return {
      ...w,
      groups: use.map((n) => ({ positions: [n.position], weight_sompi: n.weight_sompi })),
      odd_left_out: left.toString(),
      exposes: use.some((n) => !n.standard),
    };
  }
  if (browserModeChosen()) return browserVoteWeight(pollHex, exclude, carriers);
  try {
    // The coins kept for a vote of this wallet (an earlier vote in a poll that takes a new one)
    // still vote, but are never offered to pay the posting fee.
    return await api.voteWeight(pollHex, exclude, address ? reservedPositions(address) : []);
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
  /** Private polls: weight in odd-sized pool notes that is left out of the vote (sompi). */
  oddLeftOutSompi: bigint;
  /** Private polls: what is offered includes an odd-sized note (its weight can point at its owner). */
  exposes: boolean;
  /** Coins too new to vote here (a payment's change included), sompi. */
  laterSompi: bigint;
  /** A poll that takes later anchors: about when those coins can vote, seconds (null: unknown). */
  laterReadySecs: number | null;
  /** The wallet votes at a checkpoint after the snapshot (a poll that takes later anchors). */
  anchorLater: boolean;
  /** Who pays for posting (see [`FeePlan`]). */
  fee: FeePlan;
}

/** Where this wallet stands in a poll: what it can vote with and what it already voted. */
export async function standing(address: string, poll: PollInfo, pollHex: string, oddToo = false, selfPost = false): Promise<Standing> {
  const record = castRecord(address, poll.id);
  // In a poll that allows voting again every coin stays free: a new ballot for another choice
  // replaces the earlier one. (Counting voted coins as taken left such a poll with nothing to
  // vote with after the first vote, so the choices were never offered again.)
  const h = await held(pollHex, poll.revote ? [] : record.filter(isCommitted).flatMap((b) => b.positions), ownCarriers(record), poll, address, oddToo);
  if (h.poll_id !== poll.id) throw new Error("the wallet answered for a different poll");
  return {
    oddLeftOutSompi: BigInt(h.odd_left_out ?? "0"),
    exposes: !!h.exposes,
    heldSompi: BigInt(h.weight_sompi),
    coins: h.notes,
    cast: record.filter((b) => (!!b.txid || !!b.elsewhere) && !b.replaced),
    unsettled: record.filter((b) => b.handed && !isDone(b)),
    // The weight of the LISTED groups: a wallet of more than 256 ballots votes the rest on a
    // later press, once these are taken. The count is the whole of it.
    freeSompi: h.groups.reduce((s, g) => s + BigInt(g.weight_sompi), 0n),
    freeBallots: ballotCount(h),
    spentSinceSnapshot: !!h.spent_since_snapshot,
    laterSompi: BigInt(h.later_sompi ?? "0"),
    laterReadySecs: typeof h.later_ready_secs === "number" ? h.later_ready_secs : null,
    anchorLater: typeof h.at_daa === "number" && h.at_daa > poll.snapshot_daa,
    fee: feePlanFor(poll, selfPost, h, reservedPositions(address)),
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
  /** A coin kept out of this vote to pay the posting fee ([`FeePlan`] `setAside`). */
  feeCoin?: { position: number; sompi: bigint };
  /** Nothing can pay the posting fee without taking a vote back: nothing is offered. */
  feeBlocked?: boolean;
  /** Fewer parts than are free go in this press: each needs its own settled fee coin. */
  feeLimited?: boolean;
}

/** The record without ballots that were built for another choice and never left this device
 *  (nobody has seen them); everything committed is kept. */
const recordFor = (address: string, pollId: string, choice: number) => castRecord(address, pollId).filter((b) => isCommitted(b) || b.choice === choice);

/** The positions a new ballot for `choice` may not use. In a poll that allows voting again,
 *  coins committed to ANOTHER choice may vote again (the new ballot replaces the old one). */
// A finished ballot of this choice that is waiting to be posted holds its coins too: they were
// offered again as fresh coins (and one of them as the coin to pay the fee with, which the
// posting step then refused, since that coin votes in the waiting ballot).
const takenFor = (record: CastBallot[], choice: number, revote: boolean) =>
  record.filter((b) => (revote ? b.choice === choice && !b.replaced : true)).flatMap((b) => b.positions);

/**
 * The ballots a press of Vote for `choice` would cast: first the finished ballots for that
 * choice that are not known to be posted, as they are, then new groups of the coins no ballot
 * of this device holds (one ballot per 4 coins), at most `maxBallots` in all.
 *
 * The wallet is asked for what is left, never for "group 3" again: the grouping shifts when the
 * wallet spends a coin. Two ballots therefore never share a coin (the count would drop the later
 * one whole).
 */
export async function planVote(
  address: string,
  poll: PollInfo,
  pollHex: string,
  choice: number,
  maxBallots = 8,
  oddToo = false,
  /** This wallet posts the ballots itself (no relay takes them): the plan then fits what can pay
   *  the fees. Left out: as before, the posting step finds a coin. */
  selfPost?: boolean,
): Promise<VotePlan> {
  const record = recordFor(address, poll.id, choice);
  const pending: Group[] = record.filter((b) => !isDone(b) && !b.replaced && b.choice === choice).map((b) => ({ positions: b.positions, weight_sompi: b.weight_sompi }));
  const taken = takenFor(record, choice, !!poll.revote);
  let h = await held(pollHex, taken, ownCarriers(record), poll, address, oddToo);
  if (h.poll_id !== poll.id) throw new Error("the wallet answered for a different poll");
  // Who pays: decided here, before anything is proven (the posting step used to find out, after
  // a phone had spent minutes proving, that every coin that could pay was voting).
  let feeCoin: VotePlan["feeCoin"];
  let fits = Number.POSITIVE_INFINITY;
  if (selfPost !== undefined) {
    const fee = feePlanFor(poll, selfPost, h, reservedPositions(address));
    if (fee.kind === "noFeeCoin") return { pollId: poll.id, choice, groups: [], weightSompi: 0n, remaining: pending.length + ballotCount(h), feeBlocked: true };
    if (fee.kind === "setAside") {
      feeCoin = { position: fee.position, sompi: fee.sompi };
      h = await held(pollHex, [...taken, fee.position], ownCarriers(record), poll, address, oddToo);
      if (h.poll_id !== poll.id) throw new Error("the wallet answered for a different poll");
      fits = 1;
    } else if (fee.kind === "payers") fits = fee.parts;
  }
  // Ballots holding a coin no other vote depends on go first: when this wallet posts its own
  // ballots, only such a coin may pay a fee, and only once it has voted. (A wallet whose first
  // ballot held nothing but kept coins could not pay for any of them.)
  const kept = new Set(reservedPositions(address));
  const free = (g: Group) => g.positions.some((p) => !kept.has(p));
  const fresh = [...h.groups].sort((a, b) => Number(free(b)) - Number(free(a)));
  const all = [...pending, ...fresh];
  const groups = all.slice(0, Math.min(maxBallots, fits));
  // Left for later presses: the wallet's real count, not the at most 256 groups it listed (a
  // wallet of 1,200 coins was told "248 more parts" after 8 of its 301 went out).
  const remaining = pending.length + ballotCount(h) - groups.length;
  return {
    pollId: poll.id,
    choice,
    groups,
    weightSompi: groups.reduce((s, g) => s + BigInt(g.weight_sompi), 0n),
    remaining: Math.max(0, remaining),
    ...(feeCoin ? { feeCoin } : {}),
    ...(groups.length < Math.min(maxBallots, all.length) ? { feeLimited: true } : {}),
  };
}

export type VoteStage = "proving" | "signing" | "posting";

/** Most this wallet signs away as the fee of one vote transaction (1 ZKAS; they cost about 0.2). */
const MAX_CARRIER_FEE = 100_000_000n;
/** After this long, a carrier whose outcome was unknown and that the count has not seen is paid
 *  for again (a second carrier of the same ballot costs a fee and is never counted twice). */
const CARRIER_RETRY_MS = 20 * 60_000;

/**
 * Post a ballot-box message (a finished ballot, reveals, a registration) from a wallet that uses
 * a wallet service: the service prepares an ordinary payment that carries it, this device checks
 * that the payment moves nothing but a bounded fee (every output returns to the wallet or is
 * worth nothing) and signs it. Throws `VoteServiceError("not_posted")` when nothing went out;
 * answers `lost` when the submit got no answer.
 */
async function servicePost(
  seed: string,
  network: Network,
  kind: "ballot" | "reveals" | "registration" | "poll" | "text",
  idHex: string,
  bodyHex: string,
  avoid: number[],
  /** A fee to pay at least (an announcement's price). The device signs up to it, or up to the
   *  bound for any vote transaction when that is more. */
  feeSompi = 0n,
): Promise<{ txid: string; positions: number[]; lost?: boolean }> {
  const notPosted = (e: unknown) => new VoteServiceError((e as Error)?.message ?? String(e), 0, "not_posted");
  const maxFee = feeSompi > MAX_CARRIER_FEE ? feeSompi : MAX_CARRIER_FEE;
  const fvk = await fvkHex(seed);
  const prep = await (feeSompi > 0n ? api.voteCarrier(fvk, kind, idHex, bodyHex, avoid, Number(feeSompi)) : api.voteCarrier(fvk, kind, idHex, bodyHex, avoid)).catch((e: unknown) => {
    // A 404 the wallet service did not explain: it predates posting vote transactions.
    const m = e as { httpStatus?: number; walletdError?: boolean };
    throw notPosted(m?.httpStatus === 404 && !m.walletdError ? new Error(i18n.t("vote.serviceUnsupported")) : e);
  });
  if (BigInt(prep.fee_sompi_exact) > maxFee) throw notPosted(new Error("the wallet service asked for a larger fee than this wallet signs for a vote; nothing was signed"));
  const sigs = await verifyAndSignPayment(seed, network, prep.to, 0n, maxFee, prep.bundle_hex, JSON.stringify(prep.disclosure), JSON.stringify(prep.spend_auth)).catch((e: unknown) => {
    throw notPosted(e);
  });
  try {
    return { txid: (await api.submit(prep.session, sigs)).txid, positions: prep.positions };
  } catch (e) {
    // As a payment's submit is read (src/noncustodial.ts): no answer, an answer the wallet
    // service marks as unknown, or a proxy's error may all have followed a broadcast. Any other
    // answer is the service's own refusal: nothing went out.
    const m = e as { timedOut?: boolean; unreachable?: boolean; outcomeUnknown?: boolean; notWalletd?: boolean; httpStatus?: number; txid?: string };
    const proxyAnswered = !!m?.notWalletd && ((m.httpStatus ?? 0) >= 500 || (m.httpStatus ?? 0) < 300);
    // The transaction's id covers its signatures, so only the wallet service can name it; when
    // no answer came at all it stays unknown (""), and the count is asked about the ballot.
    if (m?.timedOut || m?.unreachable || m?.outcomeUnknown || proxyAnswered) return { txid: m?.txid ?? "", positions: prep.positions, lost: true };
    throw notPosted(e);
  }
}

/** The transaction that carries this exact ballot, if the vote service's count has seen it. A
 *  service answers this for a ballot already on chain whether or not it relays; for one it has
 *  not seen it refuses (or, if it relays and the ballot is one it takes, posts it). */
async function carrierOf(pollId: string, ballotHex: string): Promise<string | null> {
  try {
    const r = await serviceJson<{ txid?: string; already_posted?: boolean }>(`/polls/${pollId}/ballot`, { ballot_hex: ballotHex }, 60_000);
    return typeof r.txid === "string" && r.txid ? r.txid : null;
  } catch {
    return null;
  }
}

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

/** Thrown when nothing was posted. `reason` says why. `saved`: a finished ballot is kept on this
 *  device and posted as it is on the next press (false when the failure came before any ballot
 *  was built, and there is nothing to keep). */
export class NotPosted extends Error {
  constructor(
    readonly reason: Error,
    readonly saved = false,
  ) {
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
  /** Sealed polls: keep the reveal on this device. No relay is handed the choice; the wallet
   *  posts the ballot itself and the user reveals after the close. */
  keepReveal = false,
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
  // As in planVote, and here for ballots kept from an earlier press too: a ballot holding a
  // coin no other vote depends on goes first, so its coin can pay for the rest.
  const keptCoins = new Set(reservedPositions(address));
  const hasFree = (g: Group) => g.positions.some((p) => !keptCoins.has(p));
  groups.sort((a, b) => Number(hasFree(b)) - Number(hasFree(a)));
  if (groups.length === 0 && record.length === 0) throw new Error("this wallet holds no coins from the poll's snapshot");
  const fvk = browser ? "" : await fvkHex(seed);
  // A poll that holds its coins: the coins of every ballot handed in are kept out of payments
  // (src/reserve.ts) for as long as the hold runs. The paying side knows the wallet by its
  // address (this browser's engine) or its viewing key (a wallet service).
  const hold = approved.roll ? "none" : (approved.hold ?? "none");
  const keepKey = browser ? address : fvk;
  const keepRef = `poll:${approved.id}`;
  const keepUntil = hold === "close" ? approved.close_daa : typeof hold === "number" ? hold : null;
  const records = approved.roll ? await poolRecords(approved.id) : "";
  const revote = !!approved.revote;
  const out: CastResult = { posted: 0, weightSompi: 0n, alreadyVoted: 0, remaining: plan.remaining };
  // Stop here: report what went out, or throw when nothing did.
  const stop = (i: number, e: unknown): CastResult => {
    saveRecord(address, approved.id, record);
    if (out.posted === 0 && out.alreadyVoted === 0) {
      const saved = record.some((b) => !!b.ballot_hex && !isDone(b) && !b.replaced && b.choice === choice);
      throw new NotPosted(e as Error, saved);
    }
    out.remaining += groups.length - i;
    out.stopped = (e as Error)?.message ?? String(e);
    return out;
  };
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    let entry = record.find((b) => !isDone(b) && !b.replaced && b.choice === choice && sameCoins(b.positions, g.positions));
    if (!entry) {
      // A coin another ballot of this device holds (another tab voted meanwhile) is never put in
      // a second one, unless the poll takes a new ballot over an earlier one of another choice.
      if (record.some((b) => !b.replaced && (!revote || b.choice === choice) && b.positions.some((p) => g.positions.includes(p)))) {
        return stop(i, new Error("your coins changed since you confirmed; check the amount and vote again"));
      }
      try {
        onStage?.("proving", i, groups.length);
        let ballotHex: string;
        let weight: bigint;
        let reveal: string | undefined;
        if (browser || approved.roll) {
          const b = approved.roll ? await browserPoolBallot(seed, pollHex, records, choice, g.positions) : await browserBallot(seed, pollHex, choice, g.positions);
          if (b.poll_id !== approved.id || b.choice !== choice) throw new Error("the wallet built a different vote; nothing was posted");
          ballotHex = b.ballot_hex;
          weight = BigInt(b.weight_sompi);
          reveal = b.reveal_hex ?? undefined;
        } else {
          // A sealed poll: the salt comes from the seed, here; the service learns the choice, as
          // it does for any ballot it proves, and the posted ballot shows neither.
          const salt = approved.sealed ? await ballotSalt(seed, pollHex, g.positions) : undefined;
          const prep = await api.votePrepare(fvk, pollHex, choice, g.positions, salt);
          // The service's own description of what it built is not trusted; the signer below
          // refuses anything that is not a ballot of the approved poll and choice. These are
          // the earlier, clearer errors.
          if (prep.poll_id !== approved.id || prep.choice !== choice) throw new Error("the wallet service prepared a different vote; nothing was signed");
          onStage?.("signing", i, groups.length);
          const signed = salt
            ? await signSealedBallot(seed, network, pollHex, choice, salt, prep.bundle_hex, JSON.stringify(prep.spend_auth))
            : await signBallot(seed, network, pollHex, choice, prep.bundle_hex, JSON.stringify(prep.spend_auth));
          const fin = await api.voteFinish(prep.session, signed.sigs);
          ballotHex = fin.ballot_hex;
          reveal = fin.reveal_hex;
          weight = signed.weightSompi;
        }
        if (approved.sealed && !reveal) throw new Error("the sealed ballot came back without its reveal; nothing was posted");
        // The weight confirmed on screen is the weight cast. (A coin voted on its own after its
        // group was refused carries no figure of its own: the group's was confirmed.)
        if (g.weight_sompi !== "" && weight.toString() !== g.weight_sompi) throw new Error("the ballot's weight differs from the amount you confirmed; nothing was posted");
        entry = { positions: g.positions, choice, weight_sompi: weight.toString(), ballot_hex: ballotHex, ...(reveal ? { reveal_hex: reveal } : {}) };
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
    if (hold !== "none") {
      reserveCoins(keepKey, entry.positions, keepUntil, keepRef);
      // With a wallet service the paying side knows the wallet by its viewing key; the screen
      // knows it by its address. Kept under both, so the screen can show and release it.
      if (keepKey !== address) reserveCoins(address, entry.positions, keepUntil, keepRef);
    }
    try {
      let txid: string | null = null;
      // Keeping the reveal here means no relay: a relay posts a sealed ballot only with its reveal.
      if (relay && !(keepReveal && entry.reveal_hex && !approved.roll)) {
        try {
          // A sealed ballot goes with its reveal: the relay holds it and publishes it after the
          // close, so the vote counts even if this device is gone by then.
          const body = entry.reveal_hex ? { ballot_hex: ballotHex, reveal_hex: entry.reveal_hex } : { ballot_hex: ballotHex };
          txid = (await serviceJson<{ txid: string }>(`/polls/${approved.id}/ballot`, body, 120_000)).txid;
          if (entry.reveal_hex) entry.revealed = true;
        } catch (e) {
          // "no_relay": the service will not post this one. The wallet then posts its own.
          if (!(e instanceof VoteServiceError && e.code === "no_relay" && !approved.roll)) throw e;
        }
      }
      if (txid === null) {
        // A private poll's vote is never posted from this wallet: the payment would spend one of
        // its coins beside the vote, linking the two for anyone who holds its viewing key.
        if (approved.roll) throw new VoteServiceError("nobody posts ballots for this poll right now", 0, "no_relay");
        // The fee is paid from a coin that has voted (this ballot's own, or an earlier one's) or
        // came after the snapshot: a snapshot coin spent before it votes could no longer vote.
        if (entry.carrier) {
          // An earlier payment for this ballot got no answer. It is counted (done), still on its
          // way (wait: a second payment would only buy a ballot the count drops), or was never
          // mined and its coin has come back (pay again).
          const counted = await ballotOutcomes(approved.id).catch(() => null);
          const seen = counted?.has(entry.carrier.txid) ? entry.carrier.txid : await carrierOf(approved.id, ballotHex);
          if (seen) txid = seen;
          else if (browser ? await browserUnspent(entry.carrier.positions) : Date.now() - (entry.carrier.at ?? 0) > CARRIER_RETRY_MS) delete entry.carrier;
          else throw new Error("An earlier attempt to post this ballot may still be on its way. Try again in a few minutes.");
        }
        if (txid === null) {
          const voted = record.filter(isCommitted).flatMap((b) => b.positions);
          // The engine answers a submit whose outcome is unknown with `lost`; when it throws,
          // nothing was broadcast (no coin may pay the fee, or the node refused the payment).
          let sent: { txid: string; positions: number[]; lost?: boolean };
          if (browser) {
            sent = await browserPostBallot(seed, pollHex, ballotHex, voted, plan.feeCoin?.position).catch((e: unknown) => {
              throw new VoteServiceError((e as Error)?.message ?? String(e), 0, "not_posted");
            });
          } else {
            // With a wallet service: it prepares the carrier, this device checks and signs it.
            // Never paid by a coin a vote depends on, nor by a snapshot coin that has yet to
            // vote here (spent first, it could no longer vote).
            // The coin the confirmed plan kept out of the vote to pay is the exception.
            const unvoted = (await held(pollHex, voted, [], approved, address)).groups.flatMap((x) => x.positions);
            const avoid = [...new Set([...reservedPositions(keepKey), ...unvoted])].filter((p) => p !== plan.feeCoin?.position);
            sent = await servicePost(seed, network, "ballot", approved.id, ballotHex, avoid);
          }
          entry.carrier = { txid: sent.txid, positions: sent.positions, at: Date.now() };
          saveRecord(address, approved.id, record);
          if (sent.lost) throw new Error("The connection dropped while the ballot was being posted, so it is not known whether it went out. Try again in a few minutes.");
          txid = sent.txid;
        }
      }
      // The ballot itself stays until the count has seen it (settleRecord).
      entry.txid = txid;
      entry.posted_at = Date.now();
      delete entry.handed;
      // In a poll that allows voting again, earlier ballots that share a coin are replaced.
      if (revote) for (const b of record) if (b !== entry && !b.replaced && b.positions.some((p) => entry!.positions.includes(p))) b.replaced = true;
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
        if (certainlyNotPosted(e)) {
          delete entry.handed;
          // It never went out: its coins need not be kept (a ballot of the same coins that did
          // go out earlier keeps its own reservation only if it is still in the record).
          if (hold !== "none" && !record.some((b) => b !== entry && isCommitted(b) && b.positions.some((p) => entry!.positions.includes(p)))) {
            unreserveCoins(keepKey, entry.positions, keepRef);
            if (keepKey !== address) unreserveCoins(address, entry.positions, keepRef);
          }
        }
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

/** Stop keeping the coins registered on a roll: payments may spend them again, and the
 *  registration stops voting when they do. As [`releasePollCoins`], under both keys. */
export async function releaseRollCoins(seed: string, address: string, rollId: string): Promise<void> {
  releaseReservations(address, `roll:${rollId}`);
  if (!browserModeChosen()) releaseReservations(await fvkHex(seed), `roll:${rollId}`);
}

/** Whether this wallet keeps coins out of payments for its vote in this poll. */
export function pollKeepsCoins(address: string, pollId: string): boolean {
  return hasReservation(address, `poll:${pollId}`);
}

/** Stop keeping the coins of this wallet's vote in a poll: payments may spend them again, and
 *  the vote stops counting when they do. `seed` is needed with a wallet service, which knows
 *  the wallet by its viewing key. */
export async function releasePollCoins(seed: string, address: string, pollId: string): Promise<void> {
  releaseReservations(address, `poll:${pollId}`);
  if (!browserModeChosen()) releaseReservations(await fvkHex(seed), `poll:${pollId}`);
}

// ---------------------------------------------------------------------------------------------
// Sealed polls: reveals.
// ---------------------------------------------------------------------------------------------

/** This wallet's sealed ballots of a poll that are posted and not revealed yet. */
export function unrevealed(address: string, pollId: string): CastBallot[] {
  return castRecord(address, pollId).filter((b) => !!b.txid && !!b.reveal_hex && !b.revealed && !b.replaced);
}

/**
 * Publish the reveals of this wallet's sealed ballots (after the close, before the end of the
 * reveals): from this browser in one payment, or handed to the vote service, which publishes
 * them. A reveal opens only the ballot it was made for; anyone may publish it.
 */
export async function publishReveals(seed: string, address: string, pollHex: string, network: Network = "mainnet"): Promise<number> {
  const info = await pollInfo(pollHex);
  const record = castRecord(address, info.id);
  const todo = record.filter((b) => !!b.txid && !!b.reveal_hex && !b.revealed && !b.replaced);
  if (!todo.length) return 0;
  if (browserModeChosen()) {
    const sent = await browserPostReveals(seed, pollHex, todo.map((b) => b.reveal_hex!));
    if (sent.lost) throw new Error("The connection dropped while the reveal was being posted. Try again in a few minutes.");
  } else {
    // The service's escrow publishes them when it has one; else this wallet pays for a carrier
    // the wallet service prepares.
    try {
      for (const b of todo) await serviceJson(`/polls/${info.id}/reveal`, { reveal_hex: b.reveal_hex });
    } catch {
      // At most 280 reveals fit one carrier.
      const kept = reservedPositions(await fvkHex(seed));
      for (let i = 0; i < todo.length; i += 280) {
        const sent = await servicePost(seed, network, "reveals", info.id, todo.slice(i, i + 280).map((b) => b.reveal_hex!).join(""), kept);
        if (sent.lost) throw new Error("The connection dropped while the reveal was being posted. Try again in a few minutes.");
      }
    }
  }
  for (const b of todo) b.revealed = true;
  saveRecord(address, info.id, record);
  return todo.length;
}

// ---------------------------------------------------------------------------------------------
// Voter rolls: register once, then vote in private polls from the roll's pool.
// ---------------------------------------------------------------------------------------------

/** One roll as the vote service lists it (GET /rolls). */
export interface ListedRoll {
  id: string;
  roll_hex: string;
  tip_daa: number;
  registering: boolean;
  frozen: boolean;
}

export type Roll = ListedRoll & { info: RollInfo };

/** The rolls the vote service lists, each checked on-device against its own definition. */
export async function listRolls(): Promise<Roll[]> {
  const listed = await serviceJson<ListedRoll[]>("/rolls").catch(() => [] as ListedRoll[]);
  const out: Roll[] = [];
  for (const r of Array.isArray(listed) ? listed : []) {
    noteTipDaa(r.tip_daa);
    const info = await rollInfo(String(r.roll_hex ?? "")).catch(() => null);
    if (info && info.mainnet && info.id === r.id) out.push({ ...r, info });
  }
  rememberTitles(out);
  return out;
}

/** How close to the end of a roll's registration window this wallet still registers (mainnet
 *  makes one block a second: ten minutes). */
export const REGISTER_MARGIN_DAA = 600;

export interface Registration {
  positions: number[];
  weight_sompi: string;
  txid: string;
}

const rollKey = (address: string, rollId: string) => `roll:${rollId}:${address}`;

export function registrations(address: string, rollId: string): Registration[] {
  try {
    const v = JSON.parse(readLocal(rollKey(address, rollId)) ?? "[]") as unknown;
    return Array.isArray(v) ? (v as Registration[]).filter((r) => Array.isArray(r?.positions) && typeof r.txid === "string") : [];
  } catch {
    return [];
  }
}

/** What registering `groups` in standard sizes covers and leaves over (sompi): the leftover is
 *  the odd-sized part of each registration, which a wallet that hides its amount does not vote. */
export async function standardCover(groups: { weight_sompi: string }[]): Promise<{ standard: bigint; leftover: bigint }> {
  const isStandard = (v: bigint) => {
    if (v < 1_000_000n) return false;
    while (v % 10n === 0n) v /= 10n;
    return v === 1n || v === 2n || v === 5n;
  };
  let standard = 0n;
  let leftover = 0n;
  for (const g of groups) {
    for (const p of await registrationParts(g.weight_sompi, 4)) {
      if (isStandard(BigInt(p))) standard += BigInt(p);
      else leftover += BigInt(p);
    }
  }
  return { standard, leftover };
}

/** What this wallet can still register on a roll (its coins at the roll's snapshot that no
 *  registration of this device holds). Runs in this browser's engine. */
export async function rollStanding(address: string, roll: Roll): Promise<{ registered: bigint; free: bigint; groups: { positions: number[]; weight_sompi: string }[] }> {
  const done = registrations(address, roll.id);
  const exclude = done.flatMap((r) => r.positions);
  const w = browserModeChosen() ? await browserRollWeight(roll.roll_hex, exclude) : await api.voteRollWeight(roll.roll_hex, exclude);
  if (w.roll_id !== roll.id) throw new Error("the wallet answered for a different roll");
  return {
    registered: done.reduce((s, r) => s + BigInt(r.weight_sompi), 0n),
    free: w.groups.reduce((s, g) => s + BigInt(g.weight_sompi), 0n),
    groups: w.groups,
  };
}

/** Register this wallet's free coins on a roll, up to four registrations of four coins each per
 *  call, each split into `notes` pool notes. Registered coins must then stay unspent until the
 *  roll's lock ends, or the registration is dropped. Returns the weight registered. */
/** One registration through a wallet service: it proves the registration from the viewing key,
 *  to the vote address this device derives; this device checks where the value goes and signs;
 *  the registration is then posted with a carrier the service prepares and this device signs. */
async function serviceRegister(seed: string, network: Network, roll: Roll, positions: number[], expectedSompi: string, notes: number, registered: number[], kept: number[]): Promise<{ txid: string; weight_sompi: string; lost?: boolean }> {
  const fvk = await fvkHex(seed);
  // The pool notes are this device's choice: the weight shown, whole or in standard sizes. The
  // service is told them and the signer refuses a registration into any others (so a
  // registration of fewer coins than asked for, or of other sizes, is never signed).
  const parts = notes > 1 ? await registrationParts(expectedSompi, notes) : [expectedSompi];
  const prep = await api.voteRollPrepare(fvk, roll.roll_hex, positions, await voteAddress(seed, roll.roll_hex), parts);
  if (prep.roll_id !== roll.id) throw new Error("the wallet service prepared a registration for another roll; nothing was signed");
  const signed = await signRegistration(seed, network, roll.roll_hex, parts, prep.bundle_hex, JSON.stringify(prep.disclosure), JSON.stringify(prep.spend_auth));
  if (signed.weightSompi.toString() !== expectedSompi) throw new Error("the registration's weight differs from the amount shown; nothing was posted");
  const fin = await api.voteRollFinish(prep.session, signed.sigs);
  // Neither a registered coin (this one's included) nor a coin another vote depends on pays.
  const sent = await servicePost(seed, network, "registration", roll.id, fin.registration_hex, [...new Set([...registered, ...positions, ...kept])]);
  return { txid: sent.txid, weight_sompi: signed.weightSompi.toString(), lost: sent.lost };
}

export async function registerOnRoll(seed: string, address: string, roll: Roll, notes = 1, maxRegistrations = 4, network: Network = "mainnet"): Promise<bigint> {
  // A registration mined after the close does not count and its fee is gone: not in the last
  // ten minutes of the window (proving and mining take a minute or two; the height shown may be
  // half a minute old).
  if (roll.info.register_close - roll.tip_daa < REGISTER_MARGIN_DAA) throw new Error(i18n.t("vote.rollClosing"));
  const st = await rollStanding(address, roll);
  const done = registrations(address, roll.id);
  let weight = 0n;
  // The engine's refusal when no coin may pay a registration's fee (every coin that could is
  // registered or has to stay put for a vote).
  const noFeeCoin = (e: unknown) => /only (settled )?coins that cover it/.test((e as Error)?.message ?? "");
  // With a wallet service the paying side knows the wallet by its viewing key.
  const browser = browserModeChosen();
  const keepKey = browser ? address : await fvkHex(seed);
  // `expected`: the group's weight as shown, when the whole group is registered.
  const one = (positions: number[], expected: string) =>
    browser
      ? browserRegister(seed, roll.roll_hex, positions, notes, done.flatMap((d) => d.positions))
      : serviceRegister(seed, network, roll, positions, expected, notes, done.flatMap((d) => d.positions), reservedPositions(keepKey));
  for (const group of st.groups.slice(0, maxRegistrations)) {
    let g = group;
    let r: { txid: string; weight_sompi: string; lost?: boolean };
    try {
      r = await one(g.positions, g.weight_sompi);
    } catch (e) {
      if (!noFeeCoin(e)) throw e;
      // A wallet cannot register every coin: one has to pay the fees. What is registered so far
      // stands and the rest stays free to pay; when nothing is registered yet, one coin of the
      // group is left out to pay and the others are registered.
      if (weight > 0n) break;
      if (g.positions.length < 2) throw e;
      // Left out: a coin no vote depends on (only such a coin may pay), the last of them.
      const kept = new Set(reservedPositions(keepKey));
      const payer = [...g.positions].reverse().find((p) => !kept.has(p)) ?? g.positions[g.positions.length - 1];
      if (browser) {
        g = { ...g, positions: g.positions.filter((p) => p !== payer) };
      } else {
        // The wallet service is asked again for what is left without the payer: the pool notes
        // are sized from the weight, which this device must know before it asks for a proof.
        const again = await api.voteRollWeight(roll.roll_hex, [...done.flatMap((d) => d.positions), payer]);
        if (!again.groups.length) throw e;
        g = again.groups[0];
      }
      r = await one(g.positions, g.weight_sompi);
    }
    done.push({ positions: g.positions, weight_sompi: r.weight_sompi, txid: r.txid });
    writeLocal(rollKey(address, roll.id), JSON.stringify(done));
    // Registered coins are kept out of payments: for good on a standing roll (the registration
    // votes only while they are unspent), through the lock on a fixed one.
    const until = roll.info.standing ? null : roll.info.has_lock ? roll.info.lock_until : undefined;
    if (until !== undefined) {
      reserveCoins(keepKey, g.positions, until, `roll:${roll.id}`);
      if (keepKey !== address) reserveCoins(address, g.positions, until, `roll:${roll.id}`);
    }
    if (r.lost) throw new Error("The connection dropped while the registration was being posted. Check again in a few minutes.");
    weight += BigInt(r.weight_sompi);
  }
  return weight;
}

// ---------------------------------------------------------------------------------------------
// Delegation. On a roll that allows it, registered weight is pool notes of the wallet's vote key
// for the roll, and a holder may pay them to another holder's vote key: that holder then votes
// with them in every poll taken from the pool afterwards. The transfer is built and signed on
// this device with the vote key (no service sees it); the roll's pool is read from the vote
// service, which cannot tell whose notes move. Only the receiver can pass the weight back.
// ---------------------------------------------------------------------------------------------

const delegatedKey = (address: string, rollId: string) => `vote_delegated:${address}:${rollId}`;

export interface Delegation {
  to: string;
  weight_sompi: string;
  txid: string;
  /** The pool notes it moved (pool positions), so a further delegation leaves them alone while
   *  the pool the service serves does not show the move yet. */
  positions?: number[];
}

/** The delegations this device made on a roll. */
export function delegations(address: string, rollId: string): Delegation[] {
  try {
    const v = JSON.parse(readLocal(delegatedKey(address, rollId)) ?? "[]") as unknown;
    return Array.isArray(v) ? (v as Delegation[]).filter((d) => typeof d?.to === "string" && typeof d?.weight_sompi === "string") : [];
  } catch {
    return [];
  }
}

/** This wallet's vote address on a roll: what another holder delegates to. */
export async function myVoteAddress(seed: string, roll: Roll): Promise<string> {
  return voteAddress(seed, roll.roll_hex);
}

const isVoteAddress = (s: string) => /^[0-9a-f]{86}$/.test(s);

/** Most transfers one press makes: sixteen pool notes, what a wallet registers at most. */
const MAX_TRANSFERS = 4;

/**
 * Delegate this wallet's pool notes on `roll` to the vote address `to`: every one of them, four
 * per transfer, each transfer in a payment of its own. Returns the weight moved and how many pool
 * notes are still to move (when a later transfer could not be posted; what went out is recorded).
 * The vote service's relay posts them; without one nothing is delegated (see below).
 */
export async function delegate(seed: string, address: string, roll: Roll, to: string): Promise<{ weight: bigint; left: number }> {
  const dest = to.trim().toLowerCase();
  if (!isVoteAddress(dest)) throw new Error(i18n.t("vote.delegateBad"));
  const recordsHex = hexOf(await serviceBytes(`/rolls/${roll.id}/pool`, 120_000));
  let weight = 0n;
  let left = 0;
  for (let i = 0; i < MAX_TRANSFERS; i++) {
    const moved = delegations(address, roll.id).flatMap((d) => d.positions ?? []);
    let built: Awaited<ReturnType<typeof devicePoolTransfer>>;
    try {
      built = await devicePoolTransfer(seed, roll.roll_hex, recordsHex, dest, moved);
    } catch (e) {
      // Nothing (left) to move is an error only on the first transfer.
      if (i > 0) break;
      throw e;
    }
    if (built.roll_id !== roll.id) throw new Error("the transfer was built for another roll");
    // Through the vote service's relay, like a private vote, and never in a payment of this
    // wallet: beside the transfer it would show anyone who holds the wallet's viewing key (a
    // wallet service it uses, or ever used) which pool notes were its own, and with them its
    // votes on the roll.
    const record = (txid: string) =>
      writeLocal(delegatedKey(address, roll.id), JSON.stringify([...delegations(address, roll.id), { to: dest, weight_sompi: built.weight_sompi, txid, positions: built.positions }]));
    try {
      const r = await serviceJson<{ txid?: string }>(`/rolls/${roll.id}/transfer`, { transfer_hex: built.transfer_hex }, 120_000);
      record(String(r.txid ?? ""));
    } catch (e) {
      if (e instanceof VoteServiceError && (e.code === "no_relay" || e.status === 404)) throw new Error(i18n.t("vote.delegateNeedsRelay"));
      // An answer that never came may follow a posted transfer: recorded, so its notes are not
      // moved again, then said.
      if (!certainlyNotPosted(e)) record("");
      throw e;
    }
    weight += BigInt(built.weight_sompi);
    left = built.left;
    if (!left) break;
  }
  return { weight, left };
}

// Escrows that refused for good in this session (they hold no reveals): not asked again.
const noEscrow = new Set<string>();

/**
 * Hand the reveals of this device's sealed ballots in `pollId`, which the relay that posted them
 * already holds, to the other counters as well ([`countersHoldReveals`]). One relay that goes
 * away, or withholds, then does not cost the vote: any of them opens it after the close. Each
 * takes a reveal only for a ballot its own count has seen, so this is tried again on later
 * visits. Returns how many hand-ins were taken.
 */
export async function spreadReveals(address: string, pollId: string): Promise<number> {
  if (!countersHoldReveals()) return 0;
  const others = voteCounters().filter((u) => u !== voteServiceBase() && (isLocalUrl(u) || isOnionHost(u) || clearnetAllowed()));
  const record = castRecord(address, pollId);
  let taken = 0;
  for (const b of record) {
    // Only what the relay holds already: a choice kept on this device stays on it.
    if (!b.txid || !b.reveal_hex || !b.revealed || b.replaced) continue;
    for (const base of others) {
      if ((b.escrows ?? []).includes(base) || noEscrow.has(base)) continue;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 20_000);
      try {
        const res = await fetch(`${base}/polls/${pollId}/reveal`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reveal_hex: b.reveal_hex }), signal: ctrl.signal });
        if (res.ok) {
          b.escrows = [...(b.escrows ?? []), base];
          taken += 1;
        } else if (res.status === 404 || res.status === 403) {
          noEscrow.add(base);
        }
      } catch {
        // Unreachable now: tried again on a later visit.
      } finally {
        clearTimeout(timer);
      }
    }
  }
  if (taken) saveRecord(address, pollId, record);
  return taken;
}

// ---------------------------------------------------------------------------------------------
// Pointing people at a poll: a link that opens it, and the wallet home's "a poll is open" card.
// ---------------------------------------------------------------------------------------------

/** A link that opens the poll in the web wallet (`#/vote?poll=<id>`), for sharing it. The app
 *  opens the same `?poll=` itself, so a link pasted into a phone's browser lands on it too. */
export function pollLink(id: string): string {
  return `https://wallet.zkas.info/#/vote?poll=${id.trim().toLowerCase()}`;
}

/** A poll id taken from what a person pasted: the bare id, or a link with `poll=<id>` in it. */
export function pollIdFrom(text: string): string | null {
  const m = text.trim().toLowerCase().match(/(?:poll=)?([0-9a-f]{64})/);
  return m ? m[1] : null;
}

const HOME_DISMISSED_KEY = "vote_home_dismissed";
const HOME_EVERY_MS = 30 * 60_000;
let homeCache: { at: number; polls: Poll[]; free: Map<string, boolean> } | null = null;

function homeDismissed(): string[] {
  try {
    const v = JSON.parse(readLocal(HOME_DISMISSED_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Stop offering this poll on the wallet home (it stays on the Vote page). */
export function dismissHomePoll(id: string): void {
  writeLocal(HOME_DISMISSED_KEY, JSON.stringify([id, ...homeDismissed().filter((x) => x !== id)].slice(0, 50)));
}

/**
 * The open poll this wallet could still vote in, for the wallet home: open and counting, not
 * dismissed, and no ballot of this wallet's recorded on this device. A wallet with no coins, or
 * one made after the poll's snapshot, holds no weight in it and is not asked. The list is asked
 * at most every 30 minutes (the same request the Vote page makes, carrying nothing of the
 * wallet's), and never when the vote service is off for privacy (Tor without an onion).
 */
export async function pollToVote(
  address: string,
  wallet: { hasCoins: boolean; birthday?: number },
  now = Date.now(),
): Promise<{ id: string; title: string } | null> {
  if (!address || !wallet.hasCoins || voteServiceBase() === null) return null;
  if (!homeCache || now - homeCache.at > HOME_EVERY_MS) homeCache = { at: now, polls: await listPolls(), free: new Map() };
  const dismissed = new Set(homeDismissed());
  const born = wallet.birthday ?? 0;
  const candidates = homeCache.polls.filter(
    (x) => x.open && x.ready && !x.final && !x.info.roll && x.info.snapshot_daa >= born && !dismissed.has(x.id) && castRecord(address, x.id).length === 0,
  );
  // The weight check the Vote page makes, for the few polls that could be offered: a wallet with
  // coins today may have held none at the poll's snapshot, and the card then sent it to a poll
  // that says "this wallet cannot vote". Remembered with the list, so asked once per 30 minutes.
  for (const x of candidates.slice(0, 3)) {
    let free = homeCache.free.get(`${address}:${x.id}`);
    if (free === undefined) {
      // Not remembered when the wallet could not answer (its engine still starting): asked again
      // on the next pass instead of hiding the poll for half an hour.
      const st = await standing(address, x.info, x.poll_hex).catch(() => null);
      if (!st) continue;
      free = st.freeSompi > 0n;
      homeCache.free.set(`${address}:${x.id}`, free);
    }
    if (free) return { id: x.id, title: x.info.title };
  }
  return null;
}
