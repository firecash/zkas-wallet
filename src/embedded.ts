// The on-device wallet engine for the native Android app.
//
// Runs zkas-walletd IN THIS APP (the EmbeddedEngine native plugin → the
// zkas-walletd-mobile Rust .so) bound to a loopback port, exactly as the Tauri
// desktop shell runs it. The SPA then talks to http://127.0.0.1:<port>. The seed
// and full viewing key never leave the phone; the engine pulls compact block
// records from a public node and trial-decrypts locally.
//
// This is the SOVEREIGN option. The hosted service stays available as the fast,
// zero-setup default; this is opt-in (first run + Settings → Wallet service).

import { registerPlugin } from "@capacitor/core";
import { elapsedSince } from "./lib/elapsed";
import { isNative } from "./api";
import { isDesktop } from "./desktop";
import { desktopServices } from "./desktop-services";
import { knownWalletTokens } from "./walletstate";
import { filterEngineText } from "./diag/parts";
import i18n from "./i18n";

interface EmbeddedEnginePlugin {
  start(opts: { nodeAddr?: string; secret?: string; socks?: string; fastSync?: boolean; chainFilesUrl?: string }): Promise<{ port: number }>;
  stop(): Promise<void>;
  wipe(): Promise<{ files: number }>;
  status(): Promise<{ port: number; running: boolean }>;
  logs(): Promise<{ text: string }>;
  lastExit(): Promise<{
    available: boolean;
    count?: number;
    error?: string;
    exits?: Array<{
      reason: number;
      reasonName: string;
      status: number;
      importance: number;
      rssKb: number;
      timestamp: number;
      description: string;
    }>;
  }>;
  setDebugLogs(opts: { on: boolean }): Promise<void>;
  keepAlive(opts: { on: boolean }): Promise<void>;
  /// Stop starting the engine at process start (Android: EngineControl.earlyStart). Absent
  /// from builds before it; callers tolerate that.
  forgetStart?(): Promise<void>;
}

const Native = registerPlugin<EmbeddedEnginePlugin>("EmbeddedEngine");

const CHOICE_KEY = "wallet_service_embedded";
const NODE_KEY = "wallet_embedded_node";

/** The node's gRPC port. The engine dials `grpc://<address>`, so an address without a
 * port means port 80 — the web server on the same host, which answers HTTP/1 and fails
 * every call with an HTTP/2 FRAME_SIZE_ERROR the app reports as "cannot reach the ZKas
 * node". `seed.zkas.info` typed (or saved) without its port did exactly that. */
export const ZKAS_RPC_PORT = 16110;

/** An address the engine can dial: `host:port`, `[v6]:port` or an IPv4 with a port.
 * A bare host or a bare IPv6 gets the node's gRPC port; a scheme or a trailing slash
 * that people paste from a browser is dropped. Anything already carrying a port is
 * left exactly as written. */
/** A port the engine will actually dial. The engine parses it as a u16 and falls back to
 * the default when it does not fit, so anything this accepts but the engine rejects makes
 * the app DISPLAY one node while the engine talks to another: `host:99999` showed as
 * typed and connected to `host:16110`. Same rule on both sides, so what is shown is what
 * is dialled. Port 0 is not dialable either. */
function usablePort(p: string): boolean {
  if (!/^\d+$/.test(p)) return false;
  const n = Number(p);
  return n >= 1 && n <= 65535;
}

export function normalizeNodeAddr(v: string): string {
  let a = (v || "").trim().replace(/^grpc:\/\//i, "").replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  // A pasted URL can carry a path ("https://host/rpc"); keeping it produced the
  // un-dialable host "host/rpc:16110". The authority is everything before the first "/".
  a = a.split("/")[0];
  if (!a) return "";
  if (a.startsWith("[")) {
    const i = a.lastIndexOf("]:");
    return i >= 0 && usablePort(a.slice(i + 2)) ? a : `${a.replace(/\]:.*$/, "]")}:${ZKAS_RPC_PORT}`;
  }
  const colons = (a.match(/:/g) || []).length;
  if (colons > 1) return `[${a}]:${ZKAS_RPC_PORT}`; // bare IPv6
  if (colons === 1) return usablePort(a.slice(a.lastIndexOf(":") + 1)) ? a : `${a.split(":")[0]}:${ZKAS_RPC_PORT}`;
  return `${a}:${ZKAS_RPC_PORT}`;
}

/** The public ZKas nodes the on-device engine can sync from, unless the user picks
 * their own. gRPC host:port.
 *
 * There is more than one for two reasons, and the smaller one is load. Sync is
 * overwhelmingly fetch-bound — measured at 94-99% of sync time, seconds per page — and
 * a single hardcoded address meant every sovereign wallet in the world queued on one
 * box that also runs the pool, the explorer and a wallet daemon.
 *
 * The larger reason is that this is the option people choose so that no server holds
 * their keys. Pointing all of them at one node we operate hands that node every such
 * user's IP and sync pattern — the record the chain exists to prevent. Spreading the
 * default across nodes does not fix that, but concentrating it makes it worse. */
export const PUBLIC_EMBEDDED_NODES = ["seed.zkas.info:16110", "160.187.211.153:16110"] as const;

/** The hardcoded addresses earlier builds shipped as defaults.
 *
 * Recognised so the migration below can replace one, and ONLY one of these — a
 * node somebody typed themselves is theirs and is never touched. */
const LEGACY_DEFAULT_NODES = ["185.147.157.125:16110", "160.187.211.153:16110"];

/** Kept as the named default for display and for anything that wants one address. */
export const DEFAULT_EMBEDDED_NODE = PUBLIC_EMBEDDED_NODES[0];

const BACKUP_KEY = "wallet_embedded_node_backup";
const ACTIVE_BACKUP_KEY = "wallet_embedded_node_using_backup";
// v3: the primary moved from a hardcoded IP to seed.zkas.info. The seed runs
// ONCE per install and an existing install keeps whatever it has, so without a
// new key every wallet already out there would stay pinned to the old address
// for ever — and the whole point of a DNS name is that an address can change
// without an app release.
const SEEDED_KEY = "wallet_embedded_nodes_seeded_v3";

/** Give this install a primary and a backup, once.
 *
 * Which node is primary is randomised per install. Sync is fetch-bound and every
 * sovereign wallet used to queue on one box; more importantly this is the option people
 * choose so that no server holds their keys, and pointing all of them at one node we
 * operate hands it every such user's IP and sync pattern. Spreading the default does not
 * fix that, but concentrating it makes it worse.
 *
 * An install that already has a node keeps it as its primary — including one that
 * earlier builds pinned without anyone choosing it, since `ensureEmbedded` used to
 * persist on every start. It only gains a backup it did not have.
 */
function seedNodes(): void {
  try {
    if (localStorage.getItem(SEEDED_KEY)) return;
    localStorage.setItem(SEEDED_KEY, "1");
    const existing = (localStorage.getItem(NODE_KEY) || "").trim();
    // An address the user chose is theirs and survives. One of our own old
    // hardcoded defaults is not a choice — it is what an earlier build happened
    // to pin — so it gives way to the DNS name, which is the one that can be
    // repointed without shipping a release.
    const keep = existing && !LEGACY_DEFAULT_NODES.includes(existing) ? existing : "";
    // No shuffle any more: seed.zkas.info already answers with either node, so
    // the spread that the shuffle existed to create now happens in DNS, and
    // every install can start from the name rather than an address.
    const primary = keep || PUBLIC_EMBEDDED_NODES[0];
    const backup = PUBLIC_EMBEDDED_NODES.find((n) => n !== primary) ?? "";
    localStorage.setItem(NODE_KEY, primary);
    if (backup && !localStorage.getItem(BACKUP_KEY)) localStorage.setItem(BACKUP_KEY, backup);
  } catch {
    /* storage is a convenience here, never a requirement */
  }
}

/** Rewrite stored node addresses that lack a port, once. Returns true when it changed
 * one: an engine already running was started with the broken address (it dials port 80)
 * and keeps running across app restarts, so the caller must restart it — comparing the
 * repaired address with itself would otherwise report "nothing changed". */
export function repairStoredNodeAddrs(): boolean {
  let changed = false;
  try {
    for (const key of [NODE_KEY, BACKUP_KEY]) {
      const raw = localStorage.getItem(key);
      if (raw == null) continue;
      const fixed = normalizeNodeAddr(raw);
      if (fixed && fixed !== raw) {
        localStorage.setItem(key, fixed);
        changed = true;
      }
    }
  } catch {
    /* storage is a convenience here, never a requirement */
  }
  return changed;
}

/** The node to sync from: the primary, or the backup while failover has switched to it. */
export function embeddedNode(): string {
  try {
    seedNodes();
    const backup = (localStorage.getItem(BACKUP_KEY) || "").trim();
    if (localStorage.getItem(ACTIVE_BACKUP_KEY) === "1" && backup) return normalizeNodeAddr(backup);
    return normalizeNodeAddr(localStorage.getItem(NODE_KEY) || "") || DEFAULT_EMBEDDED_NODE;
  } catch {
    return DEFAULT_EMBEDDED_NODE;
  }
}

/** The primary, as configured — not necessarily the one in use right now. */
export function embeddedPrimaryNode(): string {
  try {
    seedNodes();
    return normalizeNodeAddr(localStorage.getItem(NODE_KEY) || "") || DEFAULT_EMBEDDED_NODE;
  } catch {
    return DEFAULT_EMBEDDED_NODE;
  }
}

/** The backup, or "" when none is configured. Optional by design: one node is a valid
 * setup, it just cannot be failed away from. */
export function embeddedBackupNode(): string {
  try {
    seedNodes();
    return normalizeNodeAddr(localStorage.getItem(BACKUP_KEY) || "");
  } catch {
    return "";
  }
}

export function setEmbeddedNode(v: string): void {
  try {
    const a = normalizeNodeAddr(v);
    if (a) localStorage.setItem(NODE_KEY, a);
    else localStorage.removeItem(NODE_KEY);
    // Editing the primary means going back to it; otherwise a wallet left on the backup
    // would ignore the address the user just typed.
    localStorage.removeItem(ACTIVE_BACKUP_KEY);
  } catch {
    /* ignore */
  }
}

export function setEmbeddedBackupNode(v: string): void {
  try {
    const a = normalizeNodeAddr(v);
    if (a) localStorage.setItem(BACKUP_KEY, a);
    else {
      localStorage.removeItem(BACKUP_KEY);
      localStorage.removeItem(ACTIVE_BACKUP_KEY);
    }
  } catch {
    /* ignore */
  }
}

/** True while sync is running on the backup rather than the primary. */
export function embeddedUsingBackup(): boolean {
  try {
    return localStorage.getItem(ACTIVE_BACKUP_KEY) === "1" && !!embeddedBackupNode();
  } catch {
    return false;
  }
}

/** Switch between primary and backup after sustained failure, and report the new
 * address. Null when there is no backup to switch to — one node is a valid setup, it
 * just cannot be failed away from, and saying so beats pretending to retry. */
export function rotatePublicNode(): string | null {
  const backup = embeddedBackupNode();
  if (!backup) return null;
  try {
    const onBackup = localStorage.getItem(ACTIVE_BACKUP_KEY) === "1";
    if (onBackup) localStorage.removeItem(ACTIVE_BACKUP_KEY);
    else localStorage.setItem(ACTIVE_BACKUP_KEY, "1");
    return embeddedNode();
  } catch {
    return null;
  }
}

/** Orbot's local SOCKS5 proxy — Tor on Android. */
export const ORBOT_SOCKS = "127.0.0.1:9050";
const TOR_KEY = "wallet_embedded_tor";

/** Should the on-device engine reach its node over Tor (Orbot)? */
export function embeddedTor(): boolean {
  try { return localStorage.getItem(TOR_KEY) === "1"; } catch { return false; }
}

export function setEmbeddedTor(on: boolean): void {
  try { if (on) localStorage.setItem(TOR_KEY, "1"); else localStorage.removeItem(TOR_KEY); } catch { /* ignore */ }
}

const FAST_KEY = "wallet_embedded_fast_sync";
/**
 * "Fast sync": the on-device engine reads catch-up from the chain files ZKas publishes
 * (zkas.info/shielded-chain) instead of asking the node for every block. On by default.
 *
 * What it reveals, so the setting can say it plainly: the files are the same for everyone,
 * so a download says nothing about which wallet is asking — only the device's IP address and
 * which 12-hour stretches of chain it fetched (roughly when the wallet was made or last
 * synced), to zkas.info. The engine only ever uses them against ZKas's own public nodes, whose
 * operator already sees that IP and the exact blocks requested, and never over Tor. Against
 * the user's own node the setting has no effect at all.
 */
export function embeddedFastSync(): boolean {
  try { return localStorage.getItem(FAST_KEY) !== "0"; } catch { return true; }
}

export function setEmbeddedFastSync(on: boolean): void {
  try { if (on) localStorage.removeItem(FAST_KEY); else localStorage.setItem(FAST_KEY, "0"); } catch { /* ignore */ }
}

/** Where fast sync downloads from by default (the engine's `PUBLIC_CHAIN_FILES`). */
export const DEFAULT_CHAIN_FILES_URL = "https://zkas.info/shielded-chain";
const FAST_URL_KEY = "wallet_embedded_chain_files_url";

/** The Fast sync address; "" means the default. A typed address is the user's choice and is
 * used with any node (the engine still requires ZKas's signature on what it serves). */
export function embeddedChainFilesUrl(): string {
  try { return localStorage.getItem(FAST_URL_KEY) ?? ""; } catch { return ""; }
}

export function setEmbeddedChainFilesUrl(url: string): void {
  const u = normalizeChainFilesUrl(url);
  try { if (u) localStorage.setItem(FAST_URL_KEY, u); else localStorage.removeItem(FAST_URL_KEY); } catch { /* ignore */ }
}

/** "" for the default (empty or the public address itself), else the trimmed URL. */
export function normalizeChainFilesUrl(url: string): string {
  const u = url.trim().replace(/\/+$/, "");
  return u === DEFAULT_CHAIN_FILES_URL ? "" : u;
}

/** Is this a usable Fast sync address ("" = default, or an https:// URL)? The field's message
 *  says https, so a new http:// address is refused (A2 defect 3). An http:// address already
 *  stored on this device (`kept`) keeps working: an update must not break a saved setting. */
export function validChainFilesUrl(url: string, kept: string = embeddedChainFilesUrl()): boolean {
  const u = normalizeChainFilesUrl(url);
  if (u === "") return true;
  if (/^https:\/\/[^\s/]+(\/\S*)?$/.test(u)) return true;
  return /^http:\/\/[^\s/]+(\/\S*)?$/.test(u) && u === normalizeChainFilesUrl(kept);
}

export interface FastSync {
  on: boolean;
  /** "" = the default address. */
  url: string;
}

/**
 * Is `addr` one of ZKas's public nodes — the only nodes the engine pairs with the published
 * chain files? Mirrors `chain_files::default_for_node` in zkas-walletd (display only: the
 * engine makes the real decision).
 */
export function isPublicZkasNode(addr: string): boolean {
  const a = addr.trim().toLowerCase();
  const host = a.startsWith("[") ? a.slice(1).split("]")[0] : a.includes(":") ? a.slice(0, a.lastIndexOf(":")) : a;
  return host === "zkas.info" || host.endsWith(".zkas.info") || host === "185.147.157.125" || host === "160.187.211.153";
}

const DEBUG_KEY = "wallet_embedded_debug";
/** Verbose engine logging chosen in Settings. */
export function embeddedDebugChosen(): boolean {
  try { return localStorage.getItem(DEBUG_KEY) === "1"; } catch { return false; }
}
export function setEmbeddedDebug(on: boolean): void {
  try { if (on) localStorage.setItem(DEBUG_KEY, "1"); else localStorage.removeItem(DEBUG_KEY); } catch { /* ignore */ }
}

/** Both native shells carry the engine now. `isPluginAvailable` returns FALSE for
 * plugins registered the way these are, so gate on the platform rather than on the
 * plugin — exactly as bgSyncAvailable does.
 *
 * iOS was excluded because only Android shipped the engine; it now builds as an
 * XCFramework with the same UniFFI surface, driven by EmbeddedEnginePlugin.swift. Note
 * what iOS cannot do: nothing keeps the process alive once the app leaves the
 * foreground, so a sync advances while the wallet is open and resumes from its
 * checkpoint afterwards. See `engineKeepAlive`. */
export function embeddedAvailable(): boolean {
  const cap = (globalThis as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  const platform = cap?.getPlatform?.();
  return isNative() && (platform === "android" || platform === "ios");
}

/** iOS routes Tor at the system level, so there is no SOCKS endpoint to point at. */
function isIosPlatform(): boolean {
  const cap = (globalThis as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  return cap?.getPlatform?.() === "ios";
}

/** Has the user chosen to run the wallet on this phone? */
export function embeddedChosen(): boolean {
  try {
    return embeddedAvailable() && localStorage.getItem(CHOICE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setEmbeddedChosen(on: boolean): void {
  try {
    if (on) localStorage.setItem(CHOICE_KEY, "1");
    else {
      localStorage.removeItem(CHOICE_KEY);
      // The native side starts the engine at process start with the last settings it was
      // started with; out of phone mode it must not, or the next launch dials the node anyway.
      if (embeddedAvailable()) void Native.forgetStart?.().catch(() => {});
      // Leaving phone mode also leaves Tor. The flag was written in exactly one
      // place — `ensureEmbedded` — and cleared in none, so every exit from phone
      // mode left it set. `privacyMode()` reads it, so the app then believed it
      // was in "tor-only" while `defaultBase()` had fallen back to the clearnet
      // hosted daemon: it disabled the explorer, the price and chat "because Tor
      // is on" and simultaneously POSTed the full viewing key over the clearnet
      // from the real IP. Clearing it here rather than at the five call sites so
      // that no future exit path can forget.
      localStorage.removeItem(TOR_KEY);
    }
  } catch {
    /* ignore */
  }
}

let startPromise: Promise<number> | null = null;
/// What the start in flight (`startPromise`) was asked to start with. A second call for other
/// settings must not adopt it: it would record its own node, Tor flag and fast-sync settings
/// while the engine dials the first call's node (two starts 5 s apart on two nodes, owner log
/// 7 Dec). It waits for that start and then restarts with its own.
let startingWith: { node: string; tor: boolean; fast: boolean; fastUrl: string } | null = null;

// True while a heavy on-device operation (proving/signing/broadcasting a send, or a
// consolidation) is running. The engine is single-process, so it cannot answer the
// 1-second status poll while it is busy — those poll timeouts are NOT evidence it is
// down, and must not flip the app to "can't reach the wallet service" mid-send, nor
// trigger a self-heal restart that would kill the very send in flight.
let busy = false;
export function engineBusy(): boolean {
  return busy;
}
export function setEngineBusy(v: boolean): void {
  busy = v;
}

/** Start the engine (idempotent) and return its loopback base URL, e.g.
 * http://127.0.0.1:54123. Throws if the engine cannot start. */
/// What the RUNNING engine was actually started with.
///
/// `changed` used to be computed against localStorage, which the caller had
/// already written — `rotatePublicNode()` flips the active-node flag and returns
/// the NEW address, so `node !== embeddedNode()` was comparing a value with
/// itself and was always false. Failover therefore early-returned the live port
/// every time and the engine never left the dead node, while the UI switched to
/// "on the backup now" and the offline card promised it would reconnect on its
/// own. Comparing against what we actually started is the only honest test.
let startedWith: { node: string; tor: boolean; fast: boolean; fastUrl: string } | null = null;

export async function ensureEmbedded(nodeAddr?: string, tor?: boolean, pin = true, fast?: FastSync): Promise<string> {
  if (!embeddedAvailable()) throw new Error(i18n.t("embedded.unavailable"));
  // An address passed here is a CHOICE and gets pinned; nothing passed means "whichever
  // public node you assign me", which stays automatic so failover can move it later.
  // Collapsing the two (persisting on every start) would pin the assignment the first
  // time the engine ran and quietly disable the thing that leaves a dead node behind.
  const explicit = !!(nodeAddr && nodeAddr.trim());
  const node = explicit ? normalizeNodeAddr(nodeAddr!) : embeddedNode();
  const useTor = tor ?? embeddedTor();
  // Read by the engine once, at start: a change has to restart it, like a node or Tor change.
  const useFast = fast?.on ?? embeddedFastSync();
  const useFastUrl = fast ? normalizeChainFilesUrl(fast.url) : embeddedChainFilesUrl();
  // Did the user change the node or the Tor toggle? start() is idempotent and would
  // otherwise keep the OLD transport, leaving e.g. a Tor-off switch stuck on a dead
  // SOCKS proxy (permanent "opening"). If so, stop the running engine and restart it.
  // Against the last SUCCESSFUL start — from memory when this page has started
  // the engine, otherwise from what was persisted then. `startedWith` is module
  // state, so it is null after every reload while the native engine keeps
  // running: treating that as "nothing changed" meant the function returned the
  // live port BEFORE persisting anything, so a node or Tor change made at any
  // point after the first reload was silently dropped — engine untouched,
  // caller told it succeeded, the row still showing the old address. The
  // persisted pair is the right baseline precisely because it is only written
  // once a start has actually bound a port.
  const want = { node, tor: useTor, fast: useFast, fastUrl: useFastUrl };
  const repaired = repairStoredNodeAddrs();
  const baseline = startedWith ?? { node: embeddedNode(), tor: embeddedTor(), fast: embeddedFastSync(), fastUrl: embeddedChainFilesUrl() };
  const changed =
    repaired || node !== baseline.node || useTor !== baseline.tor || useFast !== baseline.fast || useFastUrl !== baseline.fastUrl;
  const already = await Native.status().catch(() => ({ port: 0, running: false }));
  // Checked after the await above: another call may have begun its start meanwhile.
  const inflight = startPromise;
  if (inflight && startingWith && !sameStart(startingWith, want)) {
    await inflight.catch(() => 0);
    // That start has finished (or failed) and recorded what it started with; this call now
    // sees it as a change and restarts the engine with its own settings.
    return ensureEmbedded(nodeAddr, tor, pin, fast);
  }
  if (already.running && already.port > 0 && !changed) return `http://127.0.0.1:${already.port}`;
  if (already.running && changed) {
    await stopEmbedded().catch(() => {});
    startPromise = null;
  }
  // `pin: false` is failover asking for a different node for now. Pinning there
  // overwrote the PRIMARY with the backup and cleared the active-backup flag, so
  // both slots became the same address and failover was permanently dead with the
  // original primary forgotten.
  if (explicit && pin) setEmbeddedNode(node);
  // The Tor flag is persisted only once the engine is actually UP. Writing it
  // first bricked the wallet: if the start failed — Orbot not installed, which
  // is the common case for someone trying the option for the first time — the
  // flag survived while the app stayed on the clearnet hosted daemon. That is
  // privacyMode() === "tor-only" pointed at a clearnet base, so every wallet
  // call was refused, the price froze, chat reported blocked, and Explore said
  // "hidden on Tor". Nothing in Settings cleared it: the Public service row was
  // already the active choice, so tapping it did nothing, and only a SUCCESSFUL
  // phone-mode start or onion connect ever rewrote the flag. The wallet could
  // not be recovered from inside the app.
  if (!startPromise) {
    // Orbot on ANDROID exposes a SOCKS proxy the engine dials. Orbot on iOS is a system
    // VPN and nothing else — it has no SOCKS port, which the app's own Tor help screen
    // says. Handing the engine 127.0.0.1:9050 there would point it at a proxy that does
    // not exist and it would never reach a node; with the VPN up, plain connections are
    // already carried over Tor.
    const socks = useTor && !isIosPlatform() ? ORBOT_SOCKS : undefined;
    startPromise = Native.start({ nodeAddr: node, socks, fastSync: useFast, chainFilesUrl: useFastUrl }).then((r) => r.port);
    startingWith = want;
  }
  const mine = startPromise;
  try {
    const port = await mine;
    if (!port) throw new Error("engine returned no port");
    setEmbeddedTor(useTor);
    setEmbeddedFastSync(useFast);
    setEmbeddedChainFilesUrl(useFastUrl);
    startedWith = { node, tor: useTor, fast: useFast, fastUrl: useFastUrl };
    void setEngineDebugLogs(embeddedDebugChosen());
    return `http://127.0.0.1:${port}`;
  } finally {
    // Only this call's start: a later one may already have replaced it.
    if (startPromise === mine) {
      startPromise = null;
      startingWith = null;
    }
  }
}

function sameStart(a: { node: string; tor: boolean; fast: boolean; fastUrl: string }, b: { node: string; tor: boolean; fast: boolean; fastUrl: string }): boolean {
  return a.node === b.node && a.tor === b.tor && a.fast === b.fast && a.fastUrl === b.fastUrl;
}

export async function stopEmbedded(): Promise<void> {
  if (!embeddedAvailable()) return;
  await Native.stop().catch(() => {});
  // A start that is still in flight belongs to the engine we just stopped; leaving
  // it set let the next ensureEmbedded await a cancelled start and adopt a dead
  // port. The node-change path already did this; the public stop did not.
  startPromise = null;
  startingWith = null;
  startedWith = null;
}

/// "Erase this device": stop the phone engine and delete every wallet file it keeps (viewing
/// keys, scan checkpoints, history). A no-op where there is no phone engine.
export async function wipeEmbedded(): Promise<void> {
  if (!embeddedAvailable()) return;
  await Native.wipe();
  startPromise = null;
  startingWith = null;
  startedWith = null;
}

export async function embeddedBase(): Promise<string | null> {
  if (!embeddedChosen()) return null;
  const s = await Native.status().catch(() => ({ port: 0, running: false }));
  return s.running && s.port > 0 ? `http://127.0.0.1:${s.port}` : null;
}

/** Recent on-device engine log lines (for the debug view in Settings). */
/**
 * How this app's process ended the last few times, as Android recorded it.
 *
 * Prepended to the engine log the user sends, because "the app closes during the sync"
 * is the same sentence for a native abort, an out-of-memory kill and an ANR, and those
 * have nothing in common to fix. LOW_MEMORY with a large RSS says cap residency;
 * CRASH_NATIVE says a panic or abort in the engine; ANR says the main thread blocked;
 * USER_REQUESTED says the user swiped the app away and nothing is wrong.
 */
export async function engineExitHistory(): Promise<string> {
  if (!embeddedAvailable()) return "";
  const r = await Native.lastExit().catch(() => null);
  if (!r) return "";
  if (!r.available) return `last-exit history unavailable${r.error ? `: ${r.error}` : " (needs Android 11+)"}\n`;
  if (!r.exits?.length) return "last-exit history: none recorded\n";
  const rows = r.exits.map((e) => {
    const when = new Date(e.timestamp).toISOString().replace("T", " ").slice(0, 19);
    const mb = e.rssKb > 0 ? `${(e.rssKb / 1024).toFixed(0)}MB` : "?";
    const why = e.description ? ` — ${e.description}` : "";
    return `  ${when}  ${e.reasonName}  rss ${mb}  status ${e.status}${why}`;
  });
  return `how this app ended, most recent first:\n${rows.join("\n")}\n\n`;
}

/// Replace this device's wallet tokens with a correlatable stub.
///
/// Six characters still let two lines in a pasted log be matched to the same wallet, which is
/// what reading a log requires, while 24 bits authenticates nothing.
export function scrubWalletTokens(text: string, tokens: string[]): string {
  let out = text;
  for (const t of tokens) {
    if (t.length < 16) continue;
    out = out.split(t).join(`${t.slice(0, 6)}\u2026[redacted]`);
  }
  return out;
}

export async function engineLogs(): Promise<string> {
  // The desktop shell runs the SAME engine, in-process, and its lines are collected by the
  // Tauri log bridge instead of the Capacitor plugin. They are read HERE rather than in the
  // view so that both sources pass through the one scrubbing boundary below: walletd logs the
  // wallet token on many lines, that token is the credential for the FVK view of the wallet,
  // and this text exists to be pasted into a support channel. A second reader that skipped
  // the scrub would leak it — which is exactly what `log-token-redaction.test.ts` guards.
  if (!embeddedAvailable()) {
    if (!isDesktop()) return "";
    const rows = await desktopServices.logs("wallet-engine", 400).catch(() => []);
    const text = rows
      .map((row) => `${new Date(row.at_unix_ms).toISOString().slice(11, 19)} ${row.line}`)
      .join("\n");
    return scrubWalletTokens(filterEngineText(text), knownWalletTokens());
  }
  const r = await Native.logs().catch(() => ({ text: "" }));
  // The exit history leads, because it is the part that survives a crash: the ring
  // buffer below it only holds the run that is still going, so when the app died
  // mid-sync the log the user sends is from AFTER the event they are reporting.
  const history = await engineExitHistory();
  // Scrubbed HERE, at the one point both the on-screen view and the Copy button read from.
  // The engine is walletd, walletd logs the wallet token on many lines, and that token is the
  // credential for the FVK view of this wallet — balances, payments, memos. The button exists
  // so the text can be pasted into a support channel, which is the whole problem.
  return scrubWalletTokens(history + filterEngineText(r.text || ""), knownWalletTokens());
}

/// The on-device engine's raw log ring (Android), for the diagnostic log's poller. NOT for
/// display or copying: it is unscrubbed, and the poller passes every line through the
/// diagnostic redactor (src/diag/redact.ts) before anything keeps it. Views use
/// `engineLogs()`, which scrubs.
export async function rawEngineLogText(): Promise<string> {
  if (!embeddedAvailable() || !embeddedChosen()) return "";
  const r = await Native.logs().catch(() => ({ text: "" }));
  return r.text || "";
}

/** Turn engine debug-level logging on or off. */
export async function setEngineDebugLogs(on: boolean): Promise<void> {
  if (!embeddedAvailable()) return;
  await Native.setDebugLogs({ on }).catch(() => {});
}

let keptAlive: boolean | null = null;
let keptAliveAt = 0;
/** How often to re-assert "still syncing" even when nothing has changed. */
const KEEPALIVE_REASSERT_MS = 60_000;
/**
 * Hold the engine's foreground service while a sync is in progress, release it once
 * synced.
 *
 * Re-asserted on a timer rather than latched. The service is declared
 * START_NOT_STICKY on the promise that "the app re-arms this on its next status
 * poll" — but latching on the last value sent meant that never happened: the state
 * only changes when `synced` flips, so after Android killed the service (its own
 * decision, or the dataSync budget running out) the app went on believing the
 * process was protected. The engine was then frozen on the next background, losing
 * everything since the last periodic checkpoint, which is what "the sync starts
 * again from the beginning when I switch apps" looks like from outside.
 *
 * Re-asserting is cheap: the native side no-ops when the service is already armed,
 * so this costs one bridge call a minute during a sync and nothing at all once
 * synced.
 */
export async function engineKeepAlive(on: boolean): Promise<void> {
  if (!embeddedAvailable() || !embeddedChosen()) return;
  // elapsedSince: a backward step makes this negative, never >= the interval, so the
  // foreground service would never be re-asserted and could lapse mid-sync.
  const stale = elapsedSince(keptAliveAt) >= KEEPALIVE_REASSERT_MS;
  // Releasing is a one-shot: there is nothing to keep re-asserting once synced.
  if (keptAlive === on && (!on || !stale)) return;
  keptAlive = on;
  keptAliveAt = Date.now();
  await Native.keepAlive({ on }).catch(() => { keptAlive = null; keptAliveAt = 0; });
}
