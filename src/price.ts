// Live ZKAS price, for showing holdings value in fiat the way Kaspium does.
// Pulled from the OTC desk (CORS-enabled). Cached in localStorage, refreshed on
// mount and every 60s, and degrades silently to the last cache (or nothing) when
// unreachable — a price is a nicety, never a blocker.
//
// ONE poller, however many consumers. The balance card, History, the detail sheet
// and Send all call useZkasPrice(); when each mount ran its own fetch + 60 s
// interval, an idle wallet polled two to four times a minute and History — which
// remounts on every tab switch — fetched again on every visit. Now the first
// subscriber starts the interval, the last one stops it, a figure younger than
// FRESH_MS is reused instead of refetched, nothing is fetched while the tab is
// hidden, and listeners are only told about a price that actually changed.
import { useEffect, useState } from "react";
import { clearnetAllowed } from "./lib/privacy";
import { elapsedSince } from "./lib/elapsed";
import { currentLanguage } from "./i18n";

const PRICE_URL = "https://mining-pool.zkas.info/api/otc/price";
const CACHE_KEY = "zkas_price_v1";
const POLL_MS = 60_000;
/// A figure younger than this is served from memory: a consumer mounting right
/// after another one (or a tab coming back after a few seconds) does not refetch.
const FRESH_MS = 30_000;
/// Older than this, the figure is not shown at all. The feed's own `asOf` (when the market data
/// was taken), not when this device fetched it: a desk serving a frozen quote kept being
/// re-stamped "now" on every poll, and the cache had no age limit, so a weeks-old rate could sit
/// beside the balance as if it were current.
export const PRICE_MAX_AGE_MS = 3_600_000;

/// `asOf`: when the feed says the figure was taken (ms). `fetchedAt`: when this device last got
/// it, which only decides whether to ask again.
export type ZkasPrice = { usdPerZkas: number; kasPerZkas: number; asOf: number; fetchedAt?: number };

let mem: ZkasPrice | null = null;
const listeners = new Set<() => void>();
/// The fetch currently on the wire, so concurrent callers share one request.
let inflight: Promise<ZkasPrice | null> | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

/// "$0.00215" | "0.00215" -> 0.00215 ; NaN if not a number.
///
/// The character class keeps a LEADING MINUS. Stripping every non-digit turned "-62.5" into
/// 62.5, which meant the `usd <= 0` guard in fetchPrice — and sanePrice's identical one — could
/// never see a negative figure at all: the sign was gone before they ran, so a feed reporting
/// -62.50 put "$62.50" on screen beside the balance. The comment on sanePrice claims this path
/// "already refuses a rate that is not finite or not positive", and that was only true of the
/// cache, which is JSON and keeps its sign.
export function parseFigure(s: unknown): number {
  if (s == null) return NaN;
  // A JSON number arrives here AS a number, and the strip below is for strings. `String()` of
  // a small number is exponent notation — `String(1e-7)` is "1e-7" — and stripping everything
  // but digits and dots turns that into "17". So a tiny figure came back as seventeen, which
  // the `usd > 0` guard cannot catch because it is positive and finite. Take a number as it is.
  if (typeof s === "number") return s;
  const raw = String(s).trim();
  const negative = raw.startsWith("-");
  const magnitude = Number(raw.replace(/[^0-9.]/g, ""));
  return negative ? -magnitude : magnitude;
}

/**
 * A price we are willing to multiply a balance by.
 *
 * The live fetch below already refuses a rate that is not finite or not positive. The
 * CACHE did not: it was JSON.parse'd straight from localStorage and cast, so a corrupt or
 * hand-edited entry became the rate and went to the screen beside the user's balance —
 * "$NaN" for a non-numeric one, "$-62.500" for a negative. One rule, both paths.
 *
 * Rejected whole rather than patched: a price object that cannot be trusted for its rate
 * cannot be trusted for its timestamp either, and the caller already handles "no price" by
 * printing nothing.
 */
export function sanePrice(p: unknown): ZkasPrice | null {
  if (!p || typeof p !== "object") return null;
  const q = p as Partial<ZkasPrice>;
  if (typeof q.usdPerZkas !== "number" || !Number.isFinite(q.usdPerZkas) || q.usdPerZkas <= 0) return null;
  const kas = typeof q.kasPerZkas === "number" && Number.isFinite(q.kasPerZkas) && q.kasPerZkas >= 0 ? q.kasPerZkas : 0;
  // A broken asOf would make `Date.now() - asOf` NaN, and `NaN < FRESH_MS` is false, so
  // the figure would be treated as stale on every tick and refetched every time.
  const asOf = typeof q.asOf === "number" && Number.isFinite(q.asOf) ? q.asOf : 0;
  const fetchedAt = typeof q.fetchedAt === "number" && Number.isFinite(q.fetchedAt) ? q.fetchedAt : asOf;
  return { usdPerZkas: q.usdPerZkas, kasPerZkas: kas, asOf, fetchedAt };
}

export function cachedPrice(): ZkasPrice | null {
  if (mem) return mem;
  try {
    const r = localStorage.getItem(CACHE_KEY);
    if (r) mem = sanePrice(JSON.parse(r));
  } catch {
    /* private mode / disabled storage — fall through to a live fetch */
  }
  return mem;
}

export function refreshPrice(): Promise<ZkasPrice | null> {
  if (!inflight) inflight = fetchPrice().finally(() => { inflight = null; });
  return inflight;
}

/// The feed. `zkasUsd`/`kasUsd` are the exact figures; `mid.usd` is a display string rounded
/// to a few significant digits ("$0.00203" for 0.0020329), kept only as a fallback for an older
/// feed. `stale`: the feed itself says its sources stopped updating. Further fields (a coming
/// `fx` table for display currencies) are ignored here and pass through untouched.
type PriceJson = {
  asOf?: string | number;
  stale?: boolean;
  zkasUsd?: number;
  kasUsd?: number;
  mid?: { usd?: string; kas?: string };
  last?: { usd?: string; kas?: string };
  [extra: string]: unknown;
};

/// The feed's `asOf` in ms, never in the future; undefined when absent or unreadable.
export function feedAsOf(v: unknown, now = Date.now()): number | undefined {
  const ms = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return Math.min(ms, now);
}

/// Read one feed answer into a price, or null when it must not be shown (stale, no usable rate).
export function priceFromFeed(j: PriceJson | null | undefined, now = Date.now()): ZkasPrice | null {
  if (!j || j.stale === true) return null;
  const exact = typeof j.zkasUsd === "number" && Number.isFinite(j.zkasUsd) && j.zkasUsd > 0 ? j.zkasUsd : NaN;
  const usd = Number.isFinite(exact) ? exact : parseFigure(j?.mid?.usd) || parseFigure(j?.last?.usd);
  if (!Number.isFinite(usd) || usd <= 0) return null;
  const kasExact = typeof j.kasUsd === "number" && Number.isFinite(j.kasUsd) && j.kasUsd > 0 && Number.isFinite(exact) ? exact / j.kasUsd : NaN;
  const kas = Number.isFinite(kasExact) ? kasExact : parseFigure(j?.mid?.kas) || parseFigure(j?.last?.kas);
  // A feed without `asOf` (an older desk) is taken as current: the fetch just happened.
  const asOf = feedAsOf(j.asOf, now) ?? now;
  return sanePrice({ usdPerZkas: usd, kasPerZkas: Number.isFinite(kas) ? kas : 0, asOf, fetchedAt: now });
}

/// Whether a figure is recent enough to show.
export function priceUsable(p: ZkasPrice | null, now = Date.now()): p is ZkasPrice {
  if (!p) return false;
  const age = now - p.asOf;
  return age >= -60_000 && age <= PRICE_MAX_AGE_MS;
}

/// The OTC price feed's JSON. The desktop app asks its Rust side (`public_price_get`): the Linux
/// AppImage's WebView verifies HTTPS with a bundled GnuTLS whose CA file path is Debian's
/// (/etc/ssl/certs/ca-certificates.crt), which RHEL, Rocky and Alma do not have, so there the
/// WebView's own fetch failed every time and the wallet showed no dollar value. The Rust client
/// carries its own root certificates and works on every distribution.
async function priceJson(): Promise<PriceJson | null> {
  if ("__TAURI_INTERNALS__" in globalThis) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<PriceJson>("public_price_get");
    } catch {
      // An older desktop shell without the command: the WebView's fetch, as before.
    }
  }
  const r = await fetch(PRICE_URL, { cache: "no-store" });
  return r.ok ? ((await r.json()) as PriceJson) : null;
}

async function fetchPrice(): Promise<ZkasPrice | null> {
  // The OTC desk is a clearnet host with no onion, and a fiat figure is the
  // definition of a nicety. With Tor on, serve the last cached price (or none)
  // rather than tell mining-pool.zkas.info the user's real IP every 60 seconds —
  // which, polled on a timer, also leaks exactly when the wallet is open.
  if (!clearnetAllowed()) return mem;
  try {
    const j = await priceJson();
    if (!j) return mem;
    if (j.stale === true) {
      // The feed says its figure is out of date: show none rather than a wrong one.
      const had = !!mem;
      mem = null;
      try {
        localStorage.removeItem(CACHE_KEY);
      } catch {
        /* best-effort */
      }
      if (had) listeners.forEach((l) => l());
      return null;
    }
    const next = priceFromFeed(j);
    if (!next) return mem;
    // A moved `asOf` is news too, not only a moved rate: whether the figure may be shown at
    // all depends on it.
    const changed = !mem || mem.usdPerZkas !== next.usdPerZkas || mem.kasPerZkas !== next.kasPerZkas || mem.asOf !== next.asOf;
    mem = next;
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(mem));
    } catch {
      /* best-effort cache */
    }
    // An unchanged figure is not news: every consumer would re-render for nothing.
    if (changed) listeners.forEach((l) => l());
    return mem;
  } catch {
    return mem;
  }
}

/// Fetch only when the cached figure is stale (or absent).
function refreshIfStale(): void {
  const cur = cachedPrice();
  if (cur && elapsedSince(cur.fetchedAt ?? cur.asOf) < FRESH_MS) return;
  void refreshPrice();
}

/// The interval tick. A hidden tab fetches nothing; the visibilitychange hook
/// below catches it up the moment it is shown again.
function tick(): void {
  if (document.hidden) return;
  refreshIfStale();
}

function onVisible(): void {
  if (!document.hidden && listeners.size > 0) refreshIfStale();
}

function subscribe(l: () => void): void {
  listeners.add(l);
  if (listeners.size === 1) {
    timer = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
  }
  // Cheap when a fresh figure is already in memory — the common case for a
  // consumer that mounts while another is up.
  if (!document.hidden) refreshIfStale();
}

function unsubscribe(l: () => void): void {
  listeners.delete(l);
  if (listeners.size === 0 && timer !== null) {
    clearInterval(timer);
    timer = null;
    document.removeEventListener("visibilitychange", onVisible);
  }
}

/// The price, refreshed on mount and every 60s. Shared across all mounts so the
/// balance, history rows and detail sheet all read the same figure.
export function useZkasPrice(): ZkasPrice | null {
  const [p, setP] = useState<ZkasPrice | null>(() => cachedPrice());
  useEffect(() => {
    let live = true;
    const on = () => { if (live) setP(cachedPrice()); };
    subscribe(on);
    // A fetch may have landed between the initial state and this subscription.
    on();
    return () => {
      live = false;
      unsubscribe(on);
    };
  }, []);
  return p;
}

/// Fiat string for a ZKAS amount, or null when there's no price yet. Adaptive
/// precision so a sub-cent holding still reads as a real number, not "$0.00".
///
/// Nothing, too, for a figure older than PRICE_MAX_AGE_MS by the feed's own clock.
export function fmtFiat(zkas: number, price: ZkasPrice | null, now = Date.now()): string | null {
  if (!priceUsable(price, now) || !Number.isFinite(zkas)) return null;
  const v = zkas * price.usdPerZkas;
  if (v === 0) return "$0.00";
  if (v > 0 && v < 0.01) return "<$0.01";
  if (v < 1) return "$" + v.toFixed(3);
  // Western digits in every language, like the ZKAS amount it sits beside.
  return "$" + v.toLocaleString(currentLanguage(), { minimumFractionDigits: 2, maximumFractionDigits: 2, numberingSystem: "latn" } as Intl.NumberFormatOptions);
}
