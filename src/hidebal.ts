// Hide balances: a per-device privacy toggle (the eye) that masks every amount —
// the ZKAS balance, its fiat value, spendable, and history figures — for shoulder
// surfers. Persisted in localStorage and shared across all mounts so one tap of
// the eye hides everything at once.
import { useSyncExternalStore } from "react";

const KEY = "hide_balances";
export const MASK = "••••••";

let hidden = (() => {
  try { return localStorage.getItem(KEY) === "1"; } catch { return false; }
})();
const subs = new Set<() => void>();

/// <html data-hide-bal> while the eye is closed: History hides the figures still on screen with
/// it in the same frame as the tap (.hb-real in styles.css), before its rows print the mask.
function markRoot(): void {
  try {
    document.documentElement.toggleAttribute("data-hide-bal", hidden);
  } catch {
    /* no DOM (worker, tests without one) */
  }
}
markRoot();

export function balancesHidden(): boolean {
  return hidden;
}
export function setBalancesHidden(v: boolean): void {
  hidden = v;
  markRoot();
  try {
    if (v) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode — the toggle still works for this session via `hidden` */
  }
  subs.forEach((f) => f());
}
/// Run `on` whenever the eye is toggled, for callers that are not components.
///
/// `useHideBalances` covers rendering; this exists because the NATIVE background worker and
/// the home-screen widget each hold their own copy of the flag, pushed to them by
/// `bgSyncReconfigure`. Without a non-React subscriber, toggling the eye re-rendered the app
/// and left the lock-screen notification and the widget showing figures until some unrelated
/// event happened to reconfigure.
export function onHideBalancesChange(on: () => void): () => void {
  subs.add(on);
  return () => {
    subs.delete(on);
  };
}

export function toggleBalancesHidden(): void {
  setBalancesHidden(!hidden);
}

/// Current hidden state, re-rendering the caller whenever the eye is toggled
/// anywhere in the app.
///
/// An external-store subscription: no state, no effect and no catch-up render per caller on
/// mount. History has five callers per row (the parts of a row the eye changes), so a list of
/// 100 rows mounted 500 effects and as many state hooks the old way.
export function useHideBalances(): boolean {
  return useSyncExternalStore(onHideBalancesChange, balancesHidden, balancesHidden);
}
