// "Run in this browser": the wallet engine inside the page. The viewing key is derived here from
// the seed this browser already holds and handed only to the in-page worker — no wallet service
// ever receives it. Public chain data comes from ZKas's chain files (Cloudflare CDN, then
// zkas.info) and the chain gateway, which see this browser's IP, as a node does.
import { RESERVED_PREFIX, ReservedCoinsError, reservations } from "../reserve";
import { accountSeedHex, fvkHex, knownAddressOfFvk, looksLikeHexSeed } from "../signer";
import { clearnetAllowed } from "../lib/privacy";
import { event as diagEvent } from "../diag";
import { deleteCheckpoint, walletIdFor } from "./store";
import { forgetScanReceipt, receiptForEngine } from "../scanreceipt";
import type { BrowserSyncStatus } from "./sync";

export type { BrowserSyncStatus } from "./sync";

/** Where the engine reads public chain data. On wallet.zkas.info both are served from the page's
 *  own origin (proxied there to zkas.info), so the site's strict CSP needs no new source; any
 *  other origin (development, a self-hosted copy) reads zkas.info directly. */
/** The chain files' Cloudflare R2 mirror: allowed by wallet.zkas.info's CSP and by the bucket's
 *  CORS rule for that origin only. Every segment is checked against the signed manifest, so the
 *  CDN cannot change what the wallet ingests; it sees the visitor's IP (disclosed in the UI). */
export const CHAIN_FILES_CDN = "https://pub-ae5ed92258b2437e985b69ab9947ef60.r2.dev";

export function browserSources(origin: string = globalThis.location?.origin ?? ""): { files: string[]; gateway: string } {
  if (/^https:\/\/wallet\.zkas\.info$/.test(origin)) {
    // CDN first, the site's own copy (VPS2 -> zkas.info) as the fallback mirror.
    return { files: [CHAIN_FILES_CDN, `${origin}/shielded-chain`], gateway: `${origin}/chain-gateway` };
  }
  return { files: ["https://zkas.info/shielded-chain"], gateway: "https://zkas.info/chain-gateway" };
}

let worker: Worker | null = null;

// ---------------------------------------------------------------------------------------------
// Keeping a catching-up sync alive in a background tab.
// ---------------------------------------------------------------------------------------------

/** Held while the engine is catching up. Chrome does not freeze (Energy Saver, or its own freezing
 *  of CPU-heavy background tabs) or proactively discard a tab holding a Web Lock: a frozen page
 *  freezes its engine worker too (measured: 0 CPU for the whole freeze). Shared, so two tabs of
 *  the wallet never wait on each other; released once synced so an idle wallet stays freezable. */
let syncLockRelease: (() => void) | null = null;
function holdSyncLock(on: boolean): void {
  if (!on) {
    syncLockRelease?.();
    syncLockRelease = null;
    return;
  }
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (syncLockRelease || !locks?.request) return;
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  syncLockRelease = release;
  locks.request("zkas-browser-sync", { mode: "shared" }, () => held).catch(() => undefined);
}

/** Phones dim the screen and then hide the page (iOS then suspends it): while a sync the user is
 *  watching is catching up, keep the screen on. Feature-detected; the browser drops the lock
 *  whenever the page is hidden, so it is asked for again on the next status while visible. */
type WakeSentinel = { released: boolean; release(): Promise<void> };
let wake: WakeSentinel | null = null;
let wakeAsking = false;
/** What the last call asked for: a request that resolves after the sync caught up is let go. */
let wakeWanted = false;
function holdWakeLock(on: boolean): void {
  const wl = (globalThis.navigator as unknown as { wakeLock?: { request(t: "screen"): Promise<WakeSentinel> } } | undefined)?.wakeLock;
  wakeWanted = on && !!wl;
  if (!on || !wl) {
    if (wake && !wake.released) void wake.release().catch(() => undefined);
    wake = null;
    return;
  }
  if ((wake && !wake.released) || wakeAsking || typeof document === "undefined" || document.visibilityState !== "visible") return;
  wakeAsking = true;
  wl.request("screen")
    .then((s) => {
      if (wakeWanted) wake = s;
      else void s.release().catch(() => undefined);
    })
    .catch(() => undefined)
    .finally(() => (wakeAsking = false));
}

/** Blocks behind the tip that still count as catching up once the engine has been at the tip: an
 *  at-the-tip engine reports "tip" for every new page (each poll, then "synced" again), and that
 *  steady state must not hold the screen on. A laptop waking after hours is far past this. */
export const CATCHUP_GAP_BLOCKS = 300;
let seenSynced = false;

/** Is the engine catching up (as opposed to following the tip)? Pure, for tests. */
export function catchingUp(s: Pick<BrowserSyncStatus, "phase" | "scanned" | "tip"> | null, everSynced: boolean): boolean {
  if (!s) return false;
  if (s.phase === "starting" || s.phase === "files") return true;
  if (s.phase !== "tip") return false;
  return !everSynced || (s.tip > 0 && s.tip - s.scanned > CATCHUP_GAP_BLOCKS);
}

/** What both locks follow: held while catching up, released once synced, stopped or failed. */
function keepAlive(s: Pick<BrowserSyncStatus, "phase" | "scanned" | "tip"> | null): void {
  if (s?.phase === "synced") seenSynced = true;
  const catching = catchingUp(s, seenSynced);
  holdSyncLock(catching);
  holdWakeLock(catching);
}

/** Can this page run the engine? (Workers, WebAssembly, IndexedDB, and clearnet allowed.) */
export function browserEngineAvailable(): boolean {
  return typeof Worker !== "undefined" && typeof WebAssembly !== "undefined" && typeof indexedDB !== "undefined" && clearnetAllowed();
}

/** The viewing key for `key`: a seed (or phrase), or a viewing key marked "fvk:" (a view-only
 *  session, which holds no seed). */
export async function viewKeyOf(key: string): Promise<string> {
  return key.startsWith("fvk:") ? key.slice(4) : fvkHex(key);
}

/** Start syncing the wallet whose seed is `seedHex` from `birthday` (DAA). Restarts if running. */
export async function startBrowserEngine(
  seedHex: string,
  birthday: number,
  onStatus: (s: BrowserSyncStatus) => void,
  receipt?: { hex: string; lowBlock: string; scannedDaa: number } | null,
  onReceipt?: (adopted: boolean) => void,
): Promise<void> {
  // Tor-only and onion modes must not make clearnet requests: a normal browser cannot route these
  // fetches through Tor, so the mode is refused rather than quietly leaking the IP.
  if (!clearnetAllowed()) throw new Error("Run in this browser needs clearnet access; it is off in Tor mode.");
  stopBrowserEngine();
  const fvk = await viewKeyOf(seedHex);
  const id = await walletIdFor(fvk);
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (ev: MessageEvent<{ type: string; status: BrowserSyncStatus; ev?: string; fields?: Record<string, unknown>; adopted?: boolean; id?: number; json?: string; error?: string }>) => {
    if (ev.data?.type === "receipt_export" && typeof ev.data.id === "number") {
      const done = receiptWaiters.get(ev.data.id);
      receiptWaiters.delete(ev.data.id);
      done?.(ev.data.json ? { json: ev.data.json } : { error: ev.data.error ?? "no answer" });
      return;
    }
    if (ev.data?.type === "status") {
      keepAlive(ev.data.status);
      onStatus(ev.data.status);
    }
    if (ev.data?.type === "receipt") onReceipt?.(!!ev.data.adopted);
    // Where a browser sync spends its time, in the diagnostic log (Settings -> Debug logs).
    if (ev.data?.type === "diag" && ev.data.ev) diagEvent("sync", `browser_${ev.data.ev}`, ev.data.fields ?? {});
  };
  const src = browserSources();
  w.postMessage({ type: "start", id, fvkHex: fvk, birthday, files: src.files, gateway: src.gateway, ...(receipt ? { receipt } : {}) });
  worker = w;
  seenSynced = false;
  keepAlive({ phase: "starting", scanned: 0, tip: 0 });
}

/** The page is being hidden or unloaded: ask the engine to write its checkpoint now, so a tab the
 *  browser then suspends or kills (iOS Safari does both) resumes from here. Returns whether an
 *  engine was asked. The worker saves only at a consistent boundary, once at a time. */
export function browserSaveNow(reason: string): boolean {
  if (!worker) return false;
  try {
    worker.postMessage({ type: "save", reason });
    return true;
  } catch {
    return false;
  }
}

let receiptId = 0;
const receiptWaiters = new Map<number, (a: { json?: string; error?: string }) => void>();
/** How long a move waits for the engine to write its receipt (it answers between pages). */
export const RECEIPT_EXPORT_WAIT_MS = 60_000;

/** This wallet's scan as walletd's `GET /api/wallet/scan-receipt` answers it, so a wallet moving
 *  out of this browser is carried instead of rescanned from its birthday. Rejects when there is
 *  no engine, it cannot export (see the engine's `scan_receipt`), or it does not answer in time:
 *  the move then goes ahead without one, as before. */
export function browserScanReceipt(): Promise<{ receipt: string; bytes: number; notes: number; scannedDaa: number; anchorLeaves: number; lowBlock?: string }> {
  const w = worker;
  if (!w) return Promise.reject(new Error("the wallet in this browser is not running"));
  const id = ++receiptId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (receiptWaiters.delete(id)) reject(new Error("the wallet in this browser did not answer"));
    }, RECEIPT_EXPORT_WAIT_MS);
    receiptWaiters.set(id, (a) => {
      clearTimeout(timer);
      if (!a.json) return reject(new Error(a.error ?? "no receipt"));
      try {
        resolve(JSON.parse(a.json));
      } catch (e) {
        reject(e);
      }
    });
    w.postMessage({ type: "receipt_export", id });
  });
}

export function stopBrowserEngine(): void {
  if (!worker) return;
  worker.postMessage({ type: "stop" });
  worker.terminate();
  worker = null;
  keepAlive(null);
  settleWaiters();
}

// ---------------------------------------------------------------------------------------------
// Browser mode: the app's wallet-service calls answered by the in-page engine.
// ---------------------------------------------------------------------------------------------

const MODE_KEY = "wallet_browser_engine";

/** Did the user choose "Run in this browser"? */
export function browserModeChosen(): boolean {
  try {
    return localStorage.getItem(MODE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Tell the service worker whether this browser runs the wallet, so it serves the app
 * cross-origin isolated (multi-threaded proofs, see public/sw.js). Resolves true once the
 * worker has stored the choice; false when there is no worker or it did not answer.
 */
export function syncCrossOriginIsolation(on: boolean): Promise<boolean> {
  // The worker's own isolation (COEP credentialless, used only when the server sends no COEP)
  // only where cross-origin frames can still be embedded credentialless (Chromium): Firefox
  // honours COEP credentialless but not the iframe attribute, so isolating it would blank the
  // live explorer embed. A page the SERVER isolates (COOP + COEP require-corp) is isolated in
  // every browser that supports it, Safari included, whatever this flag says: the engine worker
  // loads the threaded build whenever `crossOriginIsolated` is true (worker.ts).
  if (on && !isolationSafe()) on = false;
  return new Promise((resolve) => {
    try {
      const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
      if (!sw) return resolve(false);
      const timer = setTimeout(() => resolve(false), 3_000);
      void sw.ready.then((reg) => {
        const target = reg.active;
        if (!target) {
          clearTimeout(timer);
          return resolve(false);
        }
        const ch = new MessageChannel();
        ch.port1.onmessage = (e) => {
          clearTimeout(timer);
          resolve(!!(e.data as { ok?: boolean })?.ok);
        };
        target.postMessage({ type: "coi", on }, [ch.port2]);
      });
    } catch {
      resolve(false);
    }
  });
}

/** Reload once so the page comes back isolated, when it would make a difference: the wallet
 *  runs here, the page is not isolated yet, a worker controls it and the browser supports
 *  COEP credentialless (Chromium; elsewhere the next visit picks it up, or nothing changes).
 *  At most once a day, so a browser that still refuses cannot loop. A page the server already
 *  isolates never reloads (it is isolated). */
export function shouldReloadForIsolation(now = Date.now()): boolean {
  try {
    if (typeof window === "undefined" || window.crossOriginIsolated) return false;
    if (!navigator.serviceWorker?.controller) return false;
    if (!isolationSafe()) return false;
    const last = Number(localStorage.getItem(COI_RELOAD_KEY) || 0);
    if (now - last < 86_400_000) return false;
    localStorage.setItem(COI_RELOAD_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

const COI_RELOAD_KEY = "browser_coi_reload_at";

function isolationSafe(): boolean {
  try {
    return typeof HTMLIFrameElement !== "undefined" && "credentialless" in HTMLIFrameElement.prototype;
  } catch {
    return false;
  }
}

export function setBrowserModeChosen(on: boolean): void {
  void syncCrossOriginIsolation(on);
  try {
    if (on) localStorage.setItem(MODE_KEY, "1");
    else localStorage.removeItem(MODE_KEY);
  } catch {
    /* a session-only choice */
  }
}

let latest: BrowserSyncStatus | null = null;
/** The wallet the running engine syncs (by seed), so a switch of wallet restarts it. */
let running: { seedHex: string; address: string } | null = null;
let starting: Promise<void> | null = null;
let historyId = 0;
const historyWaiters = new Map<number, (json: string) => void>();

/** The engine's last reported state, or null before it has said anything. */
export function browserStatus(): BrowserSyncStatus | null {
  return latest;
}

type SendResult = { txid: string; feeSompi: number; merged?: number } | { error: string };
const sendWaiters = new Map<number, (r: SendResult) => void>();
let sendId = 0;

type VoteResult = { json: string } | { error: string };
const voteWaiters = new Map<number, (r: VoteResult) => void>();

function onWorkerMessage(ev: MessageEvent<{ type: string; id?: number; json?: string; status?: BrowserSyncStatus; result?: SendResult | VoteResult }>) {
  if (ev.data?.type === "voted" && ev.data.id !== undefined && ev.data.result) {
    voteWaiters.get(ev.data.id)?.(ev.data.result as VoteResult);
    voteWaiters.delete(ev.data.id);
    return;
  }
  if (ev.data?.type === "history" && ev.data.id !== undefined) {
    historyWaiters.get(ev.data.id)?.(ev.data.json ?? "");
    historyWaiters.delete(ev.data.id);
  }
  if (ev.data?.type === "sent" && ev.data.id !== undefined && ev.data.result) {
    sendWaiters.get(ev.data.id)?.(ev.data.result as SendResult);
    sendWaiters.delete(ev.data.id);
  }
}

const skOf = async (secret: string) => {
  const s = secret.trim();
  return looksLikeHexSeed(s) ? s.toLowerCase() : await accountSeedHex(s, 0);
};

/** Start proving this payment now, while the user reviews it (the Confirm screen): the proof
 *  takes ~8 s in a browser, so pressing Confirm then only submits. Fire-and-forget; a later
 *  `browserSend` of exactly this payment uses it, anything else proves afresh. */
export async function browserPrepareAhead(secret: string, to: string, amountFc: number, memo: string): Promise<void> {
  const w = worker;
  if (!w || !running) return;
  const skHex = await skOf(secret);
  w.postMessage({ type: "prepare", id: 0, skHex, to: to.trim(), amountSompi: BigInt(Math.round(amountFc * 1e8)).toString(), memo: memo ?? "", recoverable: !browserPrivateSends(running.address), reserved: reservedList(running.address) });
}

const PRIVATE_KEY = (address: string) => `browser_private_sends:${address}`;

/** The wallet's "private sends" setting in browser mode (off by default, as on the service). */
export function browserPrivateSends(address: string): boolean {
  try {
    return localStorage.getItem(PRIVATE_KEY(address)) === "1";
  } catch {
    return false;
  }
}

/** `POST /api/wallet/settings` in browser mode: kept on this page, applied to every payment. */
export async function setBrowserPrivateSends(on: boolean): Promise<{ recoverableHistory: boolean; privateSends: boolean }> {
  const w = resolver ? await resolver().catch(() => null) : null;
  if (!w) throw new Error("There is no wallet in this browser.");
  try {
    if (on) localStorage.setItem(PRIVATE_KEY(w.address), "1");
    else localStorage.removeItem(PRIVATE_KEY(w.address));
  } catch {
    throw new Error("This browser refused to store the setting.");
  }
  return { recoverableHistory: true, privateSends: on };
}

/** Prove and submit in the worker; resolves to its result or throws its error. */
async function workerSend(msg: Record<string, unknown>): Promise<{ txid: string; feeSompi: number; merged?: number }> {
  const w = worker;
  if (!w || !running) throw new Error("The wallet is still starting in this browser; try again in a moment.");
  const id = ++sendId;
  const result = await new Promise<SendResult>((resolve) => {
    sendWaiters.set(id, resolve);
    w.postMessage({ type: "send", id, to: "", amountSompi: "0", memo: "", recoverable: !browserPrivateSends(running!.address), reserved: reservedList(running!.address), ...msg });
    setTimeout(() => {
      if (sendWaiters.delete(id)) resolve({ error: "The payment took too long to prepare in this browser. Check History before trying again." });
    }, 600_000);
  });
  if ("error" in result) {
    // The engine refused to take coins a vote depends on: the Send screen asks, then repeats.
    if (result.error.startsWith(RESERVED_PREFIX)) throw new ReservedCoinsError(result.error.slice(RESERVED_PREFIX.length).trim());
    throw new Error(result.error);
  }
  return result;
}

/** The wallet's live reservations in the shape the engine takes. */
function reservedList(address: string): { position: number; until_daa: number | null }[] {
  return reservations(address).map((r) => ({ position: r.position, until_daa: r.until_daa }));
}

/** Wallet tools -> Batch send, in browser mode: every payee in ONE transaction proven here. */
export async function browserSendMany(secret: string, payees: { to: string; amount_sompi: string; memo?: string }[]): Promise<{ payees: number; tx_count: number; txid: string; fee_sompi: number }> {
  const r = await workerSend({ skHex: await skOf(secret), payees: payees.map((p) => ({ ...p, to: p.to.trim() })) });
  return { payees: payees.length, tx_count: 1, txid: r.txid, fee_sompi: r.feeSompi };
}

/** Wallet tools -> Combine coins, in browser mode: merges the smallest settled coins into one. */
export async function browserConsolidate(secret: string): Promise<{ consolidated: number; notes_remaining: number; txid: string }> {
  const before = latest?.notes ?? 0;
  const r = await workerSend({ skHex: await skOf(secret), consolidate: true });
  const merged = r.merged ?? 0;
  return { consolidated: merged, notes_remaining: Math.max(1, before - merged + 1), txid: r.txid };
}

async function workerVote<T>(msg: Record<string, unknown>): Promise<T> {
  const w = worker;
  if (!w || !running) throw new Error("The wallet is still starting in this browser; try again in a moment.");
  const id = ++sendId;
  const result = await new Promise<VoteResult>((resolve) => {
    voteWaiters.set(id, resolve);
    w.postMessage({ type: "vote", id, reserved: reservedList(running!.address), ...msg });
    setTimeout(() => {
      if (voteWaiters.delete(id)) resolve({ error: "The vote took too long to prepare in this browser." });
    }, 600_000);
  });
  if ("error" in result) throw new Error(result.error);
  return JSON.parse(result.json) as T;
}

/** What the wallet in this browser can vote with in a poll: its coins from the poll's snapshot,
 *  as groups of tree positions (one ballot each), leaving out the coins at `exclude`. Nothing
 *  leaves the page. */
export function browserVoteWeight(
  pollHex: string,
  exclude: number[] = [],
  carriers: string[] = [],
): Promise<{ poll_id: string; weight_sompi: string; notes: number; groups: { positions: number[]; weight_sompi: string }[]; spent_since_snapshot?: boolean }> {
  return workerVote({ op: "weight", pollHex, exclude, carriers });
}

/** Whether every coin at `positions` is back in this wallet, unspent: a payment that parked
 *  them was never mined. */
export function browserUnspent(positions: number[]): Promise<boolean> {
  return workerVote({ op: "unspent", pollHex: "", positions });
}

/** Build, prove and sign one ballot here, with this browser's key. Nothing is spent or sent. */
export async function browserBallot(secret: string, pollHex: string, choice: number, positions: number[]): Promise<{ poll_id: string; choice: number; weight_sompi: string; ballot_hex: string; reveal_hex?: string | null }> {
  return workerVote({ op: "ballot", pollHex, skHex: await skOf(secret), choice, positions });
}

/** Post a finished ballot on chain from this wallet: one ordinary payment whose only cost is
 *  its fee (0.13 to 0.21 ZKAS). `voted` lists the positions of this wallet's coins that have
 *  voted in the poll, this ballot's included: the fee is paid from one of those or from a coin
 *  received after the snapshot, never from a snapshot coin that still has to vote.
 *
 *  `positions` is the coin that pays. `lost` means the submit got no answer: the transaction
 *  `txid` may or may not be on its way, and its coin is held back meanwhile. */
export async function browserPostBallot(
  secret: string,
  pollHex: string,
  ballotHex: string,
  voted: number[],
  /** The coin the confirmed plan kept out of the vote to pay (only from an engine that named it). */
  feeCoin?: number,
): Promise<{ txid: string; fee_sompi: number; positions: number[]; lost?: boolean }> {
  return workerVote({ op: "post", pollHex, skHex: await skOf(secret), ballotHex, voted, ...(feeCoin !== undefined ? { feeCoin } : {}) });
}

/** This wallet's coins at a voter roll's snapshot, in groups of up to four (one registration
 *  each), leaving out `exclude` (positions already registered). */
export function browserRollWeight(rollHex: string, exclude: number[] = []): Promise<{ roll_id: string; weight_sompi: string; notes: number; groups: { positions: number[]; weight_sompi: string }[] }> {
  return workerVote({ op: "roll_weight", pollHex: "", rollHex, exclude });
}

/** Register the coins at `positions` on a roll and post the registration from this wallet. The
 *  fee coin is never one of `registered` (every coin registered on the roll): paying with one
 *  would move it and drop its registration. */
export async function browserRegister(
  secret: string,
  rollHex: string,
  positions: number[],
  notes: number,
  registered: number[],
): Promise<{ txid: string; fee_sompi: number; positions: number[]; weight_sompi: string; lost?: boolean }> {
  return workerVote({ op: "register", pollHex: "", rollHex, skHex: await skOf(secret), positions, notes, registered });
}

/** This wallet's pool notes for a poll voted from a roll's pool (found with the vote key the
 *  seed gives), grouped into ballots. `recordsHex`: the poll's pool records. */
export async function browserPoolWeight(
  secret: string,
  pollHex: string,
  recordsHex: string,
  exclude: number[] = [],
): Promise<{
  poll_id: string;
  weight_sompi: string;
  notes: number;
  groups: { positions: number[]; weight_sompi: string }[];
  /** Every pool note of the wallet: its size, whether that is a standard size, whether it is free (not in `exclude`). */
  each?: { position: number; weight_sompi: string; standard: boolean; free: boolean }[];
}> {
  return poolVote({ op: "pool_weight", pollHex, skHex: await skOf(secret), recordsHex, exclude });
}

// Votes from a roll's pool need no synced wallet (the seed, the poll and the pool's records are
// enough), so they are built on the device in every mode. When no engine is syncing in this
// browser, a worker of their own does it; it downloads nothing and holds no wallet.
let poolWorker: Worker | null = null;
async function poolVote<T>(msg: Record<string, unknown>): Promise<T> {
  if (worker && running) return workerVote<T>(msg);
  if (typeof Worker === "undefined" || typeof WebAssembly === "undefined") throw new Error("This device cannot build a private vote (no WebAssembly worker).");
  if (!poolWorker) {
    poolWorker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    poolWorker.onmessage = onWorkerMessage;
  }
  const w = poolWorker;
  const id = ++sendId;
  const result = await new Promise<VoteResult>((resolve) => {
    voteWaiters.set(id, resolve);
    w.postMessage({ type: "vote", id, ...msg });
    setTimeout(() => {
      if (voteWaiters.delete(id)) resolve({ error: "The vote took too long to prepare on this device." });
    }, 600_000);
  });
  if ("error" in result) throw new Error(result.error);
  return JSON.parse(result.json) as T;
}

/** Build one ballot from pool notes, signed with the vote key. */
export async function browserPoolBallot(
  secret: string,
  pollHex: string,
  recordsHex: string,
  choice: number,
  positions: number[],
): Promise<{ poll_id: string; choice: number; weight_sompi: string; ballot_hex: string; reveal_hex?: string | null }> {
  return poolVote({ op: "pool_ballot", pollHex, skHex: await skOf(secret), recordsHex, choice, positions });
}

/** Publish reveals of this wallet's sealed ballots, in one payment. */
export async function browserPostReveals(secret: string, pollHex: string, reveals: string[]): Promise<{ txid: string; fee_sompi: number; positions: number[]; lost?: boolean }> {
  return workerVote({ op: "reveals", pollHex, skHex: await skOf(secret), reveals });
}

/** Build a delegation on the device: this wallet's pool notes on a roll (up to four, never the
 *  pool positions in `exclude`) paid to another holder's vote address, signed with the vote key.
 *  Needs no synced wallet. */
export async function devicePoolTransfer(
  secret: string,
  rollHex: string,
  recordsHex: string,
  to: string,
  exclude: number[],
): Promise<{ roll_id: string; weight_sompi: string; notes: number; positions: number[]; left: number; transfer_hex: string }> {
  return poolVote({ op: "pool_transfer", pollHex: "", rollHex, skHex: await skOf(secret), recordsHex, to, exclude });
}

/** Announce a poll on chain, paying a fee of at least `feeSompi`. */
export async function browserAnnounce(secret: string, pollHex: string, feeSompi: string): Promise<{ txid: string; fee_sompi: number; positions: number[]; lost?: boolean }> {
  return workerVote({ op: "announce", pollHex, skHex: await skOf(secret), feeSompi });
}

/** Publish a poll's proposal text (hex) on chain. */
export async function browserPostText(secret: string, pollHex: string, textHex: string): Promise<{ txid: string; fee_sompi: number; positions: number[]; lost?: boolean }> {
  return workerVote({ op: "text", pollHex, skHex: await skOf(secret), textHex });
}

/** Pay `amountFc` ZKAS to `to` from the wallet running in this browser: the payment is built
 *  and proven in the page's worker, signed with this browser's key, and submitted through the
 *  chain gateway. The same result shape as the service path, so History and the balance treat
 *  it identically. Proving takes from a few seconds to a minute in a browser. */
export async function browserSend(secret: string, to: string, amountFc: number, memo: string, spendReserved = false): Promise<{ txid: string; fee_sompi: number }> {
  const r = await workerSend({ skHex: await skOf(secret), to: to.trim(), amountSompi: BigInt(Math.round(amountFc * 1e8)).toString(), memo: memo ?? "", spendReserved });
  return { txid: r.txid, fee_sompi: r.feeSompi };
}

const LAST_KEY = (address: string) => `browser_last_status:${address}`;
const SYNCED_KEY = (address: string) => `browser_last_synced:${address}`;

function lastSynced(address: string): { scanned: number; at: number } | null {
  try {
    const v = JSON.parse(localStorage.getItem(SYNCED_KEY(address)) || "null");
    return v && typeof v.scanned === "number" && typeof v.at === "number" ? v : null;
  } catch {
    return null;
  }
}
/** A synced report this recent still describes a wallet restarting at the same position. */
const RESUME_FRESH_MS = 10 * 60_000;

/** The engine's last report for `address`, kept so a reloaded page shows where the wallet was
 *  (not its birthday, i.e. 0%) during the second before the engine speaks. */
function lastReported(address: string): (BrowserSyncStatus & { at?: number }) | null {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_KEY(address)) || "null");
    return v && typeof v.scanned === "number" ? (v as BrowserSyncStatus & { at?: number }) : null;
  } catch {
    return null;
  }
}

/** Would the engine, restarting now from its checkpoint, still be up to date? Its last report
 *  was synced, recently, at the position it restarts from, and no rescan was asked for since
 *  (a rescan drops both reports). The same rule `browserServiceStatus` applies while the engine
 *  starts; the app uses it for the status it opens on, before the first poll. */
export function browserMayResumeSynced(address: string, now = Date.now()): boolean {
  const was = lastSynced(address);
  const last = lastReported(address);
  return !!was && !!last && last.scanned >= was.scanned && now - was.at < RESUME_FRESH_MS;
}

async function startFor(w: BrowserWallet): Promise<void> {
  latest = null;
  running = { seedHex: w.seedHex, address: w.address };
  // A "Public service" wallet moving here: its service's scan, if one was carried.
  const receipt = receiptForEngine(w.address);
  await startBrowserEngine(w.seedHex, w.birthday, (st) => {
    latest = st;
    if (st.scanned > 0 && st.phase !== "error") {
      try {
        localStorage.setItem(LAST_KEY(w.address), JSON.stringify({ ...st, at: Date.now() }));
        if (st.phase === "synced") localStorage.setItem(SYNCED_KEY(w.address), JSON.stringify({ scanned: st.scanned, at: Date.now() }));
      } catch {
        /* a convenience only */
      }
    }
  }, receipt, () => forgetScanReceipt(w.address));
  worker?.addEventListener("message", onWorkerMessage);
}

function stopAll(): void {
  stopBrowserEngine();
  running = null;
  latest = null;
}

/** A stopped worker answers nothing: settle everyone still waiting on it now, instead of
 *  leaving a Send screen on "proving" until its 10-minute timeout. */
function settleWaiters(): void {
  for (const [id, done] of sendWaiters) {
    sendWaiters.delete(id);
    done({ error: "The wallet in this browser was stopped or switched before the payment was sent. Nothing was sent." });
  }
  for (const [id, done] of voteWaiters) {
    voteWaiters.delete(id);
    done({ error: "The wallet in this browser was stopped or switched before the vote was finished." });
  }
  for (const [id, done] of receiptWaiters) {
    receiptWaiters.delete(id);
    done({ error: "The wallet in this browser was stopped" });
  }
  // "" = no answer: each waiter falls back to its wallet's last list (never stored as one).
  for (const [id, done] of historyWaiters) {
    historyWaiters.delete(id);
    done("");
  }
}

/** The engine's history in the wallet service's `/api/wallet/history` shape. */
const HISTORY_KEY = (address: string, limit: number, offset: number) => `browser_history:${address}:${limit}:${offset}`;
/** How long History waits for a busy engine before answering with the last list it gave. */
export const HISTORY_BUSY_WAIT_MS = 1_500;

function lastHistory(address: string, limit: number, offset: number): string | null {
  try {
    return localStorage.getItem(HISTORY_KEY(address, limit, offset));
  } catch {
    return null;
  }
}

/** The engine's history in the wallet service's `/api/wallet/history` shape.
 *
 *  The worker answers between pages: while it ingests or proves, a request waits. It used to
 *  wait up to 10 s and then answer an EMPTY list, which the History screen shows as "Nothing
 *  yet" over a wallet with payments (a user log: 10,001 ms, mid catch-up). Now the last list
 *  this wallet's engine gave is the answer after a short wait, and it is replaced as soon as
 *  the engine answers. Empty only when there has never been one. */
export function browserHistory(limit: number, offset: number): Promise<string> {
  const empty = JSON.stringify({ recoverableHistory: true, total: 0, rows: [] });
  const address = running?.address ?? null;
  const known = address ? lastHistory(address, limit, offset) : null;
  const w = worker;
  if (!w) return Promise.resolve(known ?? empty);
  const id = ++historyId;
  return new Promise((resolve) => {
    let settled = false;
    const done = (json: string) => {
      if (settled) return;
      settled = true;
      resolve(json);
    };
    historyWaiters.set(id, (json: string) => {
      if (address && json) {
        try {
          localStorage.setItem(HISTORY_KEY(address, limit, offset), json);
        } catch {
          /* a convenience only */
        }
      }
      done(json || known || empty);
    });
    w.postMessage({ type: "history", id, limit, offset });
    if (known) setTimeout(() => done(known), HISTORY_BUSY_WAIT_MS);
    setTimeout(() => {
      if (historyWaiters.delete(id)) done(known ?? empty);
    }, 10_000);
  });
}

const fc = (sompi: string) => {
  const v = BigInt(sompi || "0");
  return `${v / 100_000_000n}.${(v % 100_000_000n).toString().padStart(8, "0")}`;
};

export interface BrowserWallet {
  seedHex: string;
  address: string;
  birthday: number;
}
let resolver: (() => Promise<BrowserWallet | null>) | null = null;

/** How the engine finds the active wallet (registered by the app, which knows where seeds live).
 *  Null when this browser holds no wallet yet. */
export function setBrowserWalletResolver(fn: () => Promise<BrowserWallet | null>): void {
  resolver = fn;
}

// The chain tip, for a browser that holds no wallet yet: creating one needs a birthday.
let tipCache: { at: number; tip: number } | null = null;
async function gatewayTip(): Promise<number> {
  if (tipCache && Date.now() - tipCache.at < 10_000) return tipCache.tip;
  try {
    const r = await fetch(`${browserSources().gateway}/tip`, { cache: "no-store" });
    const tip = Number((await r.json())?.virtual_daa_score) || 0;
    if (tip > 0) tipCache = { at: Date.now(), tip };
    return tip || (tipCache?.tip ?? 0);
  } catch {
    return tipCache?.tip ?? 0;
  }
}

const BIRTHDAY_KEY = (address: string) => `browser_birthday:${address}`;

/** Has this browser registered `address` (create, import, restore, or the app's re-register of
 *  an existing wallet)? The engine starts only then: the create flow stores the seed BEFORE it
 *  registers, and a status poll in that gap started the engine at birthday 0 — a genesis scan
 *  for a wallet born a minute ago, pinned there by its checkpoint (found end-to-end, 1 Nov). */
export function browserRegistered(address: string): boolean {
  try {
    return localStorage.getItem(BIRTHDAY_KEY(address)) !== null;
  } catch {
    return true; // storage refused: fall back to the app's own birthday record
  }
}

const RESCAN_KEY = (address: string) => `browser_rescan_from:${address}`;

/** The birthday a rescan the user asked for starts from, when there is one (0 = genesis). It
 *  overrides the earliest-birthday rule: "scan again from this date" is the user's choice. */
export function browserRescanFrom(address: string): number | null {
  try {
    const v = localStorage.getItem(RESCAN_KEY(address));
    return v === null ? null : Math.max(0, Number(v) || 0);
  } catch {
    return null;
  }
}

/** `POST /api/wallet/rescan` in browser mode: stop the engine, drop this wallet's checkpoint and
 *  last report, and let the next status poll start it again from `birthday` (genesis when
 *  omitted, as the wallet service does). Nothing leaves the page. */
export async function browserRescan(birthday?: number): Promise<{ rescanning: boolean }> {
  const w = resolver ? await resolver().catch(() => null) : null;
  if (!w?.seedHex) throw new Error("There is no wallet in this browser to rescan.");
  stopAll();
  await deleteCheckpoint(await walletIdFor(await viewKeyOf(w.seedHex)));
  try {
    localStorage.removeItem(LAST_KEY(w.address));
    localStorage.removeItem(SYNCED_KEY(w.address));
    localStorage.setItem(RESCAN_KEY(w.address), String(birthday && birthday > 0 ? Math.floor(birthday) : 0));
  } catch {
    /* without storage the engine restarts from the wallet's birthday */
  }
  return { rescanning: true };
}

/** The birthday recorded when this browser registered `address` (0 when it did not). */
export function browserBirthday(address: string): number {
  try {
    return Number(localStorage.getItem(BIRTHDAY_KEY(address))) || 0;
  } catch {
    return 0;
  }
}

// The viewing key -> address. A key this page derived from a seed already has its address, from
// the signer (src/signer: fvkHex): every create, restore, add-account and switch to this mode.
// Only a key that arrived alone (a view-only import) needs the engine, lazily loaded for it —
// 6.4 MB the page downloaded and compiled, measured, just to name the address (5 Dec).
let addressFn: Promise<(fvk: string) => string> | null = null;
async function addressOfFvk(fvk: string): Promise<string> {
  try {
    const known = knownAddressOfFvk(fvk);
    if (known) return known;
  } catch {
    /* no signer here: the engine answers */
  }
  addressFn ??= (async () => {
    const [m, u] = await Promise.all([import("./pkg/zkas_web_engine.js"), import("./pkg/zkas_web_engine_bg.wasm?url")]);
    await m.default({ module_or_path: u.default });
    return m.address_of_fvk;
  })();
  return (await addressFn)(fvk);
}

/** `POST /api/wallet/watch` in browser mode: nothing leaves the page. The address is derived
 *  here from the viewing key and the birthday recorded for the engine, which starts (or switches)
 *  on the next status poll once the app has stored the wallet's seed. */
export async function browserWatch(fvk: string, birthday: number): Promise<{ address: string }> {
  const address = await addressOfFvk(fvk.trim().toLowerCase());
  browserRegisterAddress(address, birthday);
  return { address };
}

/** Record `address` as registered in this browser from `birthday` (the earlier of it and any
 *  birthday already recorded wins; 0 = from genesis). What `browserWatch` does once it knows the
 *  address; the app calls it directly for a wallet whose address and birthday it already holds. */
export function browserRegisterAddress(address: string, birthday: number): void {
  try {
    const had = browserBirthday(address);
    // The EARLIER birthday wins: re-registering with a later one must never skip history.
    const b = had > 0 && birthday > 0 ? Math.min(had, birthday) : had > 0 ? had : birthday;
    if (b > 0) localStorage.setItem(BIRTHDAY_KEY(address), String(b));
    else localStorage.setItem(BIRTHDAY_KEY(address), "0");
    // A rescan's start stays the user's choice, unless this registration knows an earlier one.
    const r = browserRescanFrom(address);
    if (r !== null && r > 0 && b >= 0 && b < r) localStorage.setItem(RESCAN_KEY(address), String(b));
  } catch {
    /* the app's own birthday record is used instead */
  }
}

/** The engine's state as the wallet service's `/api/status` answer, so every screen reads it
 *  unchanged. Starts, switches or stops the engine to follow the wallet this browser holds now. */
export async function browserServiceStatus(): Promise<Record<string, unknown>> {
  const w = resolver ? await resolver().catch(() => null) : null;
  if (!w || !w.seedHex) {
    if (worker) stopAll();
    const tip = await gatewayTip();
    return {
      has_wallet: false,
      address: null,
      network: "mainnet",
      node_connected: tip > 0,
      daa_score: tip,
      synced: false,
      scanned_blocks: 0,
      chain_len: tip,
      balance_sompi: "0",
      balance_fc: "0.00000000",
      note_count: 0,
      updated_unix: Math.floor(Date.now() / 1000),
      error: null,
    };
  }
  // By address, not by key: a view-only session hands over a viewing key ("fvk:…") and a typed
  // PIN later the seed, for the same wallet. That must not restart the engine.
  if (!running || running.address !== w.address || !worker) {
    if (!starting) {
      starting = startFor(w)
        .catch((e) => {
          running = null;
          latest = { phase: "error", scanned: 0, tip: 0, birthday: w.birthday, balanceSompi: "0", notes: 0, verified: null, error: String(e) };
        })
        .finally(() => {
          starting = null;
        });
    }
    // With a saved report there is something true to show now: answer from it while the
    // engine starts (worker, key derivation ~1 s on a phone) instead of holding the first
    // status, and so the balance, behind that start.
    if (!lastReported(w.address)) await starting;
  }
  // Until the engine reports, its last report for this wallet (marked not synced).
  const s = latest ?? (() => {
    const last = lastReported(w.address);
    return last ? { ...last, phase: "starting" as const } : null;
  })();
  const tip = s?.tip || (await gatewayTip());
  // A reload restores the checkpoint and reports "starting" (no tip yet) for a moment; read as
  // "not synced" that flashed "Catching up 0.0%" over a wallet that was up to date a second
  // earlier. Resuming exactly where a recent synced report left off is still up to date (not
  // yet spend-ready: the engine has not re-checked the tip).
  // Same for the few blocks of catch-up right after ("tip"), against the last SYNCED report
  // (the last report itself is overwritten by them).
  const was = s && (s.phase === "starting" || s.phase === "tip") ? lastSynced(w.address) : null;
  const resumed = !!was && s!.scanned >= was.scanned && Date.now() - was.at < RESUME_FRESH_MS;
  const bal = s?.balanceSompi ?? "0";
  const spendable = s?.spendableSompi ?? "0";
  // Without an anchor the engine cannot tell matured coins from maturing ones (spendable reads
  // 0): saying the whole balance was still "arriving" was false for a coin 50 minutes old (test
  // wallet, 2 Nov). Nothing is called maturing until the anchor is known, a second or two.
  const maturing = s?.spendReady || s?.anchorKnown ? (s?.maturingSompi ?? "0") : "0";
  const pin = s?.pendingInSompi ?? "0";
  const pout = s?.pendingOutSompi ?? "0";
  const pchange = s?.pendingChangeSompi ?? "0";
  return {
    has_wallet: true,
    address: w.address,
    birthday: w.birthday,
    network: "mainnet",
    node_connected: !!s && s.phase !== "error",
    daa_score: tip,
    synced: s?.phase === "synced" || resumed,
    spend_ready: s?.phase === "synced" && !!s.spendReady,
    // "Starting" with a restored checkpoint already knows its position: not "opening".
    loading: !s || (s.phase === "starting" && !(s.scanned > 0)),
    scanned_blocks: s?.scanned || w.birthday,
    // A chain file is downloading: the only progress there is to show until it is whole.
    maturing_eta_secs: s?.maturingEtaSecs ?? null,
    download_pct: s?.downloadTotal ? Math.min(99, Math.floor((100 * (s.downloadDone ?? 0)) / s.downloadTotal)) : null,
    chain_len: tip,
    balance_sompi: bal,
    balance_fc: fc(bal),
    spendable_sompi: spendable,
    spendable_fc: fc(spendable),
    maturing_sompi: maturing,
    maturing_fc: fc(maturing),
    pending_in_sompi: pin,
    pending_in_fc: fc(pin),
    pending_out_sompi: pout,
    pending_out_fc: fc(pout),
    pending_change_sompi: pchange,
    pending_change_fc: fc(pchange),
    note_count: s?.notes ?? 0,
    updated_unix: Math.floor(Date.now() / 1000),
    error: s?.phase === "error" ? (s.error ?? "error") : null,
    watch_only: false,
    private_sends: browserPrivateSends(w.address),
  };
}
