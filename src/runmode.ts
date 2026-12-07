// Where the wallet runs: one model, one switch (A2 section 3.2).
//
// There is no single stored "mode". Where the wallet runs is the combination of values written
// by every way of choosing it before this module existed, and those keys stay exactly as they
// are (existing installs keep every stored setting):
//
//   walletd_base              which wallet service the app talks to ("" = the ZKas service; an
//                             .onion here is the ZKas service over Tor)
//   wallet_service_embedded   "1": the wallet service runs inside the Android app
//   wallet_browser_engine     the wallet runs in a worker in this browser
//   desktop_remote_base       desktop: set = the desktop uses a remote service, not its engine
//   shell config `mode`       desktop engine reads the public node (remote), this computer's
//                             node (local) or a saved node (custom)
//   walletd_bearer            access token for a token-protected own service
//   wallet_embedded_tor       Android engine reaches its node over Orbot
//
// `runMode()` reads them into three places plus Tor. `switchRunMode()` is the only function that
// moves a wallet between places. In order, always: save this wallet's scan from the service it
// is leaving (whatever that service is), leave it, start the target, and on any failure put back
// every key it changed. The status poll adopts the carried scan on the far side
// (scanreceipt.ts `adoptScanReceipt`).

import { findReachableDaemon, getBase, isNative, loadStatusCache, setBase, setToken, setWalletdBearer } from "./api";
import { isDesktop, desktopRemoteBase, setDesktopRemoteBase, setNodeSource, desktopConfigCached, type DesktopConfig } from "./desktop";
import { embeddedAvailable, embeddedChosen, embeddedTor, ensureEmbedded, setEmbeddedBackupNode, setEmbeddedChosen, stopEmbedded, type FastSync } from "./embedded";
import { browserEngineAvailable, browserModeChosen, setBrowserModeChosen, stopBrowserEngine } from "./webengine";
import { captureScanReceipt } from "./scanreceipt";
import { HOSTED_WALLETD_URL, ONION_WALLETD_URL } from "./lib/relay";
import { isOnionAddress } from "./api";
import { parsePairingUri } from "./pairing";
import { ensureRegistered } from "./wallets";
import { walletNodeProfiles, walletdProfiles } from "./connection-profiles";
import { markBackgroundPromptPending, bgSyncReconfigure } from "./bgsync";

export type Where = "device" | "service" | "own";
export interface RunMode {
  where: Where;
  tor: boolean;
}

/** Is this base the ZKas wallet service (clear web)? Empty = the default, which is it. */
export function isZkasService(base: string): boolean {
  return !base || /wallet\.zkas\.info/i.test(base) || /\/daemon\/?$/.test(base);
}

/** Where the wallet runs now, read from the stored keys (nothing is written). */
export function runMode(cfg: Pick<DesktopConfig, "mode"> | null = desktopConfigCached()): RunMode {
  if (isDesktop()) {
    const remote = desktopRemoteBase();
    if (remote) {
      if (isOnionAddress(remote)) return { where: "service", tor: true };
      return { where: isZkasService(remote) ? "service" : "own", tor: false };
    }
    // The engine on this computer: reading the public node is "on this computer"; this
    // computer's own node or a saved node is "my own server".
    return { where: cfg?.mode === "local" || cfg?.mode === "custom" ? "own" : "device", tor: false };
  }
  if (embeddedChosen()) return { where: "device", tor: embeddedTor() };
  if (browserModeChosen()) return { where: "device", tor: false };
  const base = getBase();
  if (isOnionAddress(base)) return { where: "service", tor: true };
  return { where: isZkasService(base) ? "service" : "own", tor: false };
}

/** Is card A (on this device) offered on this platform? */
export function deviceCardAvailable(): boolean {
  return isDesktop() || embeddedAvailable() || browserEngineAvailable() || (!isNative() && typeof Worker !== "undefined");
}

export type RunTarget =
  | { where: "device"; tor?: boolean; node?: string; backup?: string; fast?: FastSync }
  | { where: "service"; tor: boolean }
  | { where: "own"; address: string; bearer?: string; name?: string; desktopMode?: "local" | "custom" };

/** The keys a switch may write, saved first so a failed start can put every one of them back. */
const KEYS = ["walletd_base", "walletd_bearer", "wallet_service_embedded", "wallet_browser_engine", "desktop_remote_base", "wallet_token", "wallet_embedded_tor"] as const;

function snapshot(): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const k of KEYS) {
    try {
      out[k] = localStorage.getItem(k);
    } catch {
      out[k] = null;
    }
  }
  return out;
}

function restore(saved: Record<string, string | null>): void {
  for (const [k, v] of Object.entries(saved)) {
    try {
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {
      /* storage unavailable: nothing was written either */
    }
  }
}

let switching = false;
/** A switch is restarting the desktop engine on purpose: the status poll must not call it down. */
export function runModeSwitching(): boolean {
  return switching;
}

// ---- "Moving your wallet": the progress the switch leaves for the screen after it ---------------

const MOVING_KEY = "zkas_moving_v1";
export interface Moving {
  /** Where it is going, for the sheet's step 2 ("Starting on this phone"). */
  to: Where;
  tor: boolean;
  /** The scan was saved on the way out (step 1), so the far side picks it up. */
  carried: boolean;
  address: string | null;
  at: number;
}

export function movingState(): Moving | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(MOVING_KEY) || "null") as Moving | null;
    // A switch is a moment, not a state: an old record (a tab restored days later) is dropped.
    if (!v || typeof v.at !== "number" || Date.now() - v.at > 30 * 60_000) return null;
    return v;
  } catch {
    return null;
  }
}

export function endMoving(): void {
  try {
    sessionStorage.removeItem(MOVING_KEY);
  } catch {
    /* nothing kept */
  }
  for (const fn of movingListeners) fn();
}

const movingListeners = new Set<() => void>();
export function onMovingChange(fn: () => void): () => void {
  movingListeners.add(fn);
  return () => movingListeners.delete(fn);
}

function markMoving(m: Moving): void {
  try {
    sessionStorage.setItem(MOVING_KEY, JSON.stringify(m));
  } catch {
    /* the sheet is a convenience; the switch does not depend on it */
  }
  for (const fn of movingListeners) fn();
}

export class SwitchFailed extends Error {
  constructor(
    message: string,
    /** Tor could not be reached (no Orbot / no Tor running): the screen shows the Tor help. */
    public readonly needTor = false,
  ) {
    super(message);
    this.name = "SwitchFailed";
  }
}

export interface SwitchResult {
  /** The page must reload for the app to talk to the new place (module state holds the base). */
  reload: boolean;
}

/** Bounded, because starting an engine against a proxy that is not there never resolves. */
const START_TIMEOUT_MS = 30_000;
function bounded<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(message)), ms))]);
}

/**
 * Move the wallet. The only switch: every screen that offers a choice calls this.
 *
 * 1. Save this wallet's scan from the service being left, whatever it is (A2: it used to be
 *    skipped going from the ZKas service to an own server and leaving the browser).
 * 2. Leave the current place (stop the phone engine or the browser engine).
 * 3. Start the target. On failure, put back every key it changed and say so.
 *
 * `timeoutMessage` is the localised text for a start that never answers.
 */
export async function switchRunMode(target: RunTarget, opts: { timeoutMessage: string; firstRun?: boolean } = { timeoutMessage: "Timed out" }): Promise<SwitchResult> {
  const saved = snapshot();
  const wasEmbedded = embeddedChosen();
  const wasBrowser = browserModeChosen();
  const address = loadStatusCache()?.address ?? null;
  // 1. The scan. Best effort: an older service has no receipt to give, and the browser engine
  //    refuses when its coins' witnesses are too far behind to climb; the target then checks the
  //    network from the wallet's known start date, never from genesis.
  const carried = opts.firstRun ? false : await captureScanReceipt(address).catch(() => false);
  markMoving({ to: target.where, tor: target.where === "service" ? target.tor : !!(target.where === "device" && target.tor), carried, address, at: Date.now() });
  const desktop = isDesktop();
  switching = true;
  try {
    // 2. Leave.
    const leave = async () => {
      if (embeddedChosen()) {
        setEmbeddedChosen(false);
        await stopEmbedded().catch(() => undefined);
      }
      if (browserModeChosen()) {
        setBrowserModeChosen(false);
        stopBrowserEngine();
      }
    };
    // 3. Start.
    if (target.where === "device") {
      if (desktop) {
        await bounded(setNodeSource("remote"), 5 * 60_000, opts.timeoutMessage);
        return { reload: false };
      }
      if (embeddedAvailable()) {
        if (target.backup !== undefined) setEmbeddedBackupNode(target.backup);
        const wasOnDevice = embeddedChosen();
        let url: string;
        try {
          url = await bounded(ensureEmbedded(target.node, target.tor, true, target.fast), START_TIMEOUT_MS, opts.timeoutMessage);
        } catch (e) {
          // The settings are put back, so the engine still starting would run (and drain the
          // battery) for a wallet that stays where it was (rc34 audit P2-40).
          if (!wasOnDevice) await stopEmbedded().catch(() => undefined);
          throw e;
        }
        setEmbeddedChosen(true);
        markBackgroundPromptPending();
        setBase(url);
        setWalletdBearer("");
        void bgSyncReconfigure();
        return { reload: !opts.firstRun };
      }
      await leave();
      setBrowserModeChosen(true);
      return { reload: !opts.firstRun };
    }
    if (target.where === "service") {
      if (target.tor) {
        let url: string;
        try {
          url = await findReachableDaemon(ONION_WALLETD_URL, "", 20_000);
        } catch {
          throw new SwitchFailed(opts.timeoutMessage, true);
        }
        await leave();
        if (desktop) setDesktopRemoteBase(url);
        setBase(url);
        setWalletdBearer("");
        return { reload: !opts.firstRun };
      }
      await leave();
      if (desktop) {
        const url = await findReachableDaemon(HOSTED_WALLETD_URL, "", 20_000);
        setDesktopRemoteBase(url);
        setBase(url);
      } else {
        // The default. Clearing the override resolves getBase() to the ZKas service; nothing is
        // asked of it here (first run: no request before the user goes on).
        setBase("");
      }
      setWalletdBearer("");
      return { reload: !opts.firstRun };
    }
    // My own server.
    if (desktop) {
      const mode = target.desktopMode ?? "custom";
      const cfg = await bounded(setNodeSource(mode, mode === "custom" ? target.address : undefined), 5 * 60_000, opts.timeoutMessage);
      if (mode === "custom" && target.name !== undefined) walletNodeProfiles.save(target.name, cfg.node_addr);
      return { reload: false };
    }
    // A pairing string carries the address AND both secrets, so scanning or pasting one
    // connects to the right wallet with nothing typed.
    const paired = parsePairingUri(target.address);
    const raw = paired ? paired.url : target.address;
    const secret = (paired ? paired.accessToken : target.bearer ?? "").trim();
    const url = await findReachableDaemon(raw, secret);
    await leave();
    if (paired?.walletToken) {
      setToken(paired.walletToken);
      ensureRegistered(paired.walletToken);
    }
    setBase(url);
    setWalletdBearer(secret);
    if (target.name !== undefined) walletdProfiles.save(target.name, url, secret || undefined);
    return { reload: !opts.firstRun };
  } catch (e) {
    // Put back every key this switch changed. A phone engine that was stopped is started again
    // by the next boot from the restored flag; the browser engine likewise.
    restore(saved);
    if (wasEmbedded && !embeddedChosen()) setEmbeddedChosen(true);
    if (wasBrowser && !browserModeChosen()) setBrowserModeChosen(true);
    endMoving();
    if (e instanceof SwitchFailed) throw e;
    throw new SwitchFailed((e as Error)?.message || String(e));
  } finally {
    switching = false;
  }
}
