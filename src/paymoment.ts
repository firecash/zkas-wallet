// One payment, one moment: the haptic, the sound and the visual of a payment sent or received,
// played exactly once.
//
// App.tsx decides THAT a payment happened in three places (the Send result, money seen arriving,
// money turning final), each driven by a poll that repeats every second, survives restarts and
// can see the same payment more than once. This file is the single gate. Every announcement
// carries a key for its payment, and a key once announced is never announced again, across
// polls and app restarts (kept per wallet for three days):
//
//   sent      `tx:<txid>` for every transaction of the payment.
//   arriving  `in:<balance>:<incoming>`: the wallet's balance and 0-conf incoming total when the
//             rise was seen. An incoming shielded payment has no txid the wallet can see until
//             the scan writes its history row; this pair names the moment, and the same
//             figures seen again (the next poll, a reload, a blip of the incoming total) are
//             the same key.
//   settled   no key of its own. Money turning final is announced only for the part of the
//             rise that no "arriving" announcement of the last three hours already covered, so
//             the same payment pings once when it is seen arriving and stays quiet when it
//             lands, whether or not the app was restarted in between.
//
// Asked for while the page is hidden (the app in the background, the screen off), the moment is
// held and played once when the page is shown again: a sound from an app nobody is looking at is
// noise, and the visual would be missed. While the app is closed the Android background worker's
// notification is the announcement (SyncWorker.java, its own channel with the coin sound).

import { successFeedback } from "./haptics";
import { showFx } from "./fx";
import { playSound, type SoundKind } from "./sounds";
import { readLocal, writeLocal } from "./lib/safestore";

const PREFIX = "pay_moments_";
const KEEP_MS = 3 * 24 * 3600_000;
const MAX_KEYS = 300;
/// How long an "arriving" announcement covers the same money turning final. Money matures in
/// about ten and a half minutes; a wallet that was closed in between may take longer to see it.
export const COVER_MS = 3 * 3600_000;
/// A sompi; below this a difference is float noise.
const EPS = 1e-8;

interface Store {
  /// Announced keys -> when.
  seen: Record<string, number>;
  /// Amounts announced as arriving and not yet seen turning final.
  open: { amount: number; at: number }[];
}

function load(token: string, now: number): Store {
  let s: Store = { seen: {}, open: [] };
  try {
    const raw = JSON.parse(readLocal(PREFIX + token) || "null") as Store | null;
    if (raw && typeof raw === "object") s = { seen: raw.seen && typeof raw.seen === "object" ? raw.seen : {}, open: Array.isArray(raw.open) ? raw.open : [] };
  } catch {
    /* unreadable: start over; the worst case is one repeated sound */
  }
  // A clock that stepped back makes `now - at` negative: kept, which errs on staying quiet.
  for (const [k, at] of Object.entries(s.seen)) if (!(now - at < KEEP_MS)) delete s.seen[k];
  s.open = s.open.filter((o) => Number.isFinite(o.amount) && o.amount > EPS && now - o.at < COVER_MS);
  return s;
}

function save(token: string, s: Store): void {
  const keys = Object.entries(s.seen).sort((a, b) => b[1] - a[1]).slice(0, MAX_KEYS);
  try {
    writeLocal(PREFIX + token, JSON.stringify({ seen: Object.fromEntries(keys), open: s.open.slice(-20) }));
  } catch {
    /* best-effort */
  }
}

// ---- playing, or holding while hidden ------------------------------------------------------

interface Held {
  kind: SoundKind;
  amount?: string;
}
let held: Held[] = [];
let listening = false;

function hidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

function fire(kind: SoundKind, amount?: string): void {
  successFeedback();
  playSound(kind);
  showFx(kind, amount);
}

function flush(): void {
  if (hidden() || !held.length) return;
  const now = held;
  held = [];
  // One moment per kind, however many came while away. Several arrivals show no single amount.
  for (const kind of ["sent", "received"] as const) {
    const of = now.filter((h) => h.kind === kind);
    if (!of.length) continue;
    // A beat after the page is back, so the screen has painted and audio is running again.
    window.setTimeout(() => fire(kind, of.length === 1 ? of[0].amount : undefined), kind === "received" && now.some((h) => h.kind === "sent") ? 900 : 350);
  }
}

function moment(kind: SoundKind, amount?: string): void {
  if (hidden()) {
    held.push({ kind, amount });
    if (!listening && typeof document !== "undefined") {
      listening = true;
      document.addEventListener("visibilitychange", flush);
    }
    return;
  }
  fire(kind, amount);
}

// ---- the three announcements ---------------------------------------------------------------

/// A payment went out (its transactions' ids, first first). False when already announced.
export function announceSent(token: string, txids: string[], now = Date.now()): boolean {
  const ids = txids.filter(Boolean);
  if (!ids.length) return false;
  const s = load(token, now);
  const dup = ids.some((id) => s.seen[`tx:${id}`] !== undefined);
  for (const id of ids) s.seen[`tx:${id}`] = now;
  save(token, s);
  if (dup) return false;
  moment("sent");
  return true;
}

/// The 0-conf incoming total rose by `amount` (ZKAS) and the wallet stood at `balance` with
/// `incoming` arriving. False when this moment was already announced.
export function announceArriving(token: string, balance: string, incoming: string, amount: number, label?: string, now = Date.now()): boolean {
  if (!(amount > EPS)) return false;
  const s = load(token, now);
  const key = `in:${balance}:${incoming}`;
  if (s.seen[key] !== undefined) return false;
  s.seen[key] = now;
  s.open.push({ amount, at: now });
  save(token, s);
  moment("received", label);
  return true;
}

/// The final balance rose by `gained` (ZKAS) and nothing of ours explains it. Announced only for
/// what an earlier "arriving" announcement did not already cover. True when announced.
export function announceSettled(token: string, gained: number, label?: string, now = Date.now()): boolean {
  if (!(gained > EPS)) return false;
  const s = load(token, now);
  let left = gained;
  const open: Store["open"] = [];
  for (const o of s.open) {
    if (left <= EPS) {
      open.push(o);
      continue;
    }
    const used = Math.min(o.amount, left);
    left -= used;
    if (o.amount - used > EPS) open.push({ amount: o.amount - used, at: o.at });
  }
  s.open = open;
  save(token, s);
  if (left <= EPS) return false;
  // Part of it was already announced: the rest gets the moment, without a figure that would
  // not match either payment.
  moment("received", left < gained - EPS ? undefined : label);
  return true;
}

/// Test hook: forget held moments.
export function _resetHeld(): void {
  held = [];
}
