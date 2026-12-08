// The app's lifecycle duties that must run whichever screen is shown.
//
// They used to live in the wallet screen (App.tsx). Since rc33 a tab screen that is not shown
// sits in a hidden <Activity> (keptScreens.tsx), and React runs the cleanup of all its effects,
// so leaving the app from Explore, Services or Vote skipped every one of them:
//   - phone engine: no checkpoint and no hand-off to the background sync on the way out, so a
//     process Android killed restarted from the last periodic checkpoint (up to 1,000 blocks);
//   - "Run in this browser": the worker's state was never saved when iOS hid the tab;
//   - another browser tab switching wallet did not reload this one;
//   - hosted: no status call for as long as the wallet was off screen, so after 90 s walletd
//     dropped the wallet from its active sync set and Wallet came back "warming".
// The shell attaches this once at boot (main.tsx), outside every <Activity>.
import { api, checkpointNow, getBase, setBase } from "./api";
import { bgSyncNow } from "./bgsync";
import { embeddedChosen, ensureEmbedded } from "./embedded";
import { browserModeChosen, browserSaveNow } from "./webengine";
import { readLocal } from "./lib/safestore";
import { isLockEnabled, isUnlocked } from "./applock";
import { elapsedSince } from "./lib/elapsed";

/// How often the wallet's status is asked for while the wallet screen is not shown. walletd
/// drops a wallet nobody asked about for 90 s from its active set; a third of that is margin
/// for a slow answer and a throttled timer.
export const KEEPALIVE_MS = 30_000;

/// When the app last came back to the screen (0: not since this page loaded).
let visibleSince = 0;

/// How long a value has stood still, counting only time the app was on screen.
///
/// The wallet calls a daemon note a problem once the scan has not moved for NOT_MOVING_MS. That
/// clock ran on while the app was in the background, where Android freezes the engine and cuts
/// its network: back after 15 min, the cursor had "not moved for 15 min", the engine's first
/// "node not reachable yet" (it is reconnecting, ~2-6 s) was read as a stall, and the reopened
/// wallet showed its balance muted, "as of" the time it was left, under "The node is slow"
/// (measured, Android 15 emulator, 8 Dec). Time off screen is not time the wallet failed to move.
export function stillOnScreenFor(changedAt: number, now = Date.now()): number {
  return elapsedSince(Math.max(changedAt, visibleSince), now);
}

let walletShown = 0;
/// Set the first time the wallet screen is shown: before that the lock, the first-run service
/// choice ("contact nothing until then") or onboarding is on screen, and nothing is kept alive.
let walletEverShown = false;

/// The wallet screen says when it is on screen (an effect, so a hidden <Activity> clears it).
/// While it is, its own 1 s poll keeps the wallet active and this keep-alive stays quiet.
export function walletScreenShown(): () => void {
  walletShown += 1;
  walletEverShown = true;
  return () => {
    walletShown = Math.max(0, walletShown - 1);
  };
}

export function walletScreenIsShown(): boolean {
  return walletShown > 0;
}

/// Going to the background (screen off, app switched away, tab hidden).
export function onAppHidden(): void {
  // "Run in this browser": the engine is the worker in this page. iOS suspends a hidden Safari
  // tab within seconds and may kill it later, so its checkpoint is written now.
  if (browserModeChosen()) {
    browserSaveNow("hidden");
    return;
  }
  if (!embeddedChosen()) return;
  // The on-device engine writes its scan checkpoint now: Android may kill this process at any
  // moment after this, and a killed process never runs the graceful-shutdown flush, so every
  // block since the last periodic checkpoint (every 1,000) would be scanned again.
  // Shell-aware: a keepalive fetch on web/mobile, through Rust on desktop.
  try {
    void checkpointNow().catch(() => {});
  } catch {
    /* the periodic checkpoint still applies */
  }
  // Hand the catch-up to the background worker as we go: the periodic job cannot run more
  // often than every 15 minutes, while an expedited one-shot gets a slot promptly.
  void bgSyncNow();
}

/// Back in the foreground while the wallet screen is not shown: the phone engine may have been
/// killed in the background, so it is started again (the wallet screen does this itself when
/// it is shown).
function onAppVisible(): void {
  if (!walletEverShown || walletScreenIsShown()) return;
  if (embeddedChosen()) {
    void ensureEmbedded()
      .then((url) => {
        if (url && url !== getBase()) setBase(url);
      })
      .catch(() => {});
  }
  keepAlive();
}

let keepAliveInFlight = false;
/// One status call for the active wallet, when one exists and the wallet screen is not shown.
export function keepAlive(): void {
  if (!walletEverShown || walletScreenIsShown() || keepAliveInFlight) return;
  // Locked: the wallet is not on screen and its seeds are not open; nothing is asked for.
  if (isLockEnabled() && !isUnlocked()) return;
  if (typeof document !== "undefined" && document.hidden) return;
  if (!readLocal("wallet_token")) return;
  keepAliveInFlight = true;
  void api
    .status()
    .catch(() => undefined)
    .finally(() => {
      keepAliveInFlight = false;
    });
}

/// Tests only.
export function _resetLifecycleForTests(): void {
  walletShown = 0;
  walletEverShown = false;
  keepAliveInFlight = false;
  visibleSince = 0;
}

/// Attach the listeners once. Returns the detach (tests).
export function attachAppLifecycle(): () => void {
  // The token this page was opened with. A `storage` event only fires in OTHER documents, so a
  // change here means another tab switched wallet: localStorage is shared across tabs, and this
  // tab's polls would fetch the other wallet under this wallet's name and address.
  const bootToken = readLocal("wallet_token");
  const onVis = () => {
    if (document.hidden) onAppHidden();
    else {
      visibleSince = Date.now();
      onAppVisible();
    }
  };
  // Safari does not always fire visibilitychange before the page is closed or cached.
  const onPageHide = () => {
    if (browserModeChosen()) browserSaveNow("pagehide");
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key !== "wallet_token") return;
    if (!e.newValue || e.newValue === bootToken) return;
    location.reload();
  };
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("storage", onStorage);
  const timer = window.setInterval(keepAlive, KEEPALIVE_MS);
  return () => {
    document.removeEventListener("visibilitychange", onVis);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("storage", onStorage);
    window.clearInterval(timer);
  };
}
