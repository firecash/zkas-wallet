// One chronological history out of three sources that record time differently.
//
// History is assembled from three places, and they used to be rendered as three
// CONCATENATED blocks — every inferred arrival, then every device-recorded send, then
// every chain row. Each block was sorted internally and none was sorted against the
// others, so the list was not in time order at all:
//
//     Received +1.81 ZKAS   Seen arriving · 12/08/2026, 12:23:25
//     Received +2.84 ZKAS   Seen arriving · 12/08/2026, 12:12:22
//     − 1 ZKAS  CONFIRMED   to zkas:py82h42m9qj…  12 Aug, 12:19
//
// The 12:19 send belongs between the two arrivals. A newer payment appearing below an
// older one makes people think a payment is missing, and they are right to: a list that
// claims to be history has to be in order.
//
// The three sources:
//
//   * `Receipt`  — an arrival INFERRED from the balance moving. Knows the amount and
//     when this device noticed, and nothing else: no txid, and no sender, which is
//     unknowable for a shielded payment. No longer listed by the History tab: the daemon
//     always records history, so the chain reports receives itself and these would
//     double up. Kept as the on-device corroboration of an arrival notification.
//   * `LocalTx`  — a send this device made and recorded itself. Has a txid and the
//     broadcast time; shown until the chain scan reports the same send.
//   * `ChainHistoryRow` — recovered from the chain. Authoritative, but its `timestamp` is
//     0 when the scanning node predated block metadata.

export type HistoryKindFilter = "all" | "received" | "sent" | "coinbase";

/** A row's place in the timeline, with the "we genuinely don't know" case kept separate. */
export interface Timed {
  /** Milliseconds, or 0 when this row has no usable time. */
  ts: number;
  /** Chain position, used to order rows whose `ts` is unknown. */
  daaScore?: number;
}

/**
 * Newest first, with rows of unknown time kept together at the END rather than sorted
 * as if they happened in 1970.
 *
 * A chain row with `timestamp: 0` has no time — the node that scanned it served no block
 * metadata. Treating that 0 as a date buries genuine history at the bottom of the list
 * under a 1970 timestamp, which is worse than admitting the gap: among themselves those
 * rows still have a real order, their `daaScore`, so they stay internally chronological.
 */
/// How far ahead of this device a block's time may be and still be believed.
///
/// A block header's timestamp is chosen by whoever mined it, and consensus only requires it
/// to be within a drift window — so a row can arrive dated in the future. That is not just a
/// wrong date on screen: `byNewest` sorts on it, so one skewed block sits above every
/// genuinely newer payment FOREVER, in the one list people scan to find a specific payment.
///
/// The tolerance is deliberately generous, because the comparison is against the DEVICE's
/// clock and that is the thing most likely to be wrong. A phone an hour behind would
/// otherwise see its own recent, honest history reclassified as undated. Two hours catches
/// an absurd timestamp while leaving ordinary clock error alone.
const FUTURE_TOLERANCE_MS = 2 * 60 * 60_000;

/// Is this timestamp usable as a time at all?
///
/// Zero means the node served no block metadata (see `byNewest`). Far-future means the value
/// cannot be trusted as a time. Both are better admitted than displayed: a 1970 date buries
/// real history at the bottom, and a 2087 date pins it to the top.
export function usableTime(ts: number, now = Date.now()): boolean {
  return Number.isFinite(ts) && ts > 0 && ts <= now + FUTURE_TOLERANCE_MS;
}

export function byNewest<T extends Timed>(rows: T[]): T[] {
  const now = Date.now();
  const known = rows.filter((r) => usableTime(r.ts, now)).sort((a, b) => b.ts - a.ts);
  const undated = rows.filter((r) => !usableTime(r.ts, now)).sort((a, b) => (b.daaScore ?? 0) - (a.daaScore ?? 0));
  return [...known, ...undated];
}

/**
 * Does this chain row already describe the arrival a `Receipt` inferred?
 *
 * A receipt has no txid, so it cannot be matched by identity — only by "same amount,
 * around the same time". The device notices an arrival on its next poll, which is after
 * the block, so the receipt's time is LATER than the chain row's, never earlier. The
 * window is generous because polling, background sync and app-open detection can all lag
 * by minutes; a false match hides a duplicate, a missed match shows the same payment
 * twice, and of the two the duplicate is the one users report as "my history is wrong".
 */
export function receiptIsOnChain(receipt: { amountFc: number; ts: number }, chain: { kind: string; amountZkas: number; timestamp: number }[], windowMs = 30 * 60_000): boolean {
  return chain.some(
    (row) =>
      row.kind === "received" &&
      Math.abs(row.amountZkas - receipt.amountFc) < 1e-8 &&
      row.timestamp > 0 &&
      receipt.ts >= row.timestamp - 60_000 &&
      receipt.ts - row.timestamp <= windowMs,
  );
}

/// Is this chain row a consolidation (a payment the wallet made to ITSELF to merge
/// notes)? The daemon builds a "sent" row by recovering the outputs with the wallet's
/// own OVK and SKIPPING its own change, so:
///   - a normal send keeps a `recipient` (the payee) and a real `amountSompi`;
///   - a consolidation has NO external output, so `recipient` is absent AND
///     `amountSompi` is 0 — every note went back to the wallet, minus the fee.
/// Requiring amount 0 is what makes this safe: a real send always moves a non-zero
/// amount, so it can never be mistaken for a consolidation (the bug an earlier
/// "txid is both sent and received" rule caused — a send's change is received back,
/// so that rule flagged every ordinary payment).
export function isConsolidationRow(row: { kind: string; recipient?: string | null; amountSompi?: number }): boolean {
  return row.kind === "sent" && !row.recipient && (row.amountSompi ?? 0) === 0;
}

/// A chain row completed from what this device recorded when it sent the payment.
///
/// The wallet engine names a sent row's recipient and memo only once it has read the full
/// transaction, and never for a "private send" (no outgoing-key copy); until then the chain row
/// replaced the device row and the recipient vanished from History. This device knows both for
/// payments it made, so it fills them in. A consolidation (no recipient, nothing paid out) is
/// left alone: giving it a recipient would turn it into a payment in the list. Amounts are
/// taken from the device only where the chain row folded the fee in (see the caller).
export function withDeviceDetails<R extends { kind: string; txid: string; recipient?: string | null; memo?: string | null; amountSompi?: number }>(
  row: R,
  device: { to?: string; memo?: string } | undefined,
  clean: (s: string) => string = (s) => s,
): R {
  const r = row.memo ? { ...row, memo: clean(row.memo) } : row;
  if (!device || r.kind !== "sent" || isConsolidationRow(r)) return r;
  return { ...r, recipient: r.recipient || device.to || r.recipient, memo: r.memo || (device.memo ? clean(device.memo) : r.memo) };
}

/// What a vote transaction did, read from its memo: a message to the ballot box is cut into
/// memos that each start with a 4-byte kind (`shielded-core/src/vote.rs`, `BoxKind::magic`)
/// followed by binary header bytes (poll id prefix, chunk index and count, length).
export type VoteAction = "ballot" | "poll" | "intent" | "reveal" | "roll" | "registration" | "transfer" | "text";

const VOTE_MAGICS: Record<string, VoteAction> = {
  ZKV1: "ballot",
  ZKP1: "poll",
  ZKI1: "intent",
  ZKS1: "reveal",
  ZKR0: "roll",
  ZKR1: "registration",
  ZKT1: "transfer",
  ZKX1: "text",
};

/// The vote action a memo carries, or `null` for an ordinary memo. Shown as raw text, these
/// memos were the box's binary chunks ("ZKP1?� � A& …" in History). The kind alone is not
/// enough, since a person may type "ZKV1 ..." as a memo: a chunk's next 12 bytes are binary
/// (the poll id prefix and the chunk numbers), so the memo must also hold a control character
/// or an undecodable byte (U+FFFD) right after the kind. Typed text has neither.
export function voteActionOf(memo: string | null | undefined): VoteAction | null {
  if (!memo || memo.length < 6) return null;
  const kind = VOTE_MAGICS[memo.slice(0, 4)];
  if (!kind) return null;
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000e-\u001f\u007f�]/.test(memo.slice(4, 20)) ? kind : null;
}
