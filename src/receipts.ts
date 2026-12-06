
// On-device record of money ARRIVING, and the balance baseline that lets the app
// notice an arrival at all.
//
// The wallet already announced incoming payments — but only ones that landed while
// the app was open, and it never wrote them down. Two consequences, both of which
// users hit:
//
//   1. The baseline lived in a `useRef`, so it was `null` on every app start, and
//      the first reading after opening is deliberately treated as a baseline rather
//      than a gain (otherwise opening the app announces your whole balance). An
//      arrival that happened while the app was CLOSED therefore vanished — which is
//      exactly the case the Android background worker exists to catch. The worker
//      notifies natively from a balance delta it computes itself, so the phone said
//      "+11 ZKAS arrived" and the app, opened seconds later, knew nothing about it.
//   2. Before the daemon recorded history for every wallet, History held only sends
//      made from this device. Receives had nowhere to be recorded even in principle,
//      so a notification could never be corroborated inside the app. The chain now
//      reports receives itself, so the History tab no longer lists these records;
//      they remain the device's own note of what it announced.
//
// A notification you cannot verify is worse than no notification: it teaches people
// to distrust the wallet at the exact moment it is telling the truth.
//
// What is recorded is deliberately modest. An arrival is INFERRED from the balance
// moving, so this knows the amount and the time and nothing else — no txid, and no
// sender, which is unknowable for a shielded payment by design. The UI must say so
// rather than dress these up as chain records.

import { readLocal, removeLocal, writeLocal } from "./lib/safestore";
export interface Receipt {
  /// ZKAS that arrived, as the balance delta that revealed it.
  amountFc: number;
  /// When this device noticed — not necessarily when it landed on-chain.
  ts: number;
  /// True when the arrival happened while the app was closed and was found by
  /// comparing against the stored baseline on the next open. Worth distinguishing:
  /// "noticed on opening" is a different claim from "watched it arrive".
  whileAway: boolean;
}

const MAX = 200;

function token(): string {
  return readLocal("wallet_token") || "default";
}

function receiptsKey(): string {
  return `local_receipts_${token()}`;
}

function baselineKey(): string {
  return `last_final_balance_${token()}`;
}

export function loadReceipts(): Receipt[] {
  try {
    const raw = JSON.parse(readLocal(receiptsKey()) || "[]");
    return Array.isArray(raw) ? (raw as Receipt[]).filter((r) => Number.isFinite(r?.amountFc) && Number.isFinite(r?.ts)) : [];
  } catch {
    return [];
  }
}

export function recordArrival(amountFc: number, whileAway: boolean, ts = Date.now()): Receipt[] {
  if (!(amountFc > 0)) return loadReceipts();
  const next = [{ amountFc, ts, whileAway }, ...loadReceipts()].slice(0, MAX);
  try {
    writeLocal(receiptsKey(), JSON.stringify(next));
  } catch {
    // Quota or private mode. The balance is still correct; only the note about how
    // it got there is lost, so this must never throw into the poll.
  }
  return next;
}

/**
 * The last fully-synced balance this device saw, or `null` if it has never seen one.
 *
 * Persisted, unlike the ref it replaces. That is the whole point: a baseline that
 * resets on every launch cannot detect anything that happened between launches, and
 * "between launches" is precisely when background sync is doing its job.
 */
export function loadBaseline(): number | null {
  // `readLocal`, because App.tsx reads this in a useRef initialiser — which runs DURING
  // RENDER — and with site storage blocked the bare accessor throws rather than returning
  // null, taking the whole wallet screen with it. saveBaseline below already wrapped its
  // write; only the read was left bare, which is the same asymmetry localtx had between
  // its two key builders.
  const raw = readLocal(baselineKey());
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function saveBaseline(balanceFc: number): void {
  if (!Number.isFinite(balanceFc)) return;
  try {
    // The status poll calls this every second; the value changes a few times a day. Writing only
    // a changed value took ~50 storage writes a minute off an idle wallet.
    const key = baselineKey();
    const value = String(balanceFc);
    if (readLocal(key) === value) return;
    writeLocal(key, value);
  } catch {
    /* best-effort; a lost baseline costs one missed announcement, never money */
  }
}

/// Clear both when a wallet is forgotten, so a new wallet under the same token
/// cannot inherit another's balance history.
export function forgetReceipts(forToken: string): void {
  try {
    // removeLocal for both: a raw remove leaves whatever safestore is holding for the key,
    // and a forgotten wallet's receipts coming back would be the resurrection bug this
    // module's sibling had with `wallet_token`.
    removeLocal(`local_receipts_${forToken}`);
    removeLocal(`last_final_balance_${forToken}`);
  } catch {
    /* nothing recoverable to do */
  }
}
