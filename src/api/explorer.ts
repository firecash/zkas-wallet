// Public ZKas explorer client.
//
// Browser/mobile builds call the public HTTPS API. Tauri's CSP deliberately does
// not allow arbitrary internet hosts, so desktop sends the same allow-listed path
// through a tiny native relay. Keeping the contract here (instead of copying the
// explorer website's React Query internals) gives every platform identical data.

import { clearnetAllowed, onionBase } from "../lib/privacy";
import { isOnionHost } from "../lib/privacy";
import i18n from "../i18n";
import { readLocal, removeLocal, writeLocal } from "../lib/safestore";

const DEFAULT_EXPLORER_BASE = "https://wallet.zkas.info/chain";

/// The public explorer, or `null` when this device must not reach clearnet.
///
/// Tor on with no onion serving /chain means a WebView fetch has no private
/// route to the public API, so the explorer goes without data rather than
/// announcing the user's real IP to it.
function publicExplorer(): string | null {
  return clearnetAllowed() ? DEFAULT_EXPLORER_BASE : null;
}

class ExplorerUnavailable extends Error {
  constructor() {
    super("explorer-unavailable-on-tor");
  }
}

function isDesktop(): boolean {
  return "__TAURI_INTERNALS__" in globalThis;
}

function getExplorerBase(): string | null {
  // On Tor, the chain API is served on the same onion at /chain — keep the in-app
  // explorer inside Tor rather than reaching out to clearnet wallet.zkas.info.
  const onion = onionBase();
  if (onion) return onion + "/chain";
  // A base the user configured themselves is theirs: a local explorer is on this
  // machine and an onion is already private, so neither is gated. Anything else
  // they typed is a public host and goes through the same gate as the default.
  // readLocal: a bare accessor here threw on a storage-blocked browser and took the
  // explorer views with it, over a setting almost nobody sets.
  const configured = readLocal("explorer_base");
  if (configured) return isLocalBase(configured) || isOnionUrl(configured) ? configured : publicExplorerOr(configured);
  // The hosted web wallet already exposes the explorer through /chain. Using
  // that same-origin route keeps the strict wallet CSP intact and avoids a
  // second CORS/network dependency. Native mobile has no web origin proxy and
  // Tauri has its allow-listed Rust relay, so both retain the public API URL.
  if (!isDesktop() && typeof window !== "undefined" && window.location.hostname === "wallet.zkas.info") {
    return clearnetAllowed() ? `${window.location.origin}/chain` : null;
  }
  return publicExplorer();
}

/// A clearnet URL, gated: the URL itself when clearnet is allowed, else `null`.
function publicExplorerOr(url: string): string | null {
  return clearnetAllowed() ? url : null;
}

/// The shared helper — same question, one answer. This file's own version was already
/// correct (it parsed with `new URL`), which is how the broken third copy in api.ts came to
/// light: two files in the same tree disagreed about what an onion is.
const isOnionUrl = isOnionHost;

export function setExplorerBase(url: string): void {
  const normalized = url.trim().replace(/\/+$/, "");
  if (normalized) writeLocal("explorer_base", normalized);
  else removeLocal("explorer_base");
}

export function explorerBase(): string {
  // Callers display this; "" reads as "nowhere", which is the truth under Tor.
  return getExplorerBase() ?? "";
}

/**
 * Is this base a locally-run explorer — something that only exists while the user's own
 * machine is serving it?
 *
 * Such a base is allowed to disappear, and when it does the wallet must go back to the
 * public API on its own. A remote base the user typed deliberately is NOT second-guessed.
 */
function isLocalBase(base: string): boolean {
  try {
    const host = new URL(base).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return host === "localhost" || host === "::1" || /^127\./.test(host);
  } catch {
    return false;
  }
}

/// Consecutive failures of a locally-configured explorer, reset by any success.
let localMisses = 0;
/// The dashboard fires eight requests per refresh, so this is well under one refresh —
/// deliberately: a base that cannot answer a single panel is not serving the wallet.
const LOCAL_MISSES_BEFORE_GIVING_UP = 12;

async function explorerGet<T>(path: string, timeoutMs = 10_000): Promise<T> {
  const configured = getExplorerBase();
  // Nothing to reach privately: fail loudly rather than fall through to a
  // clearnet default further down.
  if (configured === null) throw new ExplorerUnavailable();
  if (isDesktop() && configured === DEFAULT_EXPLORER_BASE) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<T>("public_explorer_get", { path });
  }
  // A locally-served explorer that has stopped answering must not strand the app on it.
  //
  // Running a node in the desktop app points `explorer_base` at that local explorer, and
  // the only code that cleared it ran AFTER `stopExplorer()` returned — so quitting the
  // app, stopping the node any other way, or an error inside that call left the override
  // in localStorage permanently. Every panel then failed against a dead port and the
  // dashboard fell back to its cached snapshot: blocks 40 HOURS old, on a wallet whose
  // phone showed the same screen up to date, because the phone never had a local node.
  //
  // Correctness cannot depend on one toggle's happy path completing. If the local base is
  // unreachable and the public API answers, the override is stale by demonstration —
  // drop it and carry on there.
  if (isLocalBase(configured)) {
    try {
      const live = await explorerFetch<T>(configured, path, timeoutMs);
      localMisses = 0;
      return live;
    } catch {
      // Serve from the public API immediately, but do NOT discard the user's setting on
      // one failure: a local explorer restarting, or briefly busy, is not a local
      // explorer that is gone, and silently un-configuring it would be its own bug.
      // Only a base that keeps failing has demonstrated it is stale.
      // The fallback is a clearnet host, so it is gated too. Without this, one
      // hiccup from a local explorer reached out to wallet.zkas.info from the
      // user's real IP — the local base made the leak intermittent, not absent.
      const viaPublicBase = publicExplorer();
      if (!viaPublicBase) throw new ExplorerUnavailable();
      const viaPublic = await explorerFetch<T>(viaPublicBase, path, timeoutMs);
      if (++localMisses >= LOCAL_MISSES_BEFORE_GIVING_UP) {
        setExplorerBase("");
        localMisses = 0;
      }
      return viaPublic;
    }
  }
  return explorerFetch<T>(configured, path, timeoutMs);
}

/** The explorer answered, but not with what was asked for. `status` is its HTTP status (404: no
 *  such block or transaction). The message is for code and logs; screens say it in the person's
 *  language (pages/Explorer.tsx). */
export class ExplorerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function explorerFetch<T>(base: string, path: string, timeoutMs: number): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const response = await fetch(`${base}${path}`, {
      signal: ctrl.signal,
      headers: { Accept: "application/json" },
    });
    const text = await response.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        throw new ExplorerError(`Explorer returned an invalid response (${response.status}).`, response.ok ? 502 : response.status);
      }
    }
    if (!response.ok) {
      const message = body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : response.statusText;
      throw new ExplorerError(message || `Explorer request failed (${response.status}).`, response.status);
    }
    return body as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface BlockdagInfo {
  networkName: string;
  blockCount: string;
  headerCount: string;
  tipHashes: string[];
  difficulty: number;
  pastMedianTime: string;
  virtualParentHashes: string[];
  pruningPointHash: string[];
  virtualDaaScore: string;
  sink: string;
}

export interface NetworkInfo {
  nodes: number;
  connectedPeers: number;
  peerNets: string[];
  userAgents: string[];
}

export interface MapNode {
  id: string;
  country: string | null;
  countryName: string | null;
  lat: number | null;
  lon: number | null;
  self: boolean;
}

export interface NodesInfo {
  updatedAt: number;
  totals: { nodes: number; peers: number; countries: number; located: number; inbound: number; outbound: number };
  nodes: MapNode[];
  countries: { code: string; name: string; count: number; share: number; lat: number; lon: number }[];
}

export interface RelayInfo {
  mempoolSize: number | null;
  activePeers: number | null;
  blocksIngested: number | null;
  transactionsProcessed: number | null;
}

export interface BlockSummary {
  block_hash: string;
  difficulty: number;
  daaScore: string;
  blueScore: string;
  timestamp: string;
  txCount: number;
  txs: { txId: string; outputs: [string, string][] }[];
}

export interface BlockDetail {
  block_hash: string;
  header: {
    hash: string;
    version: number;
    timestamp: number;
    daaScore: string;
    blueScore: string;
    blueWork: string;
    bits: number;
    nonce: string;
    pruningPoint: string;
    hashMerkleRoot: string;
    acceptedIdMerkleRoot: string;
    utxoCommitment: string;
    parents: { parentHashes: string[] }[];
  };
  verboseData: {
    difficulty: number;
    selectedParentHash: string;
    transactionIds: string[];
    isChainBlock: boolean;
    childrenHashes: string[];
    mergeSetBluesHashes: string[];
    mergeSetRedsHashes: string[];
  };
  transactions: {
    shielded?: boolean;
    verboseData?: { transactionId?: string; hash?: string; mass?: number };
  }[];
}

export interface TransactionDetail {
  transaction_id: string;
  hash: string;
  mass: string;
  block_hash: string[];
  block_time: number;
  is_accepted: boolean;
  confirmations: number;
  accepting_block_hash?: string;
  accepting_block_blue_score: number;
  outputs: null | {
    index: number;
    amount: number;
    script_public_key_address: string;
    script_public_key_type: string;
  }[];
}

export interface ShieldedPoolInfo {
  anchor: string | null;
  nullifierCount: number;
  noteCount: number;
  /** Exact sompi, not ZKAS. */
  turnstileIn: string;
  turnstileOut: string;
  emissionPerBlock: number;
  blueScore: string;
}

/// What one block pays right now, in ZKAS (the reward steps down every ~7.6 days).
export interface BlockRewardInfo {
  blockreward: number;
}

export interface HalvingInfo {
  nextHalvingTimestamp: number;
  nextHalvingDate: string;
  nextHalvingAmount: number;
}

export interface CoinSupplyInfo {
  /** Exact sompi. */
  circulatingSupply: string;
  maxSupply: null;
  emissionModel: "perpetual-tail";
}

export interface PulseInfo {
  blocks15m: number;
  bps15m: number;
  averageBlockTime15m: number;
  transactions15m: number;
  transactions1h: number;
  workWindowSeconds: number;
  workBinSeconds: number;
  workDifficultyBins: number[];
  workHashrateBins: number[];
  timestamp: number;
}

/// A list endpoint that answered with something that is not a list.
///
/// `settled()` turns a REJECTION into null, and `keep()` then falls back to the previous or
/// cached value — the designed behaviour for "this endpoint did not answer usefully". Neither
/// notices a 200 whose body is the wrong SHAPE, so a response like `{"error": …}` reached the
/// view as `data.blocks`, survived `?? []` because it is truthy, and threw on `.slice` — the
/// Explore page went blank.
///
/// This API has produced exactly that kind of answer in production: a boot race once had it
/// serving "0.00s block time / 0 shielded notes / empty" while it was still starting. And the
/// asymmetry was backwards — `cachedDashboard()` already validates with `Array.isArray` before
/// trusting the LOCAL cache, while the remote response was cast and believed.
///
/// Throwing is deliberate: it routes a malformed answer into the machinery that already
/// exists for an absent one, rather than substituting an empty list that would read on screen
/// as "the chain has no recent blocks".
/// A `/info/nodes` answer whose list fields are not lists.
///
/// The map view reads `data?.nodes?.nodes.map(...)` and `data?.nodes?.countries.map(...)`: the
/// OUTER access is optional-chained, the inner `.map` is not. So a 200 whose `nodes` or
/// `countries` field is missing, null, or any non-array throws `.map is not a function` and
/// the Explore page goes blank — the same failure as /blocks/recent (fixed above), on the
/// endpoint next to it. `settled()` and `keep()` still only notice a REJECTION, not a
/// wrong-shaped success.
///
/// Throws for the same reason `asList` does: it routes a malformed answer into the machinery
/// that already handles an absent one, rather than substituting empty lists that would render
/// as "the network has no nodes".
/// A `/blocks/:id` answer whose transaction list is not a list.
///
/// The block view reads `block.verboseData.transactionIds.map(...)` — three unguarded
/// accesses in a row. A 200 missing `verboseData`, or carrying a non-array `transactionIds`,
/// throws there and the detail page goes blank. Same class as /blocks/recent and /info/nodes:
/// `settled()` and `keep()` only notice a rejection, never a wrong-shaped success.
function asBlockDetail(value: unknown): BlockDetail {
  const v = value as Partial<BlockDetail> | null;
  if (!v || typeof v !== "object" || !Array.isArray((v.verboseData as { transactionIds?: unknown } | undefined)?.transactionIds)) {
    throw new Error(i18n.t("api.invalidResponse", { status: "/blocks/:id" }));
  }
  return v as BlockDetail;
}

function asNodesInfo(value: unknown): NodesInfo {
  const v = value as Partial<NodesInfo> | null;
  if (!v || typeof v !== "object" || !Array.isArray(v.nodes) || !Array.isArray(v.countries)) {
    throw new Error(i18n.t("api.invalidResponse", { status: "/info/nodes" }));
  }
  return v as NodesInfo;
}

function asList<T>(what: string, value: unknown): T[] {
  if (!Array.isArray(value)) throw new Error(i18n.t("api.invalidResponse", { status: what }));
  return value as T[];
}

export const explorerApi = {
  blockdag: () => explorerGet<BlockdagInfo>("/info/blockdag"),
  network: () => explorerGet<NetworkInfo>("/info/network"),
  nodes: () => explorerGet<unknown>("/info/nodes").then(asNodesInfo),
  relay: () => explorerGet<RelayInfo>("/info/relay"),
  recentBlocks: () => explorerGet<unknown>("/blocks/recent").then((v) => asList<BlockSummary>("/blocks/recent", v)),
  block: (id: string) => explorerGet<unknown>(`/blocks/${encodeURIComponent(id)}`).then(asBlockDetail),
  transaction: (id: string) => explorerGet<TransactionDetail>(`/transactions/${encodeURIComponent(id)}`),
  shieldedPool: () => explorerGet<ShieldedPoolInfo>("/info/shielded"),
  halving: () => explorerGet<HalvingInfo>("/info/halving"),
  blockReward: () => explorerGet<BlockRewardInfo>("/info/blockreward"),
  coinSupply: () => explorerGet<CoinSupplyInfo>("/info/coinsupply"),
  pulse: (window = "15m") => explorerGet<PulseInfo>(`/info/pulse?window=${encodeURIComponent(window)}`),
};
