import { elapsedSince } from "./lib/elapsed";

// Deciding whether the balance going UP means somebody paid you.
//
// The wallet has no way to be *told* about an incoming shielded payment — that is the
// point of the pool — so an arrival is INFERRED from the balance rising between two
// fully-synced readings. That inference has a blind spot, and users hit it:
//
//   * You send a payment. Your notes are spent and the CHANGE comes back to you as a
//     new note. Once it settles the balance rises.
//   * The app subtracts a spend optimistically the moment it is broadcast; the daemon
//     re-scans and agrees a few minutes later. Between those two moments the balance can
//     move up as the optimistic subtraction is released.
//
// Both look exactly like an incoming payment to a delta detector. Reported live: a
// notification "+100 ZKAS arriving — confirmed, settling into your wallet" that was the
// change from the user's own send, arriving ~10 minutes after it — and History rows
// reading "RECEIVED · Noticed when you opened the app" for the same non-event.
//
// Telling someone they were paid when they were not is worse than saying nothing. It is
// unverifiable — there is no txid to check, because there was no payment — and once a
// wallet has cried wolf, the announcements that matter get ignored too.
//
// So: a rise is only called an arrival when this device cannot explain it. While any
// payment of ours is still settling, we can explain it, and we stay quiet. This costs a
// genuine payment that lands in that window its announcement — it still appears in the
// balance and, with chain history on, in History. Silence about a real payment is
// recoverable; a fictional one is not.

/// What a settling payment looks like from here. A subset of `LocalTx`, so this stays
/// testable without constructing whole transactions.
export interface OutgoingRecord {
  /// When it was broadcast.
  ts: number;
  /// True until the DAEMON's balance reflects the spend.
  pending: boolean;
  /// Chain confirmations, when the chain has answered for this payment.
  confs?: number;
  /// Unanswered chain lookups so far.
  confTries?: number;
  /// When the payment was found to have come back (localtx `markReturned`).
  returnedAt?: number;
}

/**
 * How long after one of our own payments a balance rise stays unattributable.
 *
 * The change note from a spend has to mature past the shielded anchor (~630 blocks,
 * about 10.5 minutes at one block per second) before the wallet counts it as spendable,
 * and the daemon re-scans our spend on its own schedule. Both are why the false
 * "received" landed roughly ten minutes after the send. The window covers that with
 * room to spare; being slightly too quiet is the safe direction.
 */
export const SETTLING_WINDOW_MS = 20 * 60_000;

/**
 * How long a send that is still PENDING must keep the worker quiet.
 *
 * `SETTLING_WINDOW_MS` is sized for the success path — the change note maturing past the
 * anchor, about ten and a half minutes — and that is the only path it was measured against.
 * A send that never lands has a different and much longer horizon: walletd holds the spend
 * and then reclaims it (`PENDING_SPEND_EXPIRY_DAA = 3_600`, roughly an hour at one block per
 * second, logged as "never appeared on-chain within ~3600s").
 *
 * That reclaim is a balance INCREASE. With a twenty-minute hold it arrives long after the
 * worker has gone live again, so a payment of the user's own that FAILED was announced to
 * them as money received — while the app was closed, which is exactly when the worker is the
 * only thing watching.
 *
 * 75 minutes covers the daemon's hour plus the time it takes to notice, and "slightly too
 * quiet is the safe direction" applies here more strongly than anywhere: the cost of being
 * quiet is a missed notification for a payment the user can still see in the app, and the
 * cost of being loud is telling them they were paid when they were not.
 */
export const PENDING_WINDOW_MS = 75 * 60_000;

/**
 * Can this device explain a balance increase by its own outgoing activity?
 *
 * True while any recorded send is still pending, or finished recently enough that its
 * change could still be landing.
 */
export function ownActivityExplainsRise(sends: OutgoingRecord[], now = Date.now(), windowMs = SETTLING_WINDOW_MS): boolean {
  return sends.some((s) => stillSettling(s, now, windowMs));
}

/// Is this send still close enough to explain a rise in the balance?
///
/// The clock-step case is decided the OPPOSITE way round here from everywhere else in the
/// app, on purpose.
///
/// `elapsedSince` reports an unknowable age — a timestamp in the future, i.e. a clock that
/// stepped backwards — as `Infinity`, because every other decision in this wallet lands safe
/// on "a long time ago": lock the app, expire the stash, release the pending subtraction,
/// refetch the price. This one does not. `Infinity` here means "that send is ancient", so the
/// change note from the user's own payment landing in the balance reads as a rise nobody can
/// explain, and the wallet announces their own money back to them as a payment received.
///
/// This file already ranks those two costs, in these words: "the cost of being quiet is a
/// missed notification for a payment the user can still see in the app, and the cost of being
/// loud is telling them they were paid when they were not". So an unknowable age counts as
/// STILL SETTLING, and the wallet stays quiet.
///
/// The quiet is self-limiting, which is what makes it the cheap side: future-dated send
/// records are dropped by their own age-out in `localtx`, which uses `elapsedSince` in the
/// usual direction deliberately.
function stillSettling(s: OutgoingRecord, now: number, windowMs: number): boolean {
  if (s.pending) return true;
  // Coins of a payment that came back return to the balance around the moment that is learned
  // (the service reclaims them about an hour after the broadcast): that rise is ours too.
  if (s.returnedAt && Number.isFinite(s.returnedAt) && elapsedSince(s.returnedAt, now) <= windowMs) return true;
  // A record with no usable timestamp is NOT a clock step — it carries no information at all,
  // and must not silence every notification for as long as it is in the list. `elapsedSince`
  // answers `Infinity` for both cases, so they are told apart here rather than by sniffing it.
  if (!Number.isFinite(s.ts) || s.ts <= 0) return false;
  // Future-dated beyond ordinary jitter: the clock stepped back, the age is unknowable, and
  // unknowable means still settling. The 1s tolerance matches `elapsedSince`, so two reads of
  // `Date.now()` disagreeing by a millisecond does not hold the window open.
  if (now - s.ts < -1_000) return true;
  // A payment the chain was asked about and has never answered for may be one the network
  // never took. `pending` (the optimistic subtraction) is cleared as soon as the service parks
  // the spent coins, seconds after the broadcast, so it cannot cover the reclaim an hour later;
  // this does, for as long as a pending send keeps the worker quiet.
  if (s.confs == null && (s.confTries ?? 0) > 0) return elapsedSince(s.ts, now) <= Math.max(windowMs, PENDING_WINDOW_MS);
  return elapsedSince(s.ts, now) <= windowMs;
}

/**
 * The amount to announce as received, or `null` for "do not announce".
 *
 * `prev === null` is the first fully-synced reading this device has ever taken: it is a
 * baseline, not a windfall, or opening the app would announce the entire balance.
 */
export function arrivalAmount(
  prev: number | null,
  next: number,
  isFinal: boolean,
  sends: OutgoingRecord[] = [],
  now = Date.now(),
): number | null {
  if (!isFinal) return null;
  if (prev === null) return null;
  const delta = next - prev;
  // One sompi is 1e-8 ZKAS; below that is float noise, not a payment.
  if (!(delta > 1e-8)) return null;
  // Attributable to us — see the header. Not an arrival, whatever the balance did.
  if (ownActivityExplainsRise(sends, now)) return null;
  return delta;
}

/**
 * Until when the native background worker should stay silent about balance increases.
 *
 * The worker runs its own delta check against its own stored baseline and cannot read
 * the app's list of sends, so the app hands it a deadline instead. Returns 0 when
 * nothing is settling, which clears any previous hold.
 */
export function quietUntil(sends: OutgoingRecord[], now = Date.now(), windowMs = SETTLING_WINDOW_MS): number {
  const deadlines = sends
    // Same question, same answer, including the clock-step case — see `stillSettling`.
    .filter((s) => stillSettling(s, now, windowMs))
    // A pending send is anchored on its OWN timestamp as well as on now: the deadline is a
    // property of the send, so it survives the app being closed for the whole hour the
    // daemon may hold the spend. The rolling `now` term stays as well, so a send still
    // pending after that long keeps the worker quiet rather than going live mid-resolution.
    .map((s) => (s.pending ? Math.max(s.ts + PENDING_WINDOW_MS, now + windowMs) : s.ts + windowMs));
  return deadlines.length ? Math.max(...deadlines) : 0;
}
