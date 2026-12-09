import { reservedPositions } from "./reserve";
import { readLocal, removeLocal, writeLocal } from "./lib/safestore";
import { elapsedSince } from "./lib/elapsed";
// Thin client for the zkas-walletd daemon.
//
// Default: the HOSTED daemon, reached same-origin at `<origin>/daemon` (nginx
// proxies it to 127.0.0.1:8501). This lets anyone use the wallet with just a
// browser — no node, no local install — connected to ZKas's public node.
// Each browser owns a random wallet token so wallets stay separate on the server.
//
// Self-hosted (fully non-custodial): override the daemon URL to your own local
// zkas-walletd (e.g. http://127.0.0.1:8501) — then the seed never leaves your
// machine.

import { WALLET_SERVICE_PORT } from "./ports";
// desktop.ts imports nothing from here, so this cannot cycle.
import { desktopRemoteBase } from "./desktop";
import i18n from "./i18n";
import { publicEndpoint, privacyMode, isOnionHost} from "./lib/privacy";
import { browserModeChosen, browserServiceStatus, browserHistory, browserRescan, browserScanReceipt, browserWatch, setBrowserPrivateSends, setBrowserModeChosen, stopBrowserEngine } from "./webengine";
import { clearTombstone } from "./wallets";
// The diagnostic log's network observer. net.ts imports nothing from the app, so no cycle.
import { claimSignal, recordRequest } from "./diag/net";
import { hostClass, type HostClass } from "./diag/redact";

function hostClassOf(base: string): HostClass {
  try {
    return hostClass(new URL(base).hostname);
  } catch {
    return "none";
  }
}

/// Refuse to talk to a wallet service that a privacy mode does not permit.
///
/// `req` and `probe` are the two call sites that carry the things worth
/// protecting — `fvk_hex` to /wallet/watch and /wallet/prepare, the balance, the
/// whole history — and they were the only egress paths in the app that never
/// consulted the gate. Everything else (the chain proxy, the price, the services
/// directory, the explorer, both chat sockets, the desktop update check) asks it.
///
/// That hole was reachable: leaving phone mode did not clear the Tor flag, so the
/// app reported `tor-only` while `defaultBase()` had fallen back to the hosted
/// clearnet daemon, and posted the viewing key in the clear from the real IP. The
/// flag is fixed too, but a privacy guarantee must not rest on one boolean being
/// tidied up — in a mode that promises Tor, a clearnet base is refused outright.
function assertBaseAllowed(url: string): void {
  if (privacyMode() === "open") return;
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return; // not absolute: same-origin, which is as private as the page itself
  }
  if (isOnionAddress(url) || isPrivateHost(host)) return;
  throw new Error(i18n.t("api.blockedByPrivacy", { host }));
}

function defaultBase(): string {
  // Native mobile (Capacitor) loads the bundle from the device, so there is no
  // same-origin server to proxy `/daemon` to — reach the hosted daemon directly.
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.()) return "https://wallet.zkas.info/daemon";
  // Tauri desktop: the embedded daemon's real port is installed into
  // walletd_base by initDesktop before the app mounts. If it is ever missing,
  // same-origin would pass the startsWith("http") test on Windows (the origin
  // there is http://tauri.localhost) and route wallet calls INTO the app
  // bundle. Loopback is the only honest fallback on desktop.
  if ("__TAURI_INTERNALS__" in globalThis) return "http://127.0.0.1:8501";
  // Same-origin hosted daemon in a normal web page; sensible fallback elsewhere.
  if (typeof window !== "undefined" && window.location?.origin?.startsWith("http")) {
    return window.location.origin + "/daemon";
  }
  return "http://127.0.0.1:8501";
}

export function getBase(): string {
  // Through safestore, like getToken below. This is read on EVERY request — and from
  // render paths via localEngine() — so the bare accessor throwing on a browser with site
  // data blocked left the wallet unable to issue a single call. Fixing getToken alone was
  // not enough: this one threw just as fatally, one line later.
  return readLocal("walletd_base") || defaultBase();
}
/** True when the wallet service is a single-wallet engine on THIS device — the
 * desktop's embedded daemon, the Android in-process engine, or a self-hosted walletd on
 * loopback — rather than the shared hosted service. The hosted service serves spend
 * witnesses from a daemon-wide shared tree, so asking it to pre-build a per-wallet spend
 * index would only burn its CPU; a local engine has no such tree and pays that build on
 * the first payment unless it is asked to do it beforehand. */
export function localEngine(): boolean {
  if ("__TAURI_INTERNALS__" in globalThis) return !desktopRemoteBase();
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(getBase());
}
/** True when running inside the native mobile (Capacitor) shell rather than a browser. */
export function isNative(): boolean {
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return !!cap?.isNativePlatform?.();
}
export function setBase(url: string) {
  // Choosing any wallet service leaves "Run in this browser". Only the Android engine's boot calls
  // this unprompted, and browser mode never exists there, so this is always the user's choice.
  if (browserModeChosen()) {
    setBrowserModeChosen(false);
    stopBrowserEngine();
  }
  // Paired with the safe read above: writeLocal holds the choice for the session when
  // storage refuses it, so a daemon the user picked still applies until they reload,
  // instead of every call snapping back to the default.
  if (!url.trim()) removeLocal("walletd_base");
  else writeLocal("walletd_base", url.replace(/\/$/, ""));
}

export function getWalletdBearer(): string {
  return readLocal("walletd_bearer") ?? "";
}

export function setWalletdBearer(token: string) {
  const clean = token.trim();
  if (clean) writeLocal("walletd_bearer", clean);
  else removeLocal("walletd_bearer");
}

/** The default port a self-hosted `zkas-walletd` listens on. */
export const DEFAULT_WALLETD_PORT = WALLET_SERVICE_PORT;

/** True for installed shells, where a user-selected HTTP walletd is not mixed
 * content from a remote web page and is useful for private LAN deployments. */
export function allowsInsecureWalletd(): boolean {
  return "__TAURI_INTERNALS__" in globalThis || isNative();
}

/** True when the address points at a Tor onion service. Onion connections are
 * end-to-end encrypted and self-authenticating by the address itself, so plain
 * `http://` to a `.onion` is safe (no TLS needed) — and, crucially, the service
 * never learns the client's IP. It only actually routes when the device has a
 * Tor transport (Orbot's VPN on Android, or a running Tor on desktop); we add no
 * Tor client of our own. Accepts a bare host, `host:port`, or a full URL. */
// Re-exported from lib/privacy, which owns the one correct implementation.
//
// This had its own copy, and it took the host to be everything before the first slash — so
// `#` and `?` were part of it:
//
//     isOnionAddress("evil.com#.onion")  -> true,  real host evil.com
//
// `normalizeDaemonInput` asks this question to choose a SCHEME, because plain http is right
// for a real onion (Tor encrypts the transport). So a crafted bare host answered "onion" and
// the wallet was pointed at http://evil.com — precisely the failure the comment in
// normalizeDaemonInput says was fixed: "typing a hostname pointed the wallet at plain HTTP
// across the internet, carrying the wallet token and the full viewing key in the clear".
//
// There were THREE implementations of this one question. api/explorer.ts and lib/privacy.ts
// both parse with `new URL().hostname`; this one did not. One home now.
export const isOnionAddress = isOnionHost;

/**
 * Turn whatever the user typed into their own node's box into a full wallet-service
 * URL. The point is that "just paste your node's IP" works — nobody should have to
 * remember a scheme or `:8501`. Installed apps use HTTP for LAN nodes; the web
 * wallet uses HTTPS because an HTTPS page cannot safely load a cleartext daemon:
 *   native: 185.147.157.125     → http://185.147.157.125:8501
 *   web:    wallet.example.com  → https://wallet.example.com (HTTPS/443 proxy)
 *   185.147.157.125:8501       → http://185.147.157.125:8501   (explicit port kept)
 *   mynode.example.com         → http://mynode.example.com:8501
 *   http(s)://…                → passed through (only trailing slash trimmed)
 * Returns "" for empty input (meaning: fall back to the hosted default).
 */
/** The host part of a bare `host`, `host:port` or `[v6]:port` input. */
function bareHost(s: string): string {
  const t = s.trim().toLowerCase();
  if (t.startsWith("[")) return t.slice(1, t.indexOf("]") === -1 ? undefined : t.indexOf("]"));
  // More than one colon and no brackets: a bare IPv6 literal, not host:port.
  if ((t.match(/:/g) || []).length > 1) return t;
  return t.split(":")[0];
}

/** Loopback, link-local or RFC1918 — somewhere plain HTTP cannot leave the
 *  user's own machine or network. */
export function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    h === "localhost" ||
    h === "::1" ||
    h === "0:0:0:0:0:0:0:1" ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^f[cd][0-9a-f]{2}:/.test(h) || // fc00::/7 unique-local
    /^fe80:/.test(h) ||
    (() => {
      const m = h.match(/^172\.(\d+)\./);
      return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31;
    })()
  );
}

export function normalizeDaemonInput(raw: string): string {
  let s = raw.trim().replace(/\/+$/, "");
  if (!s) return "";
  // Already a URL — respect the user's scheme/port exactly.
  if (/^https?:\/\//i.test(s)) return s;
  // Onion service: plain http is correct (Tor encrypts the transport). Keep an
  // explicit port; leave a missing one to the candidate list.
  if (isOnionAddress(s)) return `http://${s}`;
  // Cleartext is for a daemon that cannot be reached from outside the user's own
  // machine or LAN. An installed app used to default EVERY bare host to http,
  // public domains included — so typing a hostname pointed the wallet at plain
  // HTTP across the internet, carrying the wallet token and the full viewing key
  // in the clear. A public host now gets HTTPS, exactly as the browser build
  // does; a user who really runs a public daemon without TLS types the `http://`
  // themselves, which stays authoritative.
  const localApp = allowsInsecureWalletd() && isPrivateHost(bareHost(s));
  // Bare host or host:port. IPv6 must be bracketed in a URL. In particular,
  // `::1` is an ADDRESS, not the host `:` with port 1 — the old final-`:digits`
  // test produced the invalid URL `http://::1`. An explicit IPv6 port remains
  // unambiguous only in the normal `[2001:db8::1]:9000` form.
  if (s.startsWith("[")) {
    if (!/^\[[^\]]+\](?::\d+)?$/.test(s)) return "";
    if (localApp && !/:\d+$/.test(s)) s = `${s}:${DEFAULT_WALLETD_PORT}`;
  } else if ((s.match(/:/g) || []).length > 1) {
    s = `[${s}]${localApp ? `:${DEFAULT_WALLETD_PORT}` : ""}`;
  } else if (localApp && !/:\d+$/.test(s)) {
    s = `${s}:${DEFAULT_WALLETD_PORT}`;
  }
  return `${localApp ? "http" : "https"}://${s}`;
}

/** Candidate URLs for a user-entered wallet-service address. Installed apps
 * try both transports for a bare private/LAN host. Public hosts do not silently
 * downgrade from HTTPS; an explicit scheme stays authoritative. */
export function daemonEndpointCandidates(raw: string): string[] {
  const entered = raw.trim().replace(/\/+$/, "");
  if (!entered) return [];
  if (/^https?:\/\//i.test(entered)) return [normalizeDaemonInput(entered)].filter(Boolean);

  // Onion: http only (no TLS on a hidden service). Try the given port, else the
  // HS virtual port 80 and the walletd default.
  if (isOnionAddress(entered)) {
    if (/:\d+$/.test(entered)) return [`http://${entered}`];
    return [`http://${entered}`, `http://${entered}:${DEFAULT_WALLETD_PORT}`];
  }

  const primary = normalizeDaemonInput(entered);
  if (!primary || !allowsInsecureWalletd()) return primary ? [primary] : [];

  let host = "";
  try {
    host = new URL(primary).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return [];
  }
  const http = primary.replace(/^https:/i, "http:");
  const https = primary.replace(/^http:/i, "https:");
  // On a LAN or loopback, plain HTTP never leaves the user's own network, and a
  // self-hosted daemon there usually has no certificate. Try it first.
  if (isPrivateHost(host)) return [http, https];
  // A PUBLIC host gets HTTPS only. This used to probe plain HTTP as well — for a
  // bare IP it was even tried FIRST — on the reasoning that a raw self-hosted
  // walletd has no TLS. The cost of that convenience is the wallet token and the
  // full viewing key crossing the open internet in cleartext, readable and
  // modifiable by every hop, which no amount of "it usually works" pays for.
  // Running a public daemon without TLS is still possible: type `http://` and
  // the scheme is respected (handled above, before this point).
  //   - a bare DOMAIN is usually a reverse proxy on 443, so try bare HTTPS first,
  //     then the raw :8501 form;
  //   - an explicit port is authoritative: use exactly it.
  const gavePort = entered.startsWith("[") ? /\]:\d+$/.test(entered) : /:\d+$/.test(entered);
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
  if (gavePort || isIp) return [https];
  // Deduped: with no port filled in, the bare and explicit forms are the same
  // string, and returning it twice probes the same URL twice.
  return [...new Set([https.replace(/:\d+$/, ""), https])];
}

/** A wallet service that answered, but refused this caller's credentials. Kept
 * distinct from every other failure because the remedy is completely different:
 * the address, port and network are all correct and only the access token is
 * wrong — advice about firewalls and IP addresses would send the user hunting
 * for a problem that does not exist. */
export class WalletdUnauthorizedError extends Error {
  /**
   * `detail` keeps the daemon's OWN words ("missing or invalid bearer token"). The
   * message shown to the user is localized and actionable; the daemon's string is jargon
   * and is kept beside it rather than instead of it, because it is the only thing that
   * distinguishes a rotated token from a proxy refusing the header, and discarding it
   * leaves nothing to diagnose from.
   *
   * `text` overrides the user-facing message. The default advice — copy the token from
   * the Host screen — is right for someone typing in a self-hosted address and wrong on
   * the status poll, where there is no Host screen and nothing for them to copy.
   */
  constructor(
    public url: string,
    public detail?: string,
    text?: string,
  ) {
    super(text ?? i18n.t("api.unauthorized"));
    this.name = "WalletdUnauthorizedError";
  }
}

async function probe(url: string, path: string, headers: Record<string, string>, timeoutMs: number): Promise<Response> {
  // On desktop this has to travel the same road as the real calls. Probing with
  // fetch reported the public service as unreachable ("Load failed") purely
  // because the WebView origin is not in its CORS allowlist, even though every
  // wallet call to it goes through Rust and works.
  if ("__TAURI_INTERNALS__" in globalThis) {
    const { invoke } = await import("@tauri-apps/api/core");
    const response = await invoke<{ status: number; body: string }>("wallet_api_request", {
      method: "GET",
      path,
      body: null,
      walletToken: headers["X-Wallet-Token"] || getToken(),
      timeoutMs,
      base: url,
    });
    return new Response(response.body, {
      status: response.status,
      headers: { "content-type": "application/json" },
    });
  }
  const ctl = new AbortController();
  const timer = globalThis.setTimeout(() => ctl.abort(), timeoutMs);
  try {
    assertBaseAllowed(url);
    return await fetch(`${url}${path}`, { signal: ctl.signal, headers });
  } finally {
    clearTimeout(timer);
  }
}

/** Probe every sensible transport and return the URL whose authenticated status
 * endpoint actually answers. Callers persist only this successful URL.
 *
 * `/health` is probed first because it is the one endpoint no bearer gate covers.
 * Reaching it proves the address, port, network route and CORS configuration are
 * all sound, which narrows a subsequent 401 to exactly one cause — the token —
 * instead of leaving the user with a bare "failed to fetch" that is equally
 * consistent with a typo, a firewall, a sleeping machine and a wrong port. */
export async function findReachableDaemon(raw: string, accessToken = "", timeoutMs = 5_000): Promise<string> {
  const candidates = daemonEndpointCandidates(raw);
  if (!candidates.length) throw new Error(i18n.t("api.enterValidAddress"));
  const failures: string[] = [];
  const describe = (error: unknown) =>
    (error as Error).name === "AbortError" ? i18n.t("api.timedOutAfter", { secs: Math.round(timeoutMs / 1000) }) : (error as Error).message;

  for (const url of candidates) {
    const transportError = walletdTransportError(url);
    if (transportError) {
      failures.push(i18n.t("api.triedFailure", { url, reason: transportError }));
      continue;
    }
    try {
      const health = await probe(url, "/health", {}, timeoutMs);
      if (!health.ok) throw new Error(i18n.t("api.answeredOnHealth", { status: health.status }));
    } catch (error) {
      failures.push(i18n.t("api.triedFailure", { url, reason: describe(error) }));
      continue;
    }
    // The service is definitely there. From here a failure is about THIS caller,
    // so report it rather than silently trying the next transport and blaming the
    // last one's error message.
    const headers: Record<string, string> = { "X-Wallet-Token": getToken() };
    if (accessToken.trim()) headers.Authorization = `Bearer ${accessToken.trim()}`;
    const response = await probe(url, "/api/status", headers, timeoutMs).catch((error: unknown) => {
      throw new Error(i18n.t("api.refusedApiRequest", { url, reason: describe(error) }));
    });
    if (response.status === 401 || response.status === 403) throw new WalletdUnauthorizedError(url);
    if (!response.ok) throw new Error(i18n.t("api.serviceAnswered", { url, status: response.status }));
    return url;
  }
  throw new Error(i18n.t("api.couldNotReach", { failures: failures.join("; ") }));
}

/** Explain a transport choice before fetch turns it into an opaque mixed-content
 * failure. Native shells permit HTTP; a browser connection must use HTTPS. */
export function walletdTransportError(url: string): string | null {
  if (!url || allowsInsecureWalletd()) return null;
  try {
    // Onion is encrypted by Tor and self-authenticating, so http to a .onion is
    // legitimate even from the web wallet. (A hosted HTTPS page may still be
    // mixed-content-blocked by the browser; that is the browser's call, and Tor
    // Browser / the installed app do not impose it.)
    if (isOnionAddress(url)) return null;
    if (new URL(url).protocol !== "https:") {
      return i18n.t("api.httpsOnly");
    }
  } catch {
    return i18n.t("api.enterValidHttpsUrl");
  }
  return null;
}

/** Point this device at a specific wallet on the daemon.
 *
 * Only pairing uses this. The wallet token SELECTS a wallet — the daemon keeps one
 * wallet file per token — so a device connecting to someone else's wallet service
 * with its own token reaches a real, authenticated, empty wallet. Adopting the
 * paired token is what makes the phone show the SAME wallet as the computer serving
 * it, rather than a blank one that reads as lost funds. */
export function setToken(token: string) {
  // Accept what `parsePairingUri` accepts, and DO NOT lowercase a token that is not hex.
  //
  // This used to be `trim().toLowerCase()` gated on `/^[0-9a-f]{16,128}$/`, i.e. hex only.
  // The desktop shell mints a 32-character ASCII ALPHANUMERIC token
  // (`valid_wallet_token`, src-tauri/src/lib.rs), and `pairing.ts` accepts exactly that
  // (`TOKEN_RE = /^[0-9a-z]{16,128}$/i`). So a desktop pairing code parsed fine and was then
  // silently dropped here — `return` with no error — and the phone kept its own token. Per
  // the note above that is not a blank screen: it opens a real, authenticated, EMPTY wallet,
  // which reads as lost funds. It is the precise failure pairing exists to prevent.
  //
  // Hex is still lowercased, because that is the form already written to storage and the
  // daemon treats hex case-insensitively. Anything else is kept byte-for-byte: a
  // mixed-case token IS case-sensitive, and lowercasing it selects a different wallet.
  const trimmed = token.trim();
  const clean = /^[0-9a-f]{16,128}$/i.test(trimmed) ? trimmed.toLowerCase() : trimmed;
  if (!/^[0-9a-z]{16,128}$/i.test(clean)) return;
  writeLocal("wallet_token", clean);
  // Adopting a token DELIBERATELY — pairing, or a desktop shell handing one back — is the
  // one case where a previously removed wallet legitimately returns, so its removal
  // tombstone goes. Without this the row would be filtered out of the switcher forever and
  // the paired wallet would be invisible. Deliberately NOT done from the status poll's
  // ensureRegistered, which would clear the tombstone it exists to honour.
  clearTombstone(clean);
}

// A random per-browser wallet token. On the hosted daemon this selects THIS
// browser's wallet; losing it (clearing storage) means restoring from seed.
export function getToken(): string {
  let t = readLocal("wallet_token");
  if (!t) {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    t = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    // writeLocal, which holds the value for this session when storage refuses it. A raw
    // setItem THREW here, and this runs on every request — so with site storage blocked
    // the wallet could not issue a single call. Writing without remembering would have
    // been worse than the throw: each request would mint a fresh token and the daemon
    // would answer every one with a different empty wallet.
    writeLocal("wallet_token", t);
  }
  return t;
}

export interface Status {
  /// This wallet builds unrecoverable sends (Settings → Security → Private sends).
  private_sends?: boolean;
  has_wallet: boolean;
  address: string | null;
  // Blocks between the wallet's view and the chain tip. Non-zero is normal: a wallet
  // never ingests the newest blocks. Older daemons omit it.
  blocks_behind?: number;
  network: string;
  /// The daemon's own RPC link to a node. Optional in fact as well as in type: daemons
  /// that predate the field omit it, and the app deliberately reports it as absent while
  /// a brief disconnect is still unconfirmed (see the hold where status is merged) —
  /// because `walletStatus` turns an explicit false into a whole "Can't reach the
  /// network" screen, and a blip is not that.
  node_connected?: boolean;
  daa_score: number;
  synced: boolean;
  // Synced, but still doing the one-time witness warm-up that makes sends fast.
  // Sends work during this (just slower). Older daemons omit it.
  warming?: boolean;
  // While the daemon is building this wallet's spend index (the one-time O(chain)
  // fold a first payment otherwise waits on): leaves folded so far, leaves in total,
  // percent, and seconds remaining at the observed rate. Present ONLY while a build
  // is actually running, so `warming_pct !== undefined` is "a build is in flight" —
  // the signal the send flow waits on instead of failing at its transport ceiling.
  // Older daemons omit all four.
  warming_done_leaves?: number;
  warming_total_leaves?: number;
  warming_pct?: number;
  warming_eta_secs?: number;
  // Whether the daemon would ACCEPT a spend right now — the same condition `/prepare`
  // enforces, which `synced` alone does not capture: a wallet borrowing the shared
  // chain tree is scanned up to the tip yet still has no valid mirror tree, and
  // `/prepare` answers "wallet is still catching up with the shared chain state".
  // Reading `synced` for this is what let the balance card say "Ready · 1.27 ZKAS"
  // while Send refused seconds later. Older daemons omit it; absent means "trust
  // `synced`", which is the old behaviour and no worse than it was.
  spend_ready?: boolean;
  // The daemon has this wallet but has not opened it yet: balance and scan progress are
  // unknown rather than zero, and `address` may be absent for the same reason. Never a
  // sign the wallet was forgotten. Older daemons omit it.
  loading?: boolean;
  /// While `loading`: why the last open attempt did not complete (walletd reason code).
  loading_reason?: string;
  /// Browser mode: seconds until the oldest maturing coin is spendable (estimate).
  maturing_eta_secs?: number | null;
  /// Browser mode: a chain file is downloading, this far (0-99); nothing is scanned until it is whole.
  download_pct?: number | null;
  // The wallet's view was rebuilt through a node that has PRUNED part of its
  // history: notes older than the node's pruning point exist on-chain but cannot
  // be seen here, so the balance is a lower bound. The UI must say so — silence
  // here is how "my coins vanished" happens. Older daemons omit it.
  missing_history?: boolean;
  // With `missing_history`: the DAA score this wallet's view starts at, so the
  // banner can name the floor. Older daemons (and a restarted one) omit it.
  history_from_daa?: number;
  /// Published chain files the engine reads catch-up from (absent: node only, or older engine).
  chain_files?: { source: string; disabled: boolean; pages_served: number; segments_loaded: number; downloaded_mb: number; refetched_segments: number };
  /// Some wallet in this on-device engine is still catching up (not necessarily this one).
  /// Absent from hosted daemons and older engines.
  engine_syncing?: boolean;
  // Watch-only wallet: the daemon holds the viewing key only. Surfaced as a badge
  // so a restored/read-only wallet never looks like it can spend. Older daemons omit it.
  watch_only?: boolean;
  // The scan birthday (DAA height) the daemon keeps in this wallet's file. Kept in
  // the status cache so that a device which lost its own copy can still re-register
  // the wallet elsewhere from its real birthday instead of 0 — see `knownBirthday`
  // in lib/deviceseed. Daemons that do not report it omit it.
  birthday?: number;
  scanned_blocks: number;
  chain_len: number;
  balance_sompi: string;
  balance_fc: string;
  // Spendable now (matured past the ~10-min anchor depth) vs still-maturing. Older
  // daemons omit these; treat a missing value as "all of balance is spendable".
  spendable_fc?: string;
  spendable_sompi?: string;
  maturing_fc?: string;
  maturing_sompi?: string;
  // 0-conf: value seen arriving/leaving in blocks too close to the tip for the wallet
  // to ingest safely. The chain has confirmed these; the wallet's own tree has not
  // caught up yet. Older daemons omit them — absent means "nothing pending".
  pending_in_fc?: string;
  pending_in_sompi?: string;
  pending_out_fc?: string;
  pending_out_sompi?: string;
  // Change coming back from this wallet's OWN in-flight send: the part of the parked
  // input note(s) that is neither the amount paid nor the fee. The daemon takes the
  // whole input note out of `balance_*` at submit, so without this the headline read
  // 0 for the 1-3 s until the change note was seen on-chain. Not spendable until the
  // send is mined and settles. Older daemons omit it — absent means "none".
  pending_change_fc?: string;
  pending_change_sompi?: string;
  /// Seconds until the next coin that is not spendable yet (change from a payment included)
  /// turns spendable: the engine's own figure. Absent from engines that predate it; the app
  /// then estimates from its newest send (sendstate.ts `settlingEtaSecs`).
  next_spendable_eta_secs?: number | null;
  note_count: number;
  updated_unix: number;
  error: string | null;
}

// Last good status, persisted so the app opens straight into the full wallet UI
// (balance, address, QR) instead of assembling it piece by piece as the first
// network round-trips land. The 1s poll corrects any staleness within a second.
// Keyed by wallet token so switching wallets never shows another wallet's data.
function statusCacheKey(token?: string): string {
  return `status_cache_${token ?? (readLocal("wallet_token") || "default")}`;
}

/** The network a wallet's last known status named ("mainnet" when none is cached). */
export function cachedNetworkOf(token?: string): string {
  try {
    const raw = localStorage.getItem(statusCacheKey(token));
    const n = raw ? (JSON.parse(raw) as { network?: unknown }).network : null;
    return typeof n === "string" && n ? n : "mainnet";
  } catch {
    return "mainnet";
  }
}
export function loadStatusCache(): Status | null {
  try {
    const raw = localStorage.getItem(statusCacheKey());
    if (!raw) return null;
    const s = JSON.parse(raw) as Status;
    // Volatile flags must not be revived stale: a cached "warming" would flash the
    // warm-up notice on every open, and a cached error is long resolved.
    s.warming = false;
    delete s.warming_done_leaves;
    delete s.warming_total_leaves;
    delete s.warming_pct;
    delete s.warming_eta_secs;
    s.error = null;
    return s.has_wallet && s.address ? s : null;
  } catch {
    return null;
  }
}
const statusCacheWrites = new Map<string, { meaningful: string; at: number }>();
export function saveStatusCache(s: Status) {
  // Only a status that shows a real wallet is worth reviving; caching a
  // transient "no wallet" answer would flash the onboarding screen at startup.
  if (!s.has_wallet || !s.address) return;
  try {
    const key = statusCacheKey();
    // `updated_unix` and scan counters move constantly. Writing their fresh JSON
    // synchronously every second wore localStorage (and blocked the UI thread) for
    // no visible benefit. Balance/state changes still persist immediately; pure
    // scan progress gets a five-second checkpoint.
    const meaningful = [
      s.address,
      s.synced,
      s.warming,
      s.node_connected,
      s.balance_sompi,
      s.spendable_sompi,
      s.maturing_sompi,
      s.pending_in_sompi,
      s.pending_out_sompi,
      s.pending_change_sompi,
      s.note_count,
      s.error,
      s.missing_history,
      s.watch_only,
    ].join("|");
    const now = Date.now();
    const previous = statusCacheWrites.get(key);
    // elapsedSince: a negative elapsed reads as "written moments ago", so the cache write
    // would be skipped every time and the cached status would stop advancing.
    // Up to date and unchanged, nothing a reopened wallet shows differs: once a minute then.
    // Scan progress keeps its five seconds.
    if (previous?.meaningful === meaningful && elapsedSince(previous.at, now) < (s.synced ? 60_000 : 5_000)) return;
    localStorage.setItem(key, JSON.stringify(s));
    statusCacheWrites.set(key, { meaningful, at: now });
  } catch {
    /* storage full/blocked — cache is best-effort */
  }
}

export interface Balance {
  balance_sompi: string;
  balance_fc: string;
  synced: boolean;
  scanned_blocks: number;
  chain_len: number;
  /// How many notes the wallet holds. Always present.
  note_count: number;
  /// The full per-note list — sent ONLY when the request asks for it (`?notes=1`).
  ///
  /// It used to come back on every poll: ~10.5 MB on a wallet with 273K notes, on
  /// the most frequently called endpoint in the app, serialised while the daemon
  /// held that wallet's lock. Nothing here ever read it — this interface declared
  /// it and no component touched it — so the daemon now omits it by default.
  /// Ask for it only if something genuinely needs per-note detail.
  notes?: { position: number; value: number }[];
  updated_unix: number;
  error: string | null;
}

export interface PrepareResp {
  session: string;
  sighash: string;
  value_balance: number;
  amount_sompi: number;
  fee_sompi: number;
  /// Sompi of the requested amount this transaction does NOT cover (0 when complete).
  /// Only ever non-zero when `allow_partial` was passed.
  remaining_sompi: number;
  // Exact decimal-string forms of the figures above, immune to JS float loss.
  // Newer daemons always send them; fall back to the numbers when absent.
  amount_sompi_exact?: string;
  fee_sompi_exact?: string;
  remaining_sompi_exact?: string;
  spend_auth: { index: number; alpha: string }[];
  // False when the daemon had to fall back to a watch-only chain replay for this
  // prepare (minutes on a long chain) instead of its live wallet view — usually a
  // token↔FVK mismatch. Older daemons omit it; treat absent as fast.
  fast_path?: boolean;
  bundle_hex: string;
  disclosure: {
    spend_value: number;
    out_value: number;
    out_recipient: string;
    out_rseed: string;
    rcv: string;
  }[];
}

export interface VoteWeightResp {
  poll_id: string;
  /// Value of every note the wallet still holds from the poll's snapshot.
  weight_sompi: string;
  notes: number;
  /// Ballots needed to vote with all of them (all but the excluded ones).
  ballots: number;
  /// The notes as ballots: groups of up to 4 tree positions, largest notes first (at most 256
  /// listed). One group is passed to `votePrepare` per ballot; positions never change, so
  /// ballots never share a note.
  groups: { positions: number[]; weight_sompi: string }[];
  /// The wallet has sent since the snapshot: notes spent after it still count in the poll
  /// but are not in `weight_sompi`.
  spent_since_snapshot: boolean;
  /// The tree the groups are taken at (the snapshot, or a later checkpoint).
  at_daa?: number;
  /// walletd vote-fix and later: settled coins that vote nothing here and can pay a vote
  /// transaction's fee; the smallest voting coin that covers that fee; the most that fee can be.
  payers?: { position: number; value_sompi: string }[];
  fee_coin?: { position: number; value_sompi: string } | null;
  carrier_fee_sompi?: string;
  /// Coins too new to vote here, and (polls that take later anchors) about when they can.
  later_sompi?: string;
  later_notes?: number;
  later_ready_secs?: number | null;
}

export interface VotePrepareResp {
  session: string;
  poll_id: string;
  choice: number;
  weight_sompi: string;
  notes: number;
  spent_since_snapshot: boolean;
  /// The unsigned ballot bundle; the device signs it with `signBallot`.
  bundle_hex: string;
  spend_auth: { index: number; alpha: string }[];
}

/** `/api/vote/carrier`: the payment that publishes a ballot-box message, for the device to check
 *  (a payment of 0 to `to`, bounded fee) and sign, then hand to `submit`. */
export interface VoteCarrierResp {
  session: string;
  bundle_hex: string;
  disclosure: unknown[];
  spend_auth: { index: number; alpha: string }[];
  fee_sompi_exact: string;
  to: string;
  /// The coin that pays the fee. (The transaction's id exists only once it is signed.)
  positions: number[];
}

export interface VoteFinishResp {
  poll_id: string;
  choice: number;
  weight_sompi: string;
  /// The finished ballot, to post to the ballot box.
  ballot_hex: string;
  /// Sealed polls: the ballot's reveal, to keep and publish after the close.
  reveal_hex?: string;
}

/// Every request currently in flight, so `abortInFlight` can cut them loose.
const inFlight = new Set<AbortController>();

/**
 * Abandon everything in flight.
 *
 * Called when the browser reports the network has come back: whatever was
 * outstanding was issued over a connection that no longer exists and will only
 * sit there until it times out, blocking the poll behind it.
 */
export function abortInFlight(): void {
  for (const c of inFlight) {
    try {
      c.abort();
    } catch {
      /* already settled */
    }
  }
  inFlight.clear();
}

/**
 * `asToken` addresses a request at a SPECIFIC wallet rather than the active one.
 *
 * Needed because registering a new wallet used to require making it active
 * first — every call reads `getToken()` — so for as long as registration took
 * (up to the 180s `watch` timeout) the app was pointed at a wallet the daemon
 * had never heard of. Naming the wallet explicitly lets it be created while the
 * user stays where they are.
 */
/// What one wallet-API call did, for the diagnostic log (never its body or its token).
interface ReqMeta {
  status?: number;
  bytes?: number;
  route?: string;
  host?: HostClass;
}

/// walletd's answer while it is still starting (503, Retry-After: 1): nothing was done, ask again.
/// Matched on walletd's own words, so no other 503 (a refusal that may have done something) is
/// ever repeated.
export function engineStarting(e: unknown): boolean {
  const m = e as { httpStatus?: number; walletdError?: boolean; message?: string } | null;
  return m?.httpStatus === 503 && m.walletdError === true && /engine is starting/i.test(m.message ?? "");
}

async function req<T>(method: string, path: string, body?: unknown, timeoutMs = 10_000, asToken?: string): Promise<T> {
  // A phone's engine answers before it has finished starting (it binds first so the app is not
  // left with a refused connection), and says "starting" until then: wait a second and ask again,
  // within this call's own time budget, instead of failing the call.
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await reqOnce<T>(method, path, body, Math.max(1_000, deadline - Date.now()), asToken);
    } catch (e) {
      if (!engineStarting(e) || Date.now() + 1_000 >= deadline) throw e;
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }
}

async function reqOnce<T>(method: string, path: string, body: unknown, timeoutMs: number, asToken?: string): Promise<T> {
  const t0 = performance.now();
  const meta: ReqMeta = {};
  try {
    const out = await reqInner<T>(method, path, body, timeoutMs, asToken, meta);
    recordRequest({ kind: "api", method, path, status: meta.status, bytes: meta.bytes, ms: performance.now() - t0, outcome: "ok", route: meta.route, host: meta.host, timeoutMs });
    return out;
  } catch (e) {
    const m = e as { timedOut?: boolean; unreachable?: boolean; httpStatus?: number };
    const outcome = m?.timedOut
      ? "timeout"
      : m?.unreachable || meta.status === undefined
        ? "unreachable"
        : meta.status >= 200 && meta.status < 300
          ? "bad-body"
          : "http";
    recordRequest({ kind: "api", method, path, status: meta.status, bytes: meta.bytes, ms: performance.now() - t0, outcome, route: meta.route, host: meta.host, timeoutMs, err: (e as Error)?.name });
    throw e;
  }
}

async function reqInner<T>(method: string, path: string, body: unknown, timeoutMs: number, asToken: string | undefined, meta: ReqMeta): Promise<T> {
  // "Run in this browser": no wallet service is contacted at all — not to register the wallet,
  // not to prepare a payment, not with the viewing key. Status and history are answered by the
  // in-page engine; everything else is refused here, in one place, so no screen can reach a
  // service by a route nobody checked.
  if (browserModeChosen() && /^\/api\//.test(path)) {
    // The per-browser token is minted by the first request — and no request leaves the page in
    // this mode, so without this the seed of a wallet created here was filed under "default",
    // then the first later caller of getToken() minted a token and the wallet vanished behind a
    // "this browser no longer holds the key" screen (found end-to-end, 1 Nov).
    if (!asToken) getToken();
    if (path === "/api/status") return (await browserServiceStatus()) as unknown as T;
    // Registering a wallet (create, import, restore, add account) stays on the page: the
    // address is derived here and the in-page engine picks the wallet up from its seed.
    if (path === "/api/wallet/watch" && method === "POST") {
      const b = (body ?? {}) as { fvk_hex?: string; birthday?: number };
      if (!b.fvk_hex) throw new Error("no viewing key");
      return (await browserWatch(b.fvk_hex, Number(b.birthday) || 0)) as unknown as T;
    }
    if (path === "/api/wallet/settings" && method === "POST") {
      return (await setBrowserPrivateSends(!!(body as { private_sends?: boolean } | null)?.private_sends)) as unknown as T;
    }
    if (path === "/api/wallet/rescan" && method === "POST") {
      return (await browserRescan(Number((body as { birthday?: number } | null)?.birthday) || undefined)) as unknown as T;
    }
    // The scan, for a wallet moving out of this browser (scanreceipt.ts `captureScanReceipt`):
    // answered by the engine here, so it never leaves the page except to the place it moves to.
    if (path === "/api/wallet/scan-receipt" && method === "GET") return (await browserScanReceipt()) as unknown as T;
    const h = /^\/api\/wallet\/history(?:\?(.*))?$/.exec(path);
    if (h) {
      const q = new URLSearchParams(h[1] ?? "");
      return JSON.parse(await browserHistory(Number(q.get("limit") ?? 500), Number(q.get("offset") ?? 0))) as T;
    }
    throw new Error(i18n.t("browserEngine.notInBrowser"));
  }
  let status: number;
  let statusText = "";
  let text: string;
  const headers: Record<string, string> = { "X-Wallet-Token": asToken || getToken() };
  const bearer = getWalletdBearer();
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (body) headers["Content-Type"] = "application/json";

  // Desktop embeds walletd in the Rust process. Route its calls through Tauri
  // instead of the WebView network stack: Host access can restart walletd on a
  // different port and add a bearer gate, and Rust is the single authoritative
  // owner of both values. This removes stale-port/CORS/auth races while keeping
  // the exact same HTTP API boundary. Web/mobile still talk to walletd directly.
  // ...for EVERY desktop call, with `base` saying where it should land: the
  // embedded engine when nothing else was chosen, otherwise the service the user
  // picked (Rust proxies .onion through Tor).
  //
  // Two separate failures came from not doing this. `wallet_api_request` used to
  // hardcode `http://127.0.0.1:{port}`, so a Tor choice was silently answered by
  // the LOCAL daemon while the UI showed Tor as connected. Sending remote calls
  // from the WebView instead failed differently: the desktop origin is
  // `tauri://localhost`, which the public service does not list in its CORS
  // allowlist, so the browser blocked the request before it left the machine —
  // "Load failed" — while the same call from Android (origin `https://localhost`,
  // which IS allowed) worked. Rust is not subject to CORS, so this removes the
  // whole class without touching the server.
  const desktopShell = "__TAURI_INTERNALS__" in globalThis;
  const remoteChoice = desktopShell ? desktopRemoteBase() : "";
  const viaTor = !!remoteChoice && isOnionAddress(remoteChoice);
  if (desktopShell) {
    meta.route = remoteChoice ? (viaTor ? "ipc-tor" : "ipc-direct") : "ipc-engine";
    meta.host = remoteChoice ? (viaTor ? "onion" : hostClassOf(remoteChoice)) : "loopback";
  } else {
    const base = getBase();
    meta.host = hostClassOf(base);
    meta.route = meta.host === "loopback" ? "engine" : meta.host === "onion" ? "tor" : "clearnet";
  }
  if (desktopShell) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const response = await invoke<{ status: number; body: string }>("wallet_api_request", {
        method,
        path,
        body: body ?? null,
        walletToken: getToken(),
        timeoutMs,
        // Empty means the embedded engine; anything else is the chosen service.
        base: remoteChoice || null,
      });
      status = response.status;
      text = response.body;
      meta.status = status;
      meta.bytes = text?.length;
    } catch (e) {
      const detail = typeof e === "string" ? e : (e as Error)?.message || String(e);
      throw new Error(viaTor ? i18n.t("api.cannotReachTor", { detail }) : i18n.t("api.cannotReachEmbedded", { detail }));
    }
  } else {
    let res: Response;
    // Hard ceiling on every daemon call: `status` runs inside the 1-second poll, and
    // one hung connection (mobile network, sleeping proxy) used to freeze the whole
    // poll — balance, sync, and sends all stuck behind it. Slow calls (proving,
    // cold wallet loads) pass a larger `timeoutMs`; chainTx has its own 4s bound.
    const ctl = new AbortController();
    // Registered so a network change can cut it loose. A socket that survives a
    // wifi-to-cellular switch is not refused, it HANGS — the request sits until
    // its own timeout, and because the status poll serialises on an in-flight
    // flag, nothing else runs meanwhile. Measured against a daemon that accepts
    // and never answers: 55 seconds before the wallet said anything was wrong,
    // and another 10 after the network came back, because the dead request
    // still held the lock.
    inFlight.add(ctl);
    // Reported by `req` itself, with the route; the generic fetch observer skips it.
    claimSignal(ctl.signal);
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      assertBaseAllowed(getBase());
      res = await fetch(getBase() + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: ctl.signal,
      });
    } catch (e) {
      if (ctl.signal.aborted) {
        // Mark it structurally. A timeout means something accepted the connection and is
        // still working — a busy daemon, not a missing one — and the caller needs to be
        // able to tell those apart without matching on a localised string.
        throw Object.assign(new Error(i18n.t("api.notResponding")), { timedOut: true });
      }
      throw Object.assign(new Error(i18n.t("api.cannotReachDaemon", { detail: (e as Error).message })), { unreachable: true });
    } finally {
      inFlight.delete(ctl);
      clearTimeout(timer);
    }
    status = res.status;
    statusText = res.statusText;
    meta.status = status;
    text = await res.text();
    meta.bytes = text.length;
  }
  // A proxy error page (nginx 502, captive portal) is HTML, not JSON — parsing it
  // raw threw `SyntaxError: Unexpected token '<'` straight at the user. Report the
  // HTTP status instead; only parse when there is a body to parse.
  let data: { error?: string } & Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      // `notWalletd`: walletd answers JSON, always — something between (a proxy) answered instead,
      // and for a broadcast that says nothing about whether walletd had already sent it.
      throw Object.assign(new Error(i18n.t("api.invalidResponse", { status })), { httpStatus: status, notWalletd: true });
    }
  } else if (status >= 200 && status < 300 && status !== 204) {
    // A 2xx with NO BODY is a broken response, not an empty object.
    //
    // This fell through and returned `{}`, which the caller casts to its expected type.
    // For /api/status that produced a Status with every field undefined, and the wallet
    // rendered it as a real answer: SHIELDED BALANCE 0 ZKAS, spendable 0, and the status
    // card reporting ready. A funded wallet telling its owner they have nothing is the
    // worst thing this app can say short of losing the coins, and the trigger is as
    // mundane as a proxy closing the connection after the headers.
    //
    // Reproduced against a daemon answering 200 with an empty body; every endpoint this
    // app calls returns JSON, so there is no legitimate empty 2xx. 204 is excluded
    // because that status means "no content" by definition.
    throw Object.assign(new Error(i18n.t("api.invalidResponse", { status })), { httpStatus: status, notWalletd: true });
  }
  // 401/403 is an AUTH failure, and the remedy has nothing to do with reachability.
  // WalletdUnauthorizedError already exists for exactly this, with a note that generic
  // connection advice "would send the user hunting for a problem that does not exist" —
  // but it was only ever thrown from `probe()`, the manual connect flow. On the normal
  // path a 401 became an ordinary error, counted as a failed poll like a dead socket, and
  // after five of them the wallet announced "Can't reach the wallet service" for a daemon
  // that was answering perfectly and only refusing the token. That is the hunt the class
  // was written to prevent.
  if (status === 401 || status === 403) {
    throw new WalletdUnauthorizedError(
      getBase(),
      typeof data.error === "string" ? data.error : `${status} ${statusText}`.trim(),
      i18n.t("api.tokenRejected"),
    );
  }
  // Everything else non-2xx: the daemon ANSWERED, so this is not unreachability either.
  // Marked so the caller can tell a bad reply from no reply — an nginx 502 while the
  // daemon restarts is a different fact from a refused connection.
  if (status < 200 || status >= 300) {
    throw Object.assign(new Error(typeof data.error === "string" ? data.error : `${status} ${statusText}`.trim()), {
      httpStatus: status,
      // walletd explained the refusal itself. A 404 WITHOUT this is a route the service does not
      // have (an older walletd), not a refusal by one that has it.
      walletdError: typeof data.error === "string",
      // walletd's answer to a retried payment it already broadcast (idempotent sends).
      alreadySent: data.already_sent,
      // The payment needs coins the wallet's votes depend on (`avoid_positions`); nothing was built.
      reserved: data.reserved === true,
      // walletd's own name for the refusal, where it gives one (vote transactions' fee coin).
      walletdCode: typeof data.code === "string" ? data.code : undefined,
      // walletd could not tell whether a broadcast went out (the node's connection failed while
      // receiving it). The caller must treat it as in flight, never as a failure.
      outcomeUnknown: data.outcome_unknown === true,
      // The transaction an unknown outcome is about, when walletd names it.
      txid: typeof data.txid === "string" ? data.txid : undefined,
    });
  }
  return data as T;
}

/**
 * Touch ONE wallet by token, without making it active.
 *
 * The daemon is multi-wallet, but the app only ever talked to the active token — so
 * every other wallet of yours was, from the daemon's point of view, nobody's. It stopped
 * being synced once `--active-sync-window` lapsed and was then evicted, and switching to
 * it paid a full cold restore: measured on the hosted daemon at a median of 8.8 s and a
 * p90 of 93.6 s, because these checkpoints reach 522 MB.
 *
 * A single `/api/status` fixes that, because of what it does on the far side: it loads
 * the wallet, refreshes its `last_touch` so the sync loop keeps advancing it, and marks
 * it warm. One cheap call per wallet is the difference between switching instantly and
 * watching "Opening wallet".
 *
 * Only the app can do this. The daemon has no idea which tokens belong to one person.
 */
export async function touchWallet(token: string, timeoutMs = 20_000): Promise<boolean> {
  const url = getBase();
  const headers: Record<string, string> = { "X-Wallet-Token": token };
  const bearer = getWalletdBearer();
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  try {
    const r = await probe(url, "/api/status", headers, timeoutMs);
    return r.ok;
  } catch {
    return false;
  }
}

/**
 * Make a history response safe to render.
 *
 * A row whose `amountZkas` was missing took down the WHOLE wallet — balance,
 * Send, Receive, everything — because `r.amountZkas.toFixed(8)` throws and the
 * nearest error boundary wraps the entire app, not the History tab. The same
 * response shape is handled defensively everywhere else in this file ("older
 * daemons omit X"), and a history row is exactly the kind of thing an older or
 * partially-upgraded daemon gets wrong.
 *
 * A row that cannot be understood is dropped rather than repaired: inventing an
 * amount would put a wrong number in a list of payments, which is worse than a
 * missing line. `rows` itself is coerced to an array because a 200 with an
 * empty body parses to `{}`, and `chain.rows.length` then threw.
 */
function saneHistory(h: ChainHistory | null | undefined): ChainHistory {
  const src = (h ?? {}) as Partial<ChainHistory>;
  const rows = Array.isArray(src.rows) ? src.rows : [];
  return {
    ...(src as ChainHistory),
    rows: rows.filter((r) => r && typeof r === "object" && Number.isFinite((r as { amountZkas?: unknown }).amountZkas)),
    pendingOutgoing: Array.isArray(src.pendingOutgoing) ? src.pendingOutgoing : [],
  };
}

/**
 * Refuse a structurally impossible status instead of rendering it.
 *
 * `saneHistory` exists for the same reason one row below, but nothing guarded STATUS —
 * and status is where the balance comes from. Driving the wallet against a daemon
 * answering `balance_fc: "-1"` produced "SHIELDED BALANCE 0 ZKAS ... Ready": a figure
 * that is not the wallet's, presented with confidence.
 *
 * Rejected rather than repaired, and rejected WHOLE. A negative balance is not a number
 * to clamp — it means this reply cannot be trusted, and clamping it to zero would tell
 * the owner of a funded wallet that they have nothing, which is the failure this is
 * guarding against. Throwing lets the poll hold the last good status, which is what the
 * UI already does for every other failed poll.
 */
function saneStatus(s: Status): Status {
  const money = [s.balance_fc, s.spendable_fc, s.maturing_fc, s.pending_in_fc, s.pending_out_fc, s.pending_change_fc];
  for (const v of money) {
    if (v == null) continue;
    const n = parseFloat(v);
    // NaN from a non-numeric string is as corrupt as a negative one.
    if (!Number.isFinite(n) || n < 0) throw new Error(i18n.t("api.invalidResponse", { status: 200 }));
  }
  for (const n of [s.note_count, s.scanned_blocks, s.chain_len, s.daa_score]) {
    if (n == null) continue;
    if (!Number.isFinite(n) || n < 0) throw new Error(i18n.t("api.invalidResponse", { status: 200 }));
  }
  return s;
}

/**
 * Ask the on-device engine to write its scan checkpoint NOW, from a page that is being
 * backgrounded.
 *
 * Split by shell because the two have opposite constraints.
 *
 * Web and mobile need `keepalive`: the page is going away and a normal fetch would be
 * cancelled with it. That is the whole point of the call on Android, where the process
 * can be frozen or killed moments later and a killed process never runs the graceful
 * flush — every block scanned since the last periodic checkpoint was rescanned on the
 * next open, which read as progress going back to zero.
 *
 * Desktop must NOT use fetch. Rust owns the embedded engine and its port, and Host access
 * can restart it on a different one, so the base in localStorage can be stale; the WebView
 * origin is `tauri://localhost`, which is also subject to CORS. Both failures are silent
 * behind the best-effort catch, so the one shell that looked covered was writing no
 * checkpoint at all. Rust is not subject to either, and `invoke` outlives the page hide.
 */
export async function checkpointNow(): Promise<void> {
  if ("__TAURI_INTERNALS__" in globalThis) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("wallet_api_request", {
      method: "POST",
      path: "/api/checkpoint",
      body: null,
      walletToken: getToken(),
      timeoutMs: 10_000,
      base: desktopRemoteBase() || null,
    });
    return;
  }
  const headers: Record<string, string> = { "X-Wallet-Token": getToken() };
  const bearer = getWalletdBearer();
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  await fetch(`${getBase()}/api/checkpoint`, { method: "POST", headers, keepalive: true });
}

/**
 * Refuse a prepare/submit answer the client cannot do arithmetic on.
 *
 * The send path turns the daemon's figures into bigints —
 * `BigInt(prep.amount_sompi_exact ?? Math.round(prep.amount_sompi))` and the same for the
 * fee, the remainder and the submit result. Nothing checked the fields were there, and
 * `Math.round(undefined)` is NaN, so a daemon that answered 200 with an incomplete body
 * put a raw JavaScript TypeError in front of the user mid-payment: "The number NaN cannot
 * be converted to a BigInt because it is not an integer". Measured by committing a send
 * against a daemon returning a plausible-looking but empty bundle.
 *
 * Checked once, here, rather than at the six BigInt call sites, so a new one cannot
 * reintroduce it. The figures are not repaired — a payment is not a place to guess a
 * number — and the message is the same one any other unusable reply gets.
 */
function saneMoneyFields(o: Record<string, unknown>, fields: [string, string | null][]): void {
  const bad = () => new Error(i18n.t("api.invalidResponse", { status: 200 }));
  for (const [num, exact] of fields) {
    const e = exact ? o[exact] : undefined;
    // An exact decimal string is the preferred form and is enough on its own.
    if (typeof e === "string" && /^\d+$/.test(e.trim())) continue;
    const v = o[num];
    // An absent remainder means nothing is left over, which the caller already defaults.
    if (v == null && num === "remaining_sompi" && e == null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw bad();
  }
}

function sanePrepare(p: PrepareResp): PrepareResp {
  const bad = () => new Error(i18n.t("api.invalidResponse", { status: 200 }));
  if (!p || typeof p !== "object") throw bad();
  if (typeof p.session !== "string" || !p.session) throw bad();
  if (typeof p.bundle_hex !== "string" || !p.bundle_hex) throw bad();
  if (!Array.isArray(p.spend_auth)) throw bad();
  saneMoneyFields(p as unknown as Record<string, unknown>, [
    ["amount_sompi", "amount_sompi_exact"],
    ["fee_sompi", "fee_sompi_exact"],
    ["remaining_sompi", "remaining_sompi_exact"],
  ]);
  return p;
}

function saneSubmit<T extends { txid: string; amount_sompi: number; fee_sompi: number }>(r: T): T {
  const bad = () => new Error(i18n.t("api.invalidResponse", { status: 200 }));
  if (!r || typeof r !== "object" || typeof r.txid !== "string" || !r.txid) throw bad();
  saneMoneyFields(r as unknown as Record<string, unknown>, [
    ["amount_sompi", null],
    ["fee_sompi", null],
  ]);
  return r;
}

/// How long a call that needs the WALLET may wait before the client gives up.
///
/// A request can land on a wallet the daemon has evicted, and it reads that wallet's
/// checkpoint before answering ("checkpoint on disk; it reloads on its next request").
/// Measured from the hosted daemon's own log, 40,380 checkpoint loads: p50 9.8s, p90 44.1s,
/// p99 167.8s. Over 10s: 49.3%. Over 15s: 36.9%. Over 30s: 17.9%. Over 180s: 0.9%.
///
/// A short bound on such a call turns a daemon doing exactly the right thing into an error
/// the user sees. 180s is what `watch` already used for the same cold-load work.
///
/// NOT for everything, and the exceptions are the point: a POLL keeps a short timeout
/// because it retries and a long one queues requests behind the per-page wallet lock
/// (`status`, the History poll); anything fire-and-forget keeps one too (`warm`, whose
/// failure is swallowed); and `/api/verify` needs no wallet at all — it is signature
/// arithmetic — so 15s there is correct, not an oversight.
const COLD_WALLET_MS = 180_000;

// ---- The chain tip as last read live ---------------------------------------------------------
let liveTip: { at: number; daa: number; base: string } | null = null;
function noteLiveStatus(s: Status): Status {
  if (typeof s.daa_score === "number" && s.daa_score > 0) liveTip = { at: Date.now(), daa: s.daa_score, base: getBase() };
  return s;
}
/** The chain tip a LIVE status answer (never the on-disk cache) reported within `maxAgeMs`, from
 *  the current service; null when there is none that fresh. A new wallet's birthday. */
export function recentDaaScore(maxAgeMs: number, now = Date.now()): number | null {
  const t = liveTip;
  if (!t || now < t.at || now - t.at > maxAgeMs || t.base !== getBase()) return null;
  return t.daa;
}

// ---- The first status, started at boot ------------------------------------------------------
//
// The wallet screen is a lazy chunk, and its first status poll used to start only once that chunk
// had downloaded, parsed and mounted: two round trips in series before the first screen with
// anything on it. main.tsx starts the first /status at boot instead, in parallel with the chunk,
// and the app's first poll adopts that answer when it is about the same wallet and service and
// still fresh. A stale, mismatched or failed prefetch is simply ignored: the poll asks again.
let bootStatus: { at: number; token: string; base: string; p: Promise<Status> } | null = null;
/** How long a status started at boot may be adopted by the app's first poll. */
export const BOOT_STATUS_FRESH_MS = 5_000;

export function prefetchStatus(): void {
  if (bootStatus) return;
  const token = getToken();
  const p = api.status();
  p.catch(() => undefined); // adopted or not, a failure here must not surface as unhandled
  bootStatus = { at: Date.now(), token, base: getBase(), p };
}

/** The boot-time status for the current wallet and service, once, while fresh; else null. */
export function takePrefetchedStatus(now = Date.now()): Promise<Status> | null {
  const b = bootStatus;
  bootStatus = null;
  if (!b) return null;
  if (now - b.at > BOOT_STATUS_FRESH_MS || now < b.at) return null;
  if (b.token !== readLocal("wallet_token") || b.base !== getBase()) return null;
  return b.p;
}

/** Test hook. */
export function _resetBootStatusForTests(): void {
  bootStatus = null;
}

export const api = {
  // The deadline depends on WHICH daemon is answering, because the two are not
  // comparable.
  //
  // A local engine holds its one wallet in memory and answers a status call immediately,
  // so 4s is generous and a longer wait only delays noticing a dead engine — that is why
  // the short bound was introduced, and for the desktop and on-phone cases it was right.
  //
  // The HOSTED daemon is a different machine entirely: thousands of wallets, only a few
  // resident, and it loads one from its checkpoint before it can answer. Measured on the
  // live daemon, the median load is ~11-13s, 78% exceed 4s and 52% exceed 10s. Five
  // consecutive failures raise the "can't reach the wallet service" screen, so applying
  // the local bound to it took the chance of that from roughly 7% to roughly 30% — a
  // working daemon called offline about four times as often. Reported as the newest build
  // showing offline where older builds worked.
  //
  // Recovery after a network change does not depend on this either way: what fixes that
  // is `abortInFlight()` on the `online` event, which cuts dead sockets loose instead of
  // waiting out their timeout.
  status: () => req<Status>("GET", "/api/status", undefined, localEngine() ? 4_000 : undefined).then(saneStatus).then(noteLiveStatus),
  // NO `balance:` wrapper here, deliberately.
  //
  // `/api/wallet/balance` lacks the `tip > 0` guard that `/api/status` has, so a wallet
  // mid-scan reports `synced: true` from it — a funded wallet telling its owner it is up to
  // date when it has seen a fraction of the chain. Every balance the UI shows comes from
  // `status()`, which is guarded and already carries the figure, so this wrapper had no
  // callers and existed only as a loaded gun: the next person needing a balance would reach
  // for the obviously-named method and get the unguarded answer.
  //
  // If it is ever needed, fix the daemon's guard first. The `Balance` shape stays below as
  // documentation of what that endpoint returns.
  // Ask the daemon to build this wallet's spend index NOW, in the background, rather
  // than at the end of a caught-up sync pass — or, worst, on the first payment. The
  // build's progress then shows in `status.warming_pct`. Idempotent and cheap: the
  // daemon applies its own gates (not already built, memory, nothing proving).
  warm: () => req<{ subtree_cache_ready: boolean; building: boolean; armed: boolean }>("POST", "/api/wallet/warm", {}, 15_000),
  // Wallet registration/load can take minutes on the hosted daemon (a cold wallet
  // loads its scan state from disk, then catches up to the tip) — hence 2-3 min
  // ceilings here vs the 10s default for lightweight calls.
  // Register a WATCH-ONLY wallet: the daemon gets the 96-byte viewing key only —
  // enough to sync the wallet and prove spends, powerless to authorize them. The
  // seed stays on this device. This is how the wallet is created/restored now;
  // `create`/`import` (which put the seed on the server) remain only for a
  // self-hosted daemon you run yourself. The daemon always records chain history
  // (own sends' recipient/amount/memo via the OVK) from the very first scan.
  // `asToken` registers the key against a wallet that is NOT the active one, so
  // a new account can be created without switching to it first. The timeout is
  // long because a watch on a busy daemon genuinely can take minutes; callers
  // that are blocking a button on it should pass something shorter.
  /// Delete a wallet and everything derived from it on the wallet service (hosted or an own
  /// server): the viewing key, scan checkpoint and history. The token plus the viewing key is the
  /// proof. 404 means the service holds nothing under this token, which is the same outcome.
  deleteWallet: async (fvk_hex: string, asToken?: string): Promise<void> => {
    try {
      await req<{ deleted: boolean }>("POST", "/api/wallet/delete", { fvk_hex }, 30_000, asToken);
    } catch (e) {
      if ((e as { httpStatus?: number })?.httpStatus === 404) return;
      throw e;
    }
  },
  watch: (fvk_hex: string, birthday?: number, asToken?: string, timeoutMs = 180_000) =>
    req<{ address: string }>("POST", "/api/wallet/watch", { fvk_hex, birthday: birthday ?? 0 }, timeoutMs, asToken),
  // `memo` rides inside the recipient's encrypted note — readable by them, and by
  // this wallet through its OVK-recovered history. The daemon has always accepted
  // it; the UI simply never offered it. Custodial send proves in-daemon — allow
  // the same 5-minute ceiling as prepare.
  send: (to: string, amount_fc: number, fee?: number, memo?: string) =>
    req<{ txid: string; amount_sompi: number; fee_sompi: number }>(
      "POST",
      "/api/wallet/send",
      {
        to,
        amount_fc,
        fee,
        memo: memo?.trim() ? memo.trim() : undefined,
      },
      300_000,
    ),
  // Efficient multi-recipient payout for a SELF-HOSTED custodial walletd. The
  // hosted/default wallet is watch-only and correctly refuses this endpoint;
  // non-custodial batch signing needs a prepare-many protocol and must never be
  // emulated by uploading the seed.
  sendMany: (payees: { to: string; amount_sompi: string; memo?: string }[], fee?: string) =>
    req<{ txids: string[]; tx_count: number; payees: number; paid_sompi: number; fee_sompi: number }>(
      "POST",
      "/api/wallet/send_many",
      { payees, fee },
      900_000,
    ),
  // One server-side note merge. As above, this exists only when walletd owns a
  // local seed. The normal app never sends its device seed to unlock this.
  consolidate: (fee?: number) =>
    req<{ txid: string; consolidated: number; value_sompi: number; notes_remaining: number }>(
      "POST",
      "/api/wallet/consolidate",
      { fee },
      600_000,
    ),
  // Non-custodial payment (mobile / hardened): the daemon builds the proof from the
  // FVK and returns per-spend randomizers to sign on-device; see noncustodial.ts.
  // `allow_partial` opts into chunking: one standard transaction can spend at most
  // ~38 notes (the node's 500,000-mass standard cap), so a wallet holding many small
  // notes cannot always pay a large amount at once. With it the
  // daemon pays what one transaction carries and reports `remaining_sompi`; the caller
  // repeats until 0 only after the user explicitly accepts split delivery. Normal
  // Send leaves it false, so the daemon rejects before signing/broadcasting and a
  // bill can never be silently paid only in part.
  // `amountSompi` is an exact integer (bigint), sent as a decimal string so no
  // floating-point coin amount ever crosses the wire. The one float→integer
  // conversion happens where the user's decimal input is parsed, not here.
  // Proving is the slow step (~seconds per note) — 5-minute ceiling.
  // `avoid_positions`: the coins this wallet's votes depend on (src/reserve.ts), looked up here so
  // that EVERY prepare honours them: sends, the proof started ahead of Confirm, merges, background
  // maintenance. The service builds without them or answers 409 `reserved`; only a send the user
  // confirmed passes `spend_avoided`. A service that predates the field ignores it.
  prepare: (fvk_hex: string, to: string, amountSompi: bigint, fee?: number, memo?: string, allow_partial?: boolean, request_id?: string, spend_avoided?: boolean) => {
    const avoid = reservedPositions(fvk_hex);
    return req<PrepareResp>(
      "POST",
      "/api/wallet/prepare",
      {
        fvk_hex,
        to,
        amount_sompi: amountSompi.toString(),
        fee,
        memo: memo?.trim() ? memo.trim() : undefined,
        allow_partial,
        request_id,
        avoid_positions: avoid.length && !spend_avoided ? avoid : undefined,
        spend_avoided: spend_avoided || undefined,
      },
      300_000,
    ).then(sanePrepare);
  },
  submit: (session: string, sigs: { index: number; sig: string }[]) =>
    req<{ txid: string; amount_sompi: number; fee_sompi: number; amount_sompi_exact?: string; fee_sompi_exact?: string }>(
      "POST",
      "/api/wallet/submit",
      { session, sigs },
      60_000,
    ).then(saneSubmit),
  /// What became of a payment sent under request id `id` (walletd `GET /api/wallet/requests/{id}`):
  /// `in_progress`, or `sent` with its transactions. A 404 (thrown, `httpStatus` 404) means
  /// walletd holds no record of it going out.
  requestStatus: (id: string) =>
    req<{ request_id: string; state: "in_progress" | "sent"; amount_sompi_exact?: string; fee_sompi_exact?: string; tx_count?: number; transactions?: { txid: string; state: string; depth?: number }[] }>(
      "GET",
      `/api/wallet/requests/${encodeURIComponent(id)}`,
      undefined,
      15_000,
    ),
  sign: (message: string) =>
    req<{ address: string; message: string; signature: string; note: string }>("POST", "/api/wallet/sign", { message }, 15_000),
  // Coin-holder voting (walletd `vote` module). The daemon proves ballots; it never posts one
  // and never spends anything for a vote. Sompi figures are decimal strings.
  // `keep`: coins that vote but must not be offered as the fee coin (kept for a vote of this wallet).
  voteWeight: (poll_hex: string, exclude: number[] = [], keep: number[] = []) =>
    req<VoteWeightResp>("POST", "/api/vote/weight", keep.length ? { poll_hex, exclude, keep } : { poll_hex, exclude }, 60_000),
  votePrepare: (fvk_hex: string, poll_hex: string, choice: number, positions: number[], salt_hex?: string) =>
    req<VotePrepareResp>("POST", "/api/vote/prepare", salt_hex ? { fvk_hex, poll_hex, choice, positions, salt_hex } : { fvk_hex, poll_hex, choice, positions }, 300_000),
  voteFinish: (session: string, sigs: { index: number; sig: string }[]) =>
    req<VoteFinishResp>("POST", "/api/vote/finish", { session, sigs }, 60_000),
  // Voter rolls with a wallet service: it proves a registration from the viewing key, to the
  // vote address the device names; the device checks and signs it (`signRegistration`).
  voteRollWeight: (roll_hex: string, exclude: number[] = []) =>
    req<{ roll_id: string; weight_sompi: string; notes: number; groups: { positions: number[]; weight_sompi: string }[] }>("POST", "/api/vote/roll/weight", { roll_hex, exclude }, 60_000),
  voteRollPrepare: (fvk_hex: string, roll_hex: string, positions: number[], vote_address_hex: string, parts_sompi: string[]) =>
    req<{ session: string; roll_id: string; weight_sompi: string; bundle_hex: string; disclosure: unknown[]; spend_auth: { index: number; alpha: string }[] }>(
      "POST",
      "/api/vote/roll/prepare",
      { fvk_hex, roll_hex, positions, vote_address_hex, parts_sompi },
      300_000,
    ),
  voteRollFinish: (session: string, sigs: { index: number; sig: string }[]) =>
    req<{ roll_id: string; weight_sompi: string; registration_hex: string }>("POST", "/api/vote/roll/finish", { session, sigs }, 60_000),
  voteCarrier: (fvk_hex: string, kind: "ballot" | "reveals" | "registration" | "poll" | "text", id_hex: string, body_hex: string, avoid_positions: number[], fee_sompi?: number) =>
    req<VoteCarrierResp>("POST", "/api/vote/carrier", { fvk_hex, kind, id_hex, body_hex, avoid_positions, ...(fee_sompi ? { fee_sompi } : {}) }, 300_000),
  // Chain-derived history: recovered from the blocks themselves during scan
  // (coinbase mints, received notes, and — via the OVK — own sends), so unlike
  // the device-local send list it survives a seed restore and other devices.
  // `limit` caps the page the daemon serialises under the wallet lock: the tab shows
  // HISTORY_PAGE rows unless "show all" is pressed, so it asks for only that many.
  //
  // `timeoutMs` is the caller's, because the two callers want opposite things. The History
  // tab POLLS this (every 2s while recovering) and swallows failures, so it must stay short
  // or requests pile up behind the wallet lock. A user pressing "show all" sees the error,
  // and that request can land on an EVICTED wallet, which reloads a checkpoint first.
  //
  // Measured on the hosted daemon, 40,380 checkpoint loads from its own log: p50 9.8s,
  // p90 44.1s, p99 167.8s. The 30s default is exceeded by 17.9% of them — so about one in
  // six cold opens failed with an error while the daemon was working correctly. 180s (what
  // `watch` already uses for the same cold-load work) covers 99.1%.
  //
  // `offset` is the daemon's own paging parameter, alongside the `total`/`offset`/`limit` it
  // returns. Without it the newest `limit` rows were the only history this client could ever
  // reach, so a wallet past that ceiling had older transactions it could not show at all.
  history: (limit?: number, timeoutMs = 30_000, offset?: number) =>
    req<ChainHistory>(
      "GET",
      `/api/wallet/history${limit ? `?limit=${limit}` : ""}${offset && offset > 0 ? `${limit ? "&" : "?"}offset=${offset}` : ""}`,
      undefined,
      timeoutMs,
    ).then(saneHistory),
  // Proof of payment. The daemon re-reads the transaction from the chain and discloses
  // what OUR OWN send paid and to whom — the note's recipient, amount, memo and the one
  // random seed that lets anybody recompute the on-chain commitment. Nothing about the
  // rest of the transaction, the inputs or the balance is revealed, and only a send this
  // wallet made can be disclosed.
  // Private sends: build payments without the sender-recoverable ciphertext. Off by
  // default; the cost is that such a payment can never be recovered or proven.
  setPrivateSends: (on: boolean) =>
    req<{ recoverableHistory: boolean; privateSends: boolean }>("POST", "/api/wallet/settings", { private_sends: on }, COLD_WALLET_MS),
  proof: (txid: string) => req<{ proofs: PaymentProof[] }>("GET", `/api/wallet/proof?txid=${txid}`, undefined, COLD_WALLET_MS),
  // Check somebody's proof against the chain. Needs no wallet: verifying is what a
  // recipient, an exchange or an arbitrator does.
  verifyProof: (proof: PaymentProof) => req<ProofVerdict>("POST", "/api/proof/verify", proof, 30_000),
  // Re-derive the wallet from the chain itself (from its birthday): backfills
  // history rows and recovers anything the incremental view lost.
  // `birthday` is a DAA height to scan from. Omitted means genesis, which finds
  // everything and replays the whole chain to do it. A caller that knows roughly
  // when the wallet was made can skip the years before that.
  rescan: (birthday?: number) =>
    req<{ rescanning: boolean }>("POST", "/api/wallet/rescan", birthday ? { birthday } : {}, 30_000),
  // Carry a finished scan between daemons. A checkpoint is ~572 MB and almost all of
  // it is the public commitment stream — the same bytes for every wallet, and already
  // on any node. What is this wallet's own is a few hundred bytes per note, so moving a
  // synced wallet (hosted service → the engine inside this app) costs kilobytes instead
  // of a rescan from birthday. Nothing secret travels: the daemon omits the nullifiers
  // so the importer recomputes them from its own key.
  scanReceiptExport: () =>
    req<{ receipt: string; bytes: number; notes: number; scannedDaa: number; anchorLeaves: number; lowBlock?: string }>(
      "GET",
      "/api/wallet/scan-receipt",
      undefined,
      120_000,
    ),
  // Adopt one into the wallet this token names. The daemon parses it under that
  // wallet's own key and checks every note against the anchor the receipt names, so a
  // receipt for another key — or a doctored one — yields nothing rather than a lie.
  scanReceiptImport: (receipt: string) =>
    req<{ adopted: boolean; notes: number; scannedDaa: number }>(
      "POST",
      "/api/wallet/scan-receipt",
      { receipt },
      120_000,
    ),
  verify: (address: string, message: string, signature: string) =>
    req<{ valid: boolean; reason: string | null }>("POST", "/api/verify", { address, message, signature }, 15_000),
};

export interface ChainHistoryRow {
  kind: "coinbase" | "received" | "sent";
  txid: string;
  daaScore: number;
  timestamp: number; // ms; 0 when the scanning node predated block metadata
  amountSompi: number;
  amountZkas: number;
  feeSompi: number;
  recipient?: string | null; // sent rows only, and only when recoverable (OVK)
  memo?: string | null;
  /// Per output: which address each part went to. On a received row, `index` names which of this
  /// wallet's addresses was paid (decimal; "0" is the main address). Engines from rusty many-addrs
  /// on; older ones send no index (walletd) or no list.
  credits?: { recipient: string; index?: string | null; amountSompi: number; memo?: string | null }[];
  /// Set by the app (not the daemon) for a transaction that posted to the ballot box: what it
  /// did. Its memo (binary chunks) and box recipient are dropped; what it cost is the fee.
  voteAction?: import("./history").VoteAction;
  /// From the engine (rusty af962fc6 and later): a vote transaction's message kind and the first 8
  /// bytes (hex) of the poll or roll id, read from the memo's raw bytes.
  vote?: import("./voteActivity").EngineVote | null;
  /// Set by the app: the poll prefix, and the transactions a folded vote row stands for.
  votePoll?: string;
  voteTxids?: string[];
}

export interface PendingOutgoingRow {
  txid: string;
  amountSompi: number;
  amountZkas: number;
  submittedDaa: number;
}

/// A payment proof, exactly as the daemon emits it and as a verifier consumes it: the
/// JSON below is the artefact a user copies, sends and pastes.
export interface PaymentProof {
  v: number;
  txid: string;
  daa: number;
  action_index: number;
  recipient: string;
  value: number;
  rseed: string;
  memo?: number[];
  /// Added by the daemon for display only; a verifier recomputes it from `recipient`.
  recipientAddress?: string;
  amountZkas?: number;
}

export interface ProofVerdict {
  valid: boolean;
  reason?: string;
  txid?: string;
  daaScore?: number;
  confirmations?: number;
  amountZkas?: number;
  amountSompiExact?: string;
  recipient?: string | null;
  memo?: string | null;
}

export interface ChainHistory {
  /// Always true: the daemon records readable history for every wallet. Still sent
  /// by the daemon, so still typed — nothing branches on it.
  recoverableHistory: boolean;
  total: number;
  rows: ChainHistoryRow[];
  // Sends submitted but not yet observed on-chain; the daemon auto-returns the
  // funds to the balance if the transaction never lands (~1 h).
  pendingOutgoing?: PendingOutgoingRow[];
}

// ---------------------------------------------------------------------------
// Public chain API (zkas-api), same-origin at `<origin>/chain` (nginx proxies it).
// The wallet asks the chain directly whether a send it broadcast is confirmed, rather
// than inferring it from its own balance — see localtx.applyChainStatus.

export interface ChainTx {
  confirmations?: number;
  is_accepted?: boolean;
  accepting_block_blue_score?: number;
}

/// Base URL of the public chain (explorer) API.
///
/// On the hosted web page it is same-origin (`/chain`, nginx-proxied). Anywhere
/// the page is NOT served from wallet.zkas.info — the Capacitor mobile shell
/// (capacitor://localhost) AND the Tauri desktop shell (tauri://localhost) — that
/// same-origin path resolves to a scheme that serves no such route, the fetch
/// fails, and every broadcast payment is stuck reading "0-conf" forever because
/// its confirmation lookup can never succeed. Detecting only Capacitor missed the
/// desktop app entirely. Both native shells must reach the public host directly.
/// When on Tor, the onion origin that also serves /chain and /services.v2.json —
/// i.e. the walletd base with its `/daemon` suffix removed. `null` off Tor.
///
/// Kept as a re-export so the handful of callers that genuinely want "the onion
/// we are talking to, if any" still have it. Deciding whether a request may be
/// made is NOT that question, and every call site that used this predicate for
/// that purpose was wrong in phone mode — see `lib/privacy.ts`.
export { onionBase as onionSiblingBase } from "./lib/privacy";

/// Where the confirmation lookup goes, or `null` when it must not be sent.
///
/// `null` happens when Tor is on and there is no onion serving /chain: a WebView
/// fetch cannot use the engine's SOCKS proxy, so the only alternatives are
/// "reveal the real IP" or "do without the number". We do without it.
function chainBase(): string | null {
  const native = isNative() || "__TAURI_INTERNALS__" in globalThis;
  const fallback = native ? "https://wallet.zkas.info/chain" : window.location.origin + "/chain";
  return publicEndpoint("/chain", fallback);
}

/// Open the connection to the chain API before it is needed: called as a payment starts, so the
/// first confirmation lookup after the submit does not also pay for TCP and TLS set-up (two to
/// four round trips, 1-2 s on a phone's slow link, measured 9 Dec). At most once a minute; the
/// answer (the ~0.5 KB DAG summary any explorer visitor reads) is not used.
let chainWarmAt = 0;
export function warmChainLink(): void {
  if (Date.now() - chainWarmAt < 60_000) return;
  const base = chainBase();
  if (!base) return; // Tor on, no onion: nothing is fetched, as for chainTx
  chainWarmAt = Date.now();
  void fetch(`${base}/info/blockdag`).then((r) => r.body?.cancel()).catch(() => undefined);
}

/** Confirmations for a broadcast txid, or null if the chain doesn't know it yet.
 * Hard 4s timeout: this runs inside the wallet's 1-second status poll, and one
 * hung request (mobile network, sleeping proxy) used to stall the ENTIRE poll —
 * balance, sync state, and every other row's confirmations froze with it. */
export async function chainTx(txid: string): Promise<ChainTx | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const base = chainBase();
    if (!base) return null; // Tor on, no onion: a confirmation count is not worth an IP.
    const r = await fetch(`${base}/transactions/${txid}`, { signal: ctl.signal });
    if (!r.ok) return null; // not mined yet (the API 502s on an unknown tx)
    return (await r.json()) as ChainTx;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
