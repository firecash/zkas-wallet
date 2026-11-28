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
  prepare_send?(skHex: string, to: string, amount: bigint, memo: string): string;
  prepare_payment?(skHex: string, payeesJson: string, optsJson: string): string;
  mark_sent?(positionsJson: string, txidHex: string, outflow: bigint): void;
  unspent?(positionsJson: string): boolean;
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
    let man: { segments: number[]; chunks: DetailChunk[] } | null = null;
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
    const published = new Set(man.segments);
    const needed = new Map<string, DetailChunk>();
    for (const w of wanted) {
      const c = man.chunks.find((x) => x.from_daa <= w.daa && w.daa < x.to_daa);
      if (c?.file && published.has(c.segment)) needed.set(c.file, c);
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
      return JSON.parse(eng.prepare_payment(msg.skHex, JSON.stringify(payees), JSON.stringify({ consolidate: !!msg.consolidate, recoverable: msg.recoverable !== false }))) as Prepared;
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
  const prepared = p;
  const bytes = new Uint8Array(prepared.bundle_hex.match(/../g)!.map((h) => parseInt(h, 16)));
  let r: Response;
  try {
    r = await fetch(`${current.gateway}/submit`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });
  } catch {
    // No answer: the payment may or may not be on the network. Park its coins under the
    // transaction id it would have (they return on their own if it never lands), so a retry
    // cannot build a second payment from them, and say so instead of "nothing was sent".
    if (prepared.txid) {
      eng.mark_sent(JSON.stringify(prepared.positions), prepared.txid, BigInt(prepared.outflow));
      await saveAll(current.id, eng);
    }
    return { error: "The connection dropped while this payment was being sent, so it is not known whether it went out. Check History in a minute; its coins are held back meanwhile, so trying again cannot pay twice." };
  }
  if (!r.ok) return { error: (await r.text().catch(() => "")) || `The network refused the payment (${r.status}). Nothing was sent.` };
  const { txid } = (await r.json()) as { txid: string };
  // Parked, not deleted: the notes leave the balance now and come back on their own if the
  // payment is never mined. Saved at once, so a reload cannot offer the same notes again.
  eng.mark_sent(JSON.stringify(prepared.positions), txid, BigInt(prepared.outflow));
  await saveAll(current.id, eng);
  return { txid, feeSompi: prepared.fee, merged: prepared.merged };
}

const post = (status: BrowserSyncStatus) => (self as unknown as Worker).postMessage({ type: "status", status });

self.onmessage = async (ev: MessageEvent<StartMessage | SendMessage | { type: "stop" } | { type: "history"; id: number; limit: number; offset: number }>) => {
  const msg = ev.data;
  if (msg.type === "stop") {
    stopped = true;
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
  if (msg.type !== "start") return;
  stopped = false;
  current = msg;
  ready ??= loadEngine().then((r) => {
    console.info(`zkas browser engine: ${r.threads > 1 ? `${r.threads} threads` : "single-threaded"}`);
    return r;
  });
  const { m } = await ready;
  const { Engine, segment_matches, verify_manifest, warm_prover } = m;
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
      return; // only a stop ends a run cleanly
    } catch (e) {
      // A tree that disagrees with the node is never kept: the retry rebuilds from the birthday.
      if (String(e).includes("tree differs")) await deleteCheckpoint(msg.id);
      const prev: BrowserSyncStatus = last ?? { phase: "starting", scanned: 0, tip: 0, birthday: msg.birthday, balanceSompi: "0", notes: 0, verified: null };
      post({ ...prev, phase: "error", error: String(e) });
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 60_000);
    }
  }
};
