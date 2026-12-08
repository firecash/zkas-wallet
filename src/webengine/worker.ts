// The browser wallet engine, off the main thread. Started with the wallet's viewing key (derived
// on the page from the seed it holds); posts status as it syncs. Nothing here sends a key, an
// address or wallet state anywhere: it only downloads public chain data.
import type * as EngineModule from "./pkg/zkas_web_engine.js";

type M = typeof EngineModule;

/** The engine build for this page: multi-threaded when the page is cross-origin isolated (the
 *  prover and the decryption then use every core — measured 3.7x faster proofs), otherwise the
 *  single-threaded build, which runs everywhere. A pool that fails to start falls back too. */
async function loadEngine(): Promise<{ m: M; threads: number }> {
  if ((self as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated && typeof SharedArrayBuffer !== "undefined") {
    try {
      const [m, u] = await Promise.all([import("./pkg-threads/zkas_web_engine.js"), import("./pkg-threads/zkas_web_engine_bg.wasm?url")]);
      await m.default({ module_or_path: u.default });
      const n = Math.max(1, Math.min(navigator.hardwareConcurrency || 2, 16));
      await m.initThreadPool(n);
      return { m: m as unknown as M, threads: n };
    } catch {
      /* the single-threaded build below */
    }
  }
  const [m, u] = await Promise.all([import("./pkg/zkas_web_engine.js"), import("./pkg/zkas_web_engine_bg.wasm?url")]);
  await m.default({ module_or_path: u.default });
  return { m, threads: 1 };
}
import { runSync, type BrowserSyncStatus, type EngineLike as EngineLikeAny } from "./sync";
import { aheadKey, aheadUsable } from "./ahead";
import { deleteCheckpoint, loadCheckpoint, saveCheckpoint } from "./store";

export interface StartMessage {
  type: "start";
  id: string;
  fvkHex: string;
  birthday: number;
  files: string[];
  gateway: string;
  /** A wallet service's scan receipt to start from (a "Public service" wallet moving here). */
  receipt?: { hex: string; lowBlock: string; scannedDaa: number };
}

let stopped = false;
let ready: Promise<{ m: M; threads: number }> | null = null;
interface LiveEngine {
  history?(limit: number, offset: number): string;
  export_receipt?(): string;
  prepare_send?(skHex: string, to: string, amount: bigint, memo: string): string;
  prepare_payment?(skHex: string, payeesJson: string, optsJson: string): string;
  mark_sent?(positionsJson: string, txidHex: string, outflow: bigint): void;
  unspent?(positionsJson: string): boolean;
  vote_weight?(pollHex: string, excludeJson: string, carriersJson: string): string;
  prepare_ballot?(skHex: string, pollHex: string, choice: number, positionsJson: string): string;
  snapshot_needs_state?(defHex: string): string | undefined;
  remember_anchor?(boundaryJson: string): void;
  prepare_carrier?(skHex: string, pollHex: string, ballotHex: string, votedJson: string): string;
  set_reserved?(reservedJson: string): void;
  roll_weight?(rollHex: string, excludeJson: string): string;
  prepare_registration?(skHex: string, rollHex: string, positionsJson: string, notes: number): string;
  prepare_registration_carrier?(skHex: string, rollHex: string, registrationHex: string, registeredJson: string): string;
  pool_weight?(skHex: string, pollHex: string, recordsHex: string, excludeJson: string): string;
  prepare_pool_ballot?(skHex: string, pollHex: string, recordsHex: string, choice: number, positionsJson: string): string;
  prepare_reveal_carrier?(skHex: string, pollHex: string, revealsJson: string): string;
  prepare_announce_carrier?(skHex: string, pollHex: string, feeSompi: string): string;
  prepare_text_carrier?(skHex: string, pollHex: string, textHex: string): string;
  checkpoint(): Uint8Array;
  /** Memo and send details learned before their history rows exist (engine 2026-11-29+). */
  known_bytes?(): Uint8Array;
  load_known?(bytes: Uint8Array): void;
  /** Rows still missing a memo or sent details, `[{txid, daa}]`. */
  details_wanted?(): string;
  apply_detail_chunk?(bytes: Uint8Array, segment: bigint, chunk: number): number;
}

/** Checkpoint plus the known details beside it (a separate key: the checkpoint format is fixed). */
async function saveAll(id: string, eng: LiveEngine, checkpoint?: Uint8Array): Promise<boolean> {
  const ok = await saveCheckpoint(id, checkpoint ?? eng.checkpoint()).catch(() => false);
  try {
    const k = eng.known_bytes?.();
    if (k) await saveCheckpoint(`${id}:known`, k);
  } catch {
    /* only costs a later fetch */
  }
  return ok;
}

interface DetailChunk {
  segment: number;
  chunk: number;
  from_daa: number;
  to_daa: number;
  file?: string;
  sha256: string;
  bytes: number;
}

const DETAILS_EVERY_MS = 10 * 60_000;
let detailsAt = 0;
let detailsBusy = false;

/**
 * Complete history rows the engine could not (a memo received while this page was closed, a
 * payment of this wallet's sent from elsewhere): from the published detail chunks, the full
 * transactions cut by the hour. Only the hours holding such a row are downloaded, from the same
 * mirrors as the chain files, so no node is ever asked which block mattered. Checked against
 * the signed details manifest; the engine only adds details to rows its own scan found.
 */
async function fillDetails(
  files: string[],
  verify: ((json: string) => string) | undefined,
  matches: (bytes: Uint8Array, sha: string, size: bigint) => boolean,
  save: () => Promise<unknown>,
): Promise<void> {
  const eng = live;
  if (!verify || !eng?.details_wanted || !eng.apply_detail_chunk || detailsBusy) return;
  if (Date.now() - detailsAt < DETAILS_EVERY_MS) return;
  detailsAt = Date.now();
  detailsBusy = true;
  try {
    const wanted = JSON.parse(eng.details_wanted()) as { txid: string; daa: number }[];
    if (!wanted.length) return;
    let man: { chunks: DetailChunk[] } | null = null;
    let first = "";
    for (const base of files) {
      try {
        const r = await fetch(`${base}/details-v1.json`);
        if (!r.ok) continue;
        man = JSON.parse(verify(await r.text()));
        first = base;
        break;
      } catch {
        /* next mirror */
      }
    }
    if (!man) return;
    // Every listed chunk, the finished hours of the segment still being filled included: the
    // manifest is signed and each chunk pinned by its SHA-256, and a chunk that lacks a row's
    // transaction just leaves the row to the next pass.
    const needed = new Map<string, DetailChunk>();
    for (const w of wanted) {
      const c = man.chunks.find((x) => x.from_daa <= w.daa && w.daa < x.to_daa);
      if (c?.file) needed.set(c.file, c);
    }
    let filled = 0;
    for (const c of needed.values()) {
      for (const base of [first, ...files.filter((b) => b !== first)]) {
        try {
          const r = await fetch(`${base}/${c.file}`);
          if (!r.ok) continue;
          const bytes = new Uint8Array(await r.arrayBuffer());
          if (!matches(bytes, c.sha256, BigInt(c.bytes))) continue;
          filled += eng.apply_detail_chunk(bytes, BigInt(c.segment), c.chunk);
          break;
        } catch {
          /* next mirror */
        }
      }
    }
    if (filled) await save();
  } catch {
    /* tried again in DETAILS_EVERY_MS */
  } finally {
    detailsBusy = false;
  }
}
let live: LiveEngine | null = null;
let current: StartMessage | null = null;
let warmed = false;
/** The running sync's "save the checkpoint now" (`SyncDeps.onSaveNow`): set only while a run
 *  is in progress. After a failed run the engine may be the very state that failed (a tree that
 *  differs from the node's, whose checkpoint was just deleted), so there is nothing to save. */
let saveHook: (() => Promise<{ ok: boolean; scanned: number } | null>) | null = null;
let savingNow = false;

/** The page is going to the background (or away): write the checkpoint now. iOS suspends a
 *  hidden Safari tab within seconds and may kill it later, and the files phase otherwise saves
 *  only every 15 s or 20 segments. The sync loop decides whether its engine is at a boundary it
 *  saves at itself (see `onSaveNow` in sync.ts). One save at a time. */
async function saveNow(reason: string): Promise<void> {
  const hook = saveHook;
  if (stopped || !hook || savingNow) return;
  savingNow = true;
  const t0 = performance.now();
  try {
    const r = await hook().catch(() => ({ ok: false, scanned: 0 }));
    (self as unknown as Worker).postMessage({ type: "diag", ev: "save_now", fields: { reason, ok: r?.ok ?? false, skipped: !r, ms: Math.round(performance.now() - t0), scanned: r?.scanned ?? 0 } });
  } finally {
    savingNow = false;
  }
}

interface SendMessage {
  type: "send" | "prepare";
  id: number;
  skHex: string;
  to: string;
  amountSompi: string;
  memo: string;
  /** Several payees in one transaction (then `to`/`amountSompi`/`memo` are unused). */
  payees?: { to: string; amount_sompi: string; memo?: string }[];
  /** Merge the wallet's settled coins into one (no payees). */
  consolidate?: boolean;
  /** false = the wallet's private sends: not readable back from the seed. Default true. */
  recoverable?: boolean;
  /** Coins a vote depends on (`[{position, until_daa}]`): left out of the payment. */
  reserved?: { position: number; until_daa: number | null }[];
  /** The user was asked: spend reserved coins if the payment needs them. */
  spendReserved?: boolean;
}

/** Tell the engine which coins votes depend on before it picks coins. An engine without the
 *  function predates reservations; the page then has none to honour either. */
function applyReserved(eng: LiveEngine, reserved: { position: number; until_daa: number | null }[] | undefined): void {
  try {
    eng.set_reserved?.(JSON.stringify(reserved ?? []));
  } catch {
    /* a malformed list reserves nothing; the payment still goes through the engine's own checks */
  }
}

type Prepared = { bundle_hex: string; positions: number[]; fee: number; outflow: number; txid: string; merged?: number };

/** A payment proven while the user reviews it (Confirm screen open): the proof takes ~8 s in
 *  a browser, and the review takes about as long. Kept for one payment, never past its TTL. */
let ahead: { key: string; at: number; positions: number[]; prepared: Prepared } | null = null;
const keyOf = (m: SendMessage) => aheadKey(m.to, m.amountSompi, `${m.memo}${m.recoverable === false ? "\u0000private" : ""}`);

function prove(msg: SendMessage): Prepared | { error: string } {
  const eng = live;
  if (!eng?.prepare_send) return { error: "The wallet is still starting in this browser; try again in a moment." };
  try {
    if (eng.prepare_payment) {
      const payees = msg.consolidate ? [] : (msg.payees ?? [{ to: msg.to, amount_sompi: msg.amountSompi, memo: msg.memo }]);
      applyReserved(eng, msg.reserved);
      return JSON.parse(
        eng.prepare_payment(msg.skHex, JSON.stringify(payees), JSON.stringify({ consolidate: !!msg.consolidate, recoverable: msg.recoverable !== false, spend_reserved: !!msg.spendReserved })),
      ) as Prepared;
    }
    if (msg.payees || msg.consolidate || msg.recoverable === false) return { error: "This browser's wallet engine is out of date; reload the page." };
    return JSON.parse(eng.prepare_send(msg.skHex, msg.to, BigInt(msg.amountSompi), msg.memo)) as Prepared;
  } catch (e) {
    return { error: String((e as Error)?.message ?? e) };
  }
}

/** Prove now and keep it for the matching send. Errors are dropped: the send proves again and
 *  reports them. */
function prepareAhead(msg: SendMessage): void {
  // Already holding this exact payment, still usable: the form proved it ahead and Confirm then
  // asked again. Proving twice would queue the real send behind the duplicate.
  const eng = live;
  if (eng && aheadUsable(ahead, keyOf(msg), Date.now(), (ps) => eng.unspent?.(JSON.stringify(ps)) ?? false)) return;
  const p = prove(msg);
  ahead = "error" in p ? null : { key: keyOf(msg), at: Date.now(), positions: p.positions, prepared: p };
}

/** Submit (a payment proven ahead, if it still matches and its coins are unspent; otherwise
 *  prove now), then park. The spending key arrives with these messages and is not kept. */
async function send(msg: SendMessage): Promise<{ txid: string; feeSompi: number; merged?: number } | { error: string }> {
  const eng = live;
  if (!eng?.prepare_send || !eng.mark_sent || !current) return { error: "The wallet is still starting in this browser; try again in a moment." };
  const single = !msg.payees && !msg.consolidate;
  const reuse = single && aheadUsable(ahead, keyOf(msg), Date.now(), (ps) => eng.unspent?.(JSON.stringify(ps)) ?? false) ? ahead!.prepared : null;
  ahead = null; // single use, whatever happens next
  const p = reuse ?? prove(msg);
  if ("error" in p) return { error: p.error };
  return submit(eng as LiveEngine & Required<Pick<LiveEngine, "mark_sent">>, current, p);
}

/** Hand a proven transaction to the chain gateway, then park its coins. */
async function submit(
  eng: LiveEngine & Required<Pick<LiveEngine, "mark_sent">>,
  cur: StartMessage,
  prepared: Prepared,
): Promise<{ txid: string; feeSompi: number; merged?: number } | { error: string; parked?: string }> {
  const bytes = new Uint8Array(prepared.bundle_hex.match(/../g)!.map((h) => parseInt(h, 16)));
  let r: Response;
  try {
    r = await fetch(`${cur.gateway}/submit`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });
  } catch {
    // No answer: the payment may or may not be on the network. Park its coins under the
    // transaction id it would have (they return on their own if it never lands), so a retry
    // cannot build a second payment from them, and say so instead of "nothing was sent".
    if (prepared.txid) {
      eng.mark_sent(JSON.stringify(prepared.positions), prepared.txid, BigInt(prepared.outflow));
      await saveAll(cur.id, eng);
    }
    return { error: "The connection dropped while this payment was being sent, so it is not known whether it went out. Check History in a minute; its coins are held back meanwhile, so trying again cannot pay twice.", parked: prepared.txid || undefined };
  }
  if (!r.ok) return { error: (await r.text().catch(() => "")) || `The network refused the payment (${r.status}). Nothing was sent.` };
  const { txid } = (await r.json()) as { txid: string };
  // Parked, not deleted: the notes leave the balance now and come back on their own if the
  // payment is never mined. Saved at once, so a reload cannot offer the same notes again.
  eng.mark_sent(JSON.stringify(prepared.positions), txid, BigInt(prepared.outflow));
  await saveAll(cur.id, eng);
  return { txid, feeSompi: prepared.fee, merged: prepared.merged };
}

/** Coin-holder voting in this browser (src/vote.ts). `weight` and `ballot` spend nothing and
 *  send nothing; `post` pays the fee of the transaction that carries a finished ballot. */
interface VoteMessage {
  type: "vote";
  id: number;
  op: "weight" | "ballot" | "post" | "unspent" | "roll_weight" | "register" | "pool_weight" | "pool_ballot" | "reveals" | "announce" | "text" | "pool_transfer";
  pollHex: string;
  skHex?: string;
  choice?: number;
  positions?: number[];
  /** `weight`: positions to leave out of the groups (coins already voted with). */
  exclude?: number[];
  /** `weight`: ids of the transactions this wallet paid to post its own ballots in the poll. */
  carriers?: string[];
  ballotHex?: string;
  /** `post`: positions of this wallet's coins that have voted in the poll, this ballot's
   *  included. Only those, or coins from after the snapshot, may pay the fee. */
  voted?: number[];
  /** `post`: the coin the confirmed plan kept out of the vote to pay the fee (an engine that
   *  names `fee_coin` in its weight takes it). */
  feeCoin?: number;
  /** Voter rolls: the roll definition (`roll_weight`, `register`). */
  rollHex?: string;
  /** `register`: pool notes to split the registration into (1 to 4), and every position this
   *  wallet registered on the roll (none of them may pay the fee). */
  notes?: number;
  registered?: number[];
  /** `pool_weight`, `pool_ballot`: the poll's pool records (from the vote service). */
  recordsHex?: string;
  /** `reveals`: the reveals to publish. */
  reveals?: string[];
  /** `pool_transfer`: the vote address delegated to (hex). */
  to?: string;
  /** `announce`: the fee to pay at least, in sompi. `text`: the proposal text (hex). */
  feeSompi?: string;
  textHex?: string;
  /** Coins a vote depends on: never the fee coin of a vote transaction. */
  reserved?: { position: number; until_daa: number | null }[];
}

/** Submit a prepared carrier and answer as `post` does. */
async function sendCarrier(eng: LiveEngine, prepared: Prepared): Promise<{ json: string } | { error: string }> {
  const sent = await submit(eng as LiveEngine & Required<Pick<LiveEngine, "mark_sent">>, current!, prepared);
  if ("error" in sent) return sent.parked ? { json: JSON.stringify({ txid: sent.parked, fee_sompi: prepared.fee, positions: prepared.positions, lost: true }) } : sent;
  return { json: JSON.stringify({ txid: sent.txid, fee_sompi: sent.feeSompi, positions: prepared.positions }) };
}

/** Voter rolls and sealed reveals: the engine functions that came with poll setups. */
async function voteSetup(eng: LiveEngine, msg: VoteMessage): Promise<{ json: string } | { error: string }> {
  const outdated = { error: "This browser's wallet engine is out of date; reload the page." };
  if (msg.op === "roll_weight") return eng.roll_weight ? { json: eng.roll_weight(msg.rollHex ?? "", JSON.stringify(msg.exclude ?? [])) } : outdated;
  if (msg.op === "pool_weight") return eng.pool_weight ? { json: eng.pool_weight(msg.skHex ?? "", msg.pollHex, msg.recordsHex ?? "", JSON.stringify(msg.exclude ?? [])) } : outdated;
  if (msg.op === "pool_ballot")
    return eng.prepare_pool_ballot ? { json: eng.prepare_pool_ballot(msg.skHex ?? "", msg.pollHex, msg.recordsHex ?? "", msg.choice ?? -1, JSON.stringify(msg.positions ?? [])) } : outdated;
  if (msg.op === "register") {
    if (!eng.prepare_registration || !eng.prepare_registration_carrier) return outdated;
    const reg = JSON.parse(eng.prepare_registration(msg.skHex ?? "", msg.rollHex ?? "", JSON.stringify(msg.positions ?? []), msg.notes ?? 1)) as { weight_sompi: string; registration_hex: string };
    // The registration's own coins are registered too: none of them may pay its fee.
    const registered = [...(msg.registered ?? []), ...(msg.positions ?? [])];
    const prepared = JSON.parse(eng.prepare_registration_carrier(msg.skHex ?? "", msg.rollHex ?? "", reg.registration_hex, JSON.stringify(registered))) as Prepared;
    const sent = await sendCarrier(eng, prepared);
    if ("error" in sent) return sent;
    return { json: JSON.stringify({ ...JSON.parse(sent.json), weight_sompi: reg.weight_sompi }) };
  }
  if (msg.op === "announce") {
    if (!eng.prepare_announce_carrier) return outdated;
    return sendCarrier(eng, JSON.parse(eng.prepare_announce_carrier(msg.skHex ?? "", msg.pollHex, msg.feeSompi ?? "0")) as Prepared);
  }
  if (msg.op === "text") {
    if (!eng.prepare_text_carrier) return outdated;
    return sendCarrier(eng, JSON.parse(eng.prepare_text_carrier(msg.skHex ?? "", msg.pollHex, msg.textHex ?? "")) as Prepared);
  }
  if (!eng.prepare_reveal_carrier) return outdated;
  const prepared = JSON.parse(eng.prepare_reveal_carrier(msg.skHex ?? "", msg.pollHex, JSON.stringify(msg.reveals ?? []))) as Prepared;
  return sendCarrier(eng, prepared);
}

/** A vote from a roll's pool with no wallet syncing in this worker: it needs the seed, the poll
 *  and the pool's records only, so a wallet that reads the chain through a wallet service builds
 *  it here, on the device. */
async function poolVote(msg: VoteMessage): Promise<{ json: string } | { error: string }> {
  try {
    ready ??= loadEngine();
    const m = (await ready).m as unknown as {
      pool_weight_with_key?: (sk: string, poll: string, records: string, exclude: string) => string;
      pool_ballot_with_key?: (sk: string, poll: string, records: string, choice: number, positions: string) => string;
      pool_transfer_with_key?: (sk: string, roll: string, records: string, to: string, exclude: string) => string;
    };
    if (!m.pool_weight_with_key || !m.pool_ballot_with_key) return { error: "This browser's wallet engine is out of date; reload the page." };
    if (msg.op === "pool_transfer") {
      if (!m.pool_transfer_with_key) return { error: "This browser's wallet engine is out of date; reload the page." };
      return { json: m.pool_transfer_with_key(msg.skHex ?? "", msg.rollHex ?? "", msg.recordsHex ?? "", msg.to ?? "", JSON.stringify(msg.exclude ?? [])) };
    }
    if (msg.op === "pool_weight") return { json: m.pool_weight_with_key(msg.skHex ?? "", msg.pollHex, msg.recordsHex ?? "", JSON.stringify(msg.exclude ?? [])) };
    return { json: m.pool_ballot_with_key(msg.skHex ?? "", msg.pollHex, msg.recordsHex ?? "", msg.choice ?? -1, JSON.stringify(msg.positions ?? [])) };
  } catch (e) {
    return { error: String((e as Error)?.message ?? e) };
  }
}

/** A wallet whose coins are kept as slices past a poll's snapshot needs the tree state there: the
 *  gateway's, which the engine's witness root check then judges. */
async function snapshotState(eng: LiveEngine, defHex: string | undefined): Promise<void> {
  if (!defHex || !eng.snapshot_needs_state || !eng.remember_anchor || !current) return;
  const block = eng.snapshot_needs_state(defHex);
  if (!block) return;
  try {
    const r = await fetch(`${current.gateway}/tree?block=${block}`);
    if (r.ok) eng.remember_anchor(await r.text());
  } catch {
    /* the vote is refused by the witness check, never built wrong */
  }
}

async function vote(msg: VoteMessage): Promise<{ json: string } | { error: string }> {
  const eng = live;
  // Built with the vote key alone: no wallet state is needed, synced or not.
  if (msg.op === "pool_transfer") return poolVote(msg);
  if ((!eng || !current) && (msg.op === "pool_weight" || msg.op === "pool_ballot")) return poolVote(msg);
  if (!eng || !current) return { error: "The wallet is still starting in this browser; try again in a moment." };
  if (!eng.vote_weight || !eng.prepare_ballot || !eng.prepare_carrier || eng.prepare_carrier.length < 4 || eng.vote_weight.length < 3 || !eng.mark_sent || !eng.unspent) return { error: "This browser's wallet engine is out of date; reload the page." };
  try {
    applyReserved(eng, msg.reserved);
    await snapshotState(eng, msg.pollHex || msg.rollHex);
    if (msg.op === "roll_weight" || msg.op === "register" || msg.op === "pool_weight" || msg.op === "pool_ballot" || msg.op === "reveals" || msg.op === "announce" || msg.op === "text") return await voteSetup(eng, msg);
    if (msg.op === "weight") return { json: eng.vote_weight(msg.pollHex, JSON.stringify(msg.exclude ?? []), JSON.stringify(msg.carriers ?? [])) };
    if (msg.op === "unspent") return { json: JSON.stringify(eng.unspent(JSON.stringify(msg.positions ?? []))) };
    if (msg.op === "ballot") return { json: eng.prepare_ballot(msg.skHex ?? "", msg.pollHex, msg.choice ?? -1, JSON.stringify(msg.positions ?? [])) };
    const prepared = JSON.parse(eng.prepare_carrier(msg.skHex ?? "", msg.pollHex, msg.ballotHex ?? "", msg.feeCoin !== undefined ? JSON.stringify({ voted: msg.voted ?? [], fee_coin: msg.feeCoin }) : JSON.stringify(msg.voted ?? []))) as Prepared;
    const sent = await submit(eng as LiveEngine & Required<Pick<LiveEngine, "mark_sent">>, current, prepared);
    // No answer to the submit: the carrier may be on its way. The caller gets the id it would
    // have and the coin that pays it, so it can tell later which of the two happened.
    if ("error" in sent) return sent.parked ? { json: JSON.stringify({ txid: sent.parked, fee_sompi: prepared.fee, positions: prepared.positions, lost: true }) } : sent;
    return { json: JSON.stringify({ txid: sent.txid, fee_sompi: sent.feeSompi, positions: prepared.positions }) };
  } catch (e) {
    return { error: String((e as Error)?.message ?? e) };
  }
}

const post = (status: BrowserSyncStatus) => (self as unknown as Worker).postMessage({ type: "status", status });

self.onmessage = async (
  ev: MessageEvent<StartMessage | SendMessage | VoteMessage | { type: "stop" } | { type: "save"; reason?: string } | { type: "history"; id: number; limit: number; offset: number } | { type: "receipt_export"; id: number }>,
) => {
  const msg = ev.data;
  if (msg.type === "stop") {
    stopped = true;
    return;
  }
  if (msg.type === "save") {
    await saveNow(String(msg.reason ?? "page"));
    return;
  }
  if (msg.type === "prepare") {
    prepareAhead(msg);
    return;
  }
  if (msg.type === "send") {
    const result = await send(msg);
    (self as unknown as Worker).postMessage({ type: "sent", id: msg.id, result });
    return;
  }
  if (msg.type === "vote") {
    const result = await vote(msg);
    (self as unknown as Worker).postMessage({ type: "voted", id: msg.id, result });
    return;
  }
  if (msg.type === "history") {
    let json = JSON.stringify({ recoverableHistory: true, total: 0, rows: [] });
    try {
      if (live?.history) json = live.history(msg.limit, msg.offset);
    } catch {
      /* the empty answer stands */
    }
    (self as unknown as Worker).postMessage({ type: "history", id: msg.id, json });
    return;
  }
  // The wallet is moving out of this browser: its scan, so the place it moves to resumes from
  // here instead of scanning from the birthday (walletd's receipt format; nothing secret in it).
  if (msg.type === "receipt_export") {
    let answer: { json?: string; error?: string };
    try {
      answer = live?.export_receipt ? { json: live.export_receipt() } : { error: "this engine cannot export its scan" };
    } catch (e) {
      answer = { error: String((e as Error)?.message ?? e) };
    }
    (self as unknown as Worker).postMessage({ type: "receipt_export", id: msg.id, ...answer });
    return;
  }
  if (msg.type !== "start") return;
  stopped = false;
  current = msg;
  ready ??= loadEngine().then((r) => {
    console.info(`zkas browser engine: ${r.threads > 1 ? `${r.threads} threads` : "single-threaded"}`);
    return r;
  });
  const { m } = await ready;
  const { Engine, segment_matches, verify_manifest, warm_prover } = m;
  // Absent from an engine built before light files: full segments then.
  const verify_light_manifest = (m as { verify_light_manifest?: (json: string) => string }).verify_light_manifest;
  const verifyDetails = (m as unknown as { verify_details_manifest?: (json: string) => string }).verify_details_manifest;
  const pageCursor = (m as unknown as { page_cursor?: (b: Uint8Array) => string }).page_cursor;
  const pageIndexOf = (m as unknown as { page_index_of?: (b: Uint8Array, h: string) => number }).page_index_of;
  // Run until stopped. A failed run — a mirror or the gateway unreachable for a moment, the
  // gateway answering "busy" — is retried with backoff and resumes from the saved checkpoint; it
  // used to end syncing for the whole session. The last good numbers stay on screen meanwhile:
  // an error report with a zero balance read as "your money is gone".
  let last: BrowserSyncStatus | null = null;
  let backoff = 2_000;
  while (!stopped) {
    try {
      await runSync({
        fetch: (u) => fetch(u),
        verifyManifest: verify_manifest,
        verifyLightManifest: verify_light_manifest,
        segmentMatches: segment_matches,
        create: (boundary, birthday) => new Engine(msg.fvkHex, boundary, birthday),
        restore: (bytes) => Engine.restore(msg.fvkHex, bytes),
        load: () => loadCheckpoint(msg.id),
        save: (b) => (live ? saveAll(msg.id, live, b) : saveCheckpoint(msg.id, b)),
        files: msg.files,
        gateway: msg.gateway,
        birthday: msg.birthday,
        onStatus: (st) => {
          last = st;
          backoff = 2_000;
          post(st);
          // At the tip and idle: build the proving key now (~3 s, once per page) so the first
          // payment does not wait for it.
          if (st.phase === "synced") void fillDetails(msg.files, verifyDetails, segment_matches, () => (live ? saveAll(msg.id, live) : Promise.resolve(false)));
          if (st.phase === "synced" && !warmed) {
            warmed = true;
            setTimeout(() => {
              try {
                warm_prover();
              } catch {
                /* the first payment builds it instead */
              }
            }, 0);
          }
        },
        onEngine: (e) => {
          live = e as unknown as LiveEngine;
          // What this wallet learned before a reload (its own sends, memos read while pending).
          const eng = live;
          void loadCheckpoint(`${msg.id}:known`)
            .then((k) => {
              if (k && eng.load_known) eng.load_known(k);
            })
            .catch(() => undefined);
        },
        shouldStop: () => stopped,
        onSaveNow: (fn) => {
          saveHook = fn;
        },
        pageCursor,
        pageIndexOf,
        ...(msg.receipt && (Engine as unknown as { adopt_receipt?: unknown }).adopt_receipt
          ? {
              receipt: { bytes: new Uint8Array(msg.receipt.hex.match(/../g)!.map((h) => parseInt(h, 16))), lowBlock: msg.receipt.lowBlock, scannedDaa: msg.receipt.scannedDaa },
              adopt: (r: Uint8Array, node: string) =>
                (Engine as unknown as { adopt_receipt(f: string, r: Uint8Array, n: string, b: bigint): EngineLikeAny }).adopt_receipt(msg.fvkHex, r, node, BigInt(msg.birthday)),
              onReceipt: (adopted: boolean) => {
                // Used once: a restart (retry after an error) must not adopt it again.
                msg.receipt = undefined;
                (self as unknown as Worker).postMessage({ type: "receipt", adopted });
              },
            }
          : {}),
        loadAnchor: async () => {
          const b = await loadCheckpoint(`${msg.id}:anchor`);
          return b ? new TextDecoder().decode(b) : null;
        },
        saveAnchor: (json) => saveCheckpoint(`${msg.id}:anchor`, new TextEncoder().encode(json)),
        onPhase: (ev, fields) => (self as unknown as Worker).postMessage({ type: "diag", ev, fields }),
      });
      saveHook = null;
      return; // only a stop ends a run cleanly
    } catch (e) {
      saveHook = null;
      // A tree that disagrees with the node is never kept: the retry rebuilds from the birthday.
      if (String(e).includes("tree differs")) await deleteCheckpoint(msg.id);
      const prev: BrowserSyncStatus = last ?? { phase: "starting", scanned: 0, tip: 0, birthday: msg.birthday, balanceSompi: "0", notes: 0, verified: null };
      post({ ...prev, phase: "error", error: String(e) });
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 60_000);
    }
  }
};
