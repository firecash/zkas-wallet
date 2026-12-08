// What a payment from this device looks like between "the service took it" and "it is settled",
// and when the change it sends back can be spent again.
//
// The owner's rule (5 Dec): the moment /submit answers OK the payment IS sent: the row says so,
// the balance drops, the sound plays. Everything after that is the network catching up, shown as
// a state of the row ("confirming", then "confirmed"), never as a wait in front of the user. The
// one ending that takes it back is a payment the network never took (`returned`): the service
// gives the coins back and the row says the payment did not go through.
//
// The change from a payment is not spendable until its block is ~630 blue score deep (~10.5 min
// at one block a second). A wallet whose whole balance is that change reads "0 ready" with a
// non-zero balance, which looks like a fault. `settlingEtaSecs` names the wait: the engine's own
// figure when it publishes one, else an estimate from this device's newest send.

import type { LocalTx } from "./localtx";

/// Blue score a received note (change included) must be under before it can be spent.
export const CHANGE_MATURITY_BLUE = 630;
/// Blue score per second on mainnet (1 BPS).
export const BLUE_PER_SEC = 1;
/// Seconds from broadcast to a payment's first block, as a guess when the chain has not
/// answered yet. Measured on a phone over a slow link: ~50 s (5 Dec); usually a few seconds.
export const ACCEPT_GUESS_SECS = 30;
/// How long after a send its change can still be settling, for the estimate: the maturity, a
/// slow acceptance, and some slack.
const SETTLE_HORIZON_SECS = CHANGE_MATURITY_BLUE / BLUE_PER_SEC + 5 * 60;

export type SentPhase = "confirming" | "confirmed" | "returned";

/// The phase a payment recorded on this device is in. `confs` comes from the chain lookups.
export function sentPhase(tx: Pick<LocalTx, "confs" | "returned">): SentPhase {
  if (tx.returned) return "returned";
  return (tx.confs ?? 0) >= 1 ? "confirmed" : "confirming";
}

/// The status fields this reads. `next_spendable_eta_secs` is the engine's own figure for the
/// next coin (change included) turning spendable; `maturing_eta_secs` the browser engine's.
export interface SettlingStatus {
  maturing_fc?: string;
  pending_change_fc?: string;
  next_spendable_eta_secs?: number | null;
  maturing_eta_secs?: number | null;
}

function num(v: string | undefined): number {
  const n = v == null ? 0 : parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

/// ZKAS this wallet holds that is not spendable yet: maturing coins and change still on its way
/// back. Zero when nothing is settling.
export function settlingFc(s: SettlingStatus | null | undefined): number {
  if (!s) return 0;
  return Math.max(0, num(s.maturing_fc)) + Math.max(0, num(s.pending_change_fc));
}

/// Seconds until the next settling coin can be spent, or null when that cannot be said.
///
/// The engine's figure wins. Without it, the newest payment from this device that could still be
/// settling: its depth is known once the chain has answered for it (`confs` at `confAt`, growing
/// one per second), else it is guessed from the broadcast time. Never below 30 s while something
/// is still settling: a countdown that reached zero and stayed there reads as a fault.
export function settlingEtaSecs(s: SettlingStatus | null | undefined, txs: Pick<LocalTx, "ts" | "confs" | "confAt" | "returned">[], now = Date.now()): number | null {
  if (!(settlingFc(s) > 1e-8)) return null;
  for (const v of [s?.next_spendable_eta_secs, s?.maturing_eta_secs]) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  }
  const recent = txs
    .filter((t) => !t.returned && Number.isFinite(t.ts) && now - t.ts >= -1000 && now - t.ts <= SETTLE_HORIZON_SECS * 1000)
    .sort((a, b) => b.ts - a.ts)[0];
  if (!recent) return null;
  let left: number;
  if (recent.confs != null && recent.confs >= 1 && recent.confAt) {
    const depth = recent.confs + (Math.max(0, now - recent.confAt) / 1000) * BLUE_PER_SEC;
    left = (CHANGE_MATURITY_BLUE - depth) / BLUE_PER_SEC;
  } else {
    left = (recent.ts - now) / 1000 + ACCEPT_GUESS_SECS + CHANGE_MATURITY_BLUE / BLUE_PER_SEC;
  }
  return Math.max(30, Math.round(left));
}

/// What a request-status answer (`GET /api/wallet/requests/{id}`) says about one transaction:
/// true ONLY when walletd states `returned`, i.e. it took that transaction's coins back itself.
///
/// NOT `returned_or_settled`. walletd answers that for any transaction it holds neither as landed
/// nor as pending, and "landed" lives in its memory only: after an engine restart (routine on a
/// phone) a payment that went through reads `returned_or_settled` too. Reading it as "returned"
/// told someone who sent, closed the app and came back ten minutes later that the payment did
/// not go through and the coins were back, inviting them to pay a second time. Nor can the app
/// settle it from the balance: an arrival in the same minutes hides the drop. Ambiguous stays
/// "confirming"; a wrong "did not go through" costs money, a late one does not.
export function requestSaysReturned(resp: { state?: string; transactions?: { txid: string; state: string }[] } | null | undefined, txid: string): boolean {
  if (!resp || resp.state !== "sent") return false;
  const row = resp.transactions?.find((x) => x.txid === txid);
  return !!row && row.state === "returned";
}

/// When to ask the service whether a payment the chain has not answered for came back.
/// Not before RETURN_CHECK_AFTER_MS (a normal payment is in a block long before), and only for
/// the 24 hours walletd keeps request records.
export const RETURN_CHECK_AFTER_MS = 3 * 60_000;
export const RETURN_CHECK_EVERY_MS = 60_000;
const REQUEST_RECORD_MS = 24 * 3600_000;

export function wantsReturnCheck(tx: Pick<LocalTx, "rid" | "confs" | "returned" | "ts">, now = Date.now()): boolean {
  if (!tx.rid || tx.returned || tx.confs != null) return false;
  const age = now - tx.ts;
  return age >= RETURN_CHECK_AFTER_MS && age < REQUEST_RECORD_MS;
}
