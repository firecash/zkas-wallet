// One place that decides what the wallet is DOING and how to say it.
//
// Before this, the answer was assembled inline in the balance card from half a dozen
// independent booleans — `restoring`, `rebuilding`, `syncing`, `warming`, `finalizing`
// — each with its own wording invented at the call site. That produced states no user
// could interpret ("rebuilding 44%", "speeding up sends"), states that contradicted
// each other in the same frame, and time estimates that existed in one branch and not
// the one users actually sat in.
//
// Three rules, learned from what went wrong live:
//
//  1. NEVER present an unfinished count as a balance. A scan reports what it has found
//     SO FAR, climbing from zero. Rendered as a headline it reads as theft — a user
//     watched "34.75 ZKAS" under a small "syncing 44%" when the real figure was far
//     higher, and a pool wallet showed 29,703 against a true 423,997. `balanceIsFinal`
//     is the single flag that decides this, and it is false whenever we are not sure.
//
//  2. Say how long, or say nothing — never guess. `etaSeconds` comes from a measured
//     rate; absent means "not known yet", and the UI must not invent a number.
//
//  3. No jargon. The user does not have a "commitment tree", they have coins. Words
//     like rebuilding, warming, witness, anchor and 0-conf are ours, not theirs.

import i18n, { formatAmount } from "./i18n";

/** Why a wallet the service could not open yet is still opening (walletd `loading_reason`). */
export const LOADING_REASONS = ["node_slow", "node_behind", "node_history_short", "node_unverifiable", "checkpoint_io"] as const;
export type LoadingReason = (typeof LOADING_REASONS)[number];

function loadingDetail(s: { loading?: boolean; loadingReason?: string | null; downloadPct?: number | null }, fallback: string): string {
  if (typeof s.downloadPct === "number") return i18n.t("status.downloadingChain", { pct: s.downloadPct });
  const r = s.loading ? s.loadingReason : null;
  return r && (LOADING_REASONS as readonly string[]).includes(r) ? i18n.t(`status.loadingReason.${r}`) : fallback;
}

export interface StatusInput {
  /// walletd's reason the last open attempt did not complete (see LOADING_REASONS).
  loadingReason?: string | null;
  /// Browser mode: a chain file is downloading (0-99), before anything in it can be scanned.
  downloadPct?: number | null;
  /// The wallet runs in this browser ("Run in this browser"): it syncs and watches, and cannot
  /// send yet — so "about to be able to pay" is never the honest state there.
  browserMode?: boolean;
  /// Daemon reachable and answering at all.
  online: boolean;
  synced: boolean;
  scannedBlocks: number;
  chainLen: number;
  /// Where this wallet's scan starts (its birthday DAA), so progress means "of the work
  /// this wallet has to do", not "of the chain since genesis". Without it a wallet born
  /// 60 days ago read 35% the moment its scan BEGAN, and a restart looked like losing half
  /// of it. Null/0 when unknown: progress then counts from genesis, as before.
  scanFrom?: number | null;
  /// Daemon is still making this wallet fast to spend from (cold witnesses).
  warming: boolean;
  /// The daemon's own answer to "would a spend be accepted right now". Absent on
  /// daemons that predate the field, in which case `synced` is used.
  spendReady?: boolean;
  /// Whether the wallet holds any coins at all: spendable, maturing, or on their way in. Only an
  /// explicit `false` changes anything (see the "ready to receive" branch); absent means unknown.
  holdsCoins?: boolean;
  /// The daemon's own link to a node. Absent on daemons that predate the field.
  /// Distinct from `online`, which is about reaching the DAEMON: the daemon can
  /// answer perfectly while its node connection is down, and in that state a
  /// payment can still be built and proved but has nowhere to be broadcast.
  nodeConnected?: boolean;
  /// A confirmed balance from a previous completed sync, if we have ever had one.
  haveConfirmedBalance: boolean;
  /// Seconds remaining from a measured scan rate, or null if not yet known.
  etaSeconds: number | null;
  /// How long this wallet has been in the getting-ready state, if known.
  warmingSeconds?: number | null;
  /// Real progress of the getting-ready step, when the daemon reports one: it is
  /// building the wallet's spend index and publishes percent and seconds remaining
  /// (`status.warming_pct` / `warming_eta_secs`). Null/absent on older daemons and
  /// when the warm-up is something without a counter.
  warmingPct?: number | null;
  warmingEtaSeconds?: number | null;
  /// The daemon has the wallet on disk but has not opened it yet, so its balance and
  /// scan progress are UNKNOWN — not zero. Absent on daemons that predate the field.
  ///
  /// Without this, a wallet that had been synced and was then re-opened (a daemon
  /// restart) reported `balance 0` while the client's own short "synced" hold kept
  /// `synced` true, and the zero fell through to "Finishing up · your balance is up to
  /// date". It said a balance of 0 was final. It was not a balance at all.
  loading?: boolean;
  /// How far the wallet's view trails the chain tip. Non-zero is normal — a wallet
  /// deliberately never ingests the newest blocks. Shown only as the caveat attached to
  /// paying while behind.
  blocksBehind?: number;
}

export type WalletPhase = "offline" | "opening" | "setting-up" | "catching-up" | "almost-ready" | "ready";

/**
 * The ONE rule for whether a wallet may start a payment. Every spend control must ask
 * this — not `status.synced` directly.
 *
 * The balance card called it "1.27 ZKAS ready to spend" (a statement about note
 * MATURITY) while Send refused with "still catching up" (a statement about SYNC), in
 * the same wallet, seconds apart. Both were individually true and together they read
 * as the app contradicting itself. Two meanings of "ready" and two separate reads of
 * the daemon's flags is how that happens; one predicate is how it stops.
 *
 * A wallet that has not finished scanning does not yet know about all of its own
 * coins, so it must not spend — a partial view can pick an already-spent note.
 */
/// Networks whose payments this device can actually sign.
///
/// The on-device verifier is mainnet-pinned. `verify_and_sign_payment` DERIVES addresses for
/// mainnet, testnet, devnet and simnet alike, but refuses to sign for anything but mainnet:
/// "unknown network …; only mainnet is pinned for on-device verification". Verified by calling
/// the real signer with a valid address per network — mainnet reaches the bundle, the other
/// three are refused outright.
///
/// Without this gate a wallet pointed at a testnet daemon could create a wallet, derive an
/// address and receive funds, and only discover it cannot send AFTER composing the payment and
/// waiting out the daemon's proving — ending in that sentence, which is addressed to whoever
/// built the signer rather than to whoever is trying to pay.
export function signerCanSign(network: string | null | undefined): boolean {
  return (network ?? "mainnet") === "mainnet";
}

export function walletCanSpend(s: { online: boolean; synced: boolean; spendReady?: boolean; network?: string | null }): boolean {
  if (!s.online) return false;
  // Nothing else matters if this device cannot sign for the network the daemon is on.
  if (!signerCanSign(s.network)) return false;
  // The daemon is the authority on whether it would accept a spend. `synced` only says
  // the scan reached the tip; `/prepare` additionally requires a valid mirror tree, and
  // a wallet can satisfy the first and not the second. Prefer the daemon's own answer
  // and fall back to `synced` for daemons that predate it.
  return s.spendReady ?? s.synced;
}

export interface WalletStatusView {
  phase: WalletPhase;
  /// Two or three words. The state, as a person would name it.
  label: string;
  /// One plain sentence: what is happening and what it means for them.
  detail: string;
  /// 0..100 when there is real progress to show, else null.
  pct: number | null;
  /// The same progress as a finer figure for display, e.g. "62.4%".
  ///
  /// A whole-number percent is the wrong resolution for this scan. Measured on the
  /// live daemon it advances at ~250–800 blocks/s against a ~1.04 M-block chain, so
  /// one percent takes 13–42 SECONDS. The bar sat motionless for up to forty seconds
  /// at a time and users reported it as "stuck, although it advances" — which was an
  /// exactly correct description of what they could see. One decimal moves every few
  /// seconds, which is the difference between "working" and "hung".
  pctFine: string | null;
  /// Blocks scanned and total, so there is always a number visibly moving even when
  /// the percentage has not ticked.
  progress: { scanned: number; total: number } | null;
  /// Human duration, already formatted, or null when genuinely unknown.
  eta: string | null;
  tone: "ok" | "busy";
  /// May the balance be shown as THE balance? False while any count is partial.
  balanceIsFinal: boolean;
  /// True while the wallet cannot yet spend, so Send can explain rather than fail.
  canSpend: boolean;
}

/// Coarse on purpose. A scan rate wobbles, and a precise figure that keeps changing
/// is trusted less than a rounded one that holds still.
export function formatDuration(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return "";
  if (secs < 45) return i18n.t("status.lessThanMinute");
  const m = Math.round(secs / 60);
  if (m < 60) return i18n.t("status.aboutMinutes", { count: m });
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h >= 6) return i18n.t("status.severalHours");
  return rem ? i18n.t("status.aboutHoursMinutes", { h, m: rem }) : i18n.t("status.aboutHours", { count: h });
}

/**
 * What to tell someone who can pay while still behind the tip.
 *
 * Two honest caveats, and only the ones that are true: money that arrived in the lag
 * window is not counted yet, and a spend made from ANOTHER device in that window is
 * invisible here (consensus rejects such a payment rather than mis-settling it, so the
 * cost is a failed send, never lost coins). Both shrink to nothing as the wallet
 * catches up, so this stays a note rather than a warning.
 */
function behindDetail(behind?: number): string {
  return behind && behind > 0
    ? i18n.t("status.behindDetail", { count: behind, n: formatAmount(behind) })
    : i18n.t("status.behindDetailBare");
}

/// Fraction of this wallet's own scan done: from `from` (its birthday) to `total` (the tip).
/// A scan that starts a little below the birthday (the almanac's daily frontier) reads 0.
export function scanFraction(scanned: number, total: number, from?: number | null): number | null {
  if (!(total > 0) || !(scanned >= 0)) return null;
  const start = from && from > 0 && from < total ? from : 0;
  return Math.max(0, Math.min(1, (scanned - start) / (total - start)));
}

function pctOf(scanned: number, total: number, from?: number | null): number | null {
  const f = scanFraction(scanned, total, from);
  return f === null ? null : Math.round(f * 100);
}

/// One decimal, floored — never round UP to "100.0%" while work remains, which is
/// the single most frustrating thing a progress display can do.
function pctFineOf(scanned: number, total: number, from?: number | null): string | null {
  const f = scanFraction(scanned, total, from);
  if (f === null) return null;
  const raw = f * 100;
  const floored = Math.floor(raw * 10) / 10;
  return `${(scanned < total ? Math.min(floored, 99.9) : 100).toFixed(1)}%`;
}

/** Below this gap (blocks) a catch-up is a page or two: a percentage would only flicker, and a
 *  wallet whose cursor sits a tip margin below its birthday read "Catching up 0.0%" (test
 *  wallet, 2 Nov). Applies to a wallet that already has a confirmed balance, not a first scan. */
export const SHORT_GAP_BLOCKS = 2_000;

export function walletStatus(s: StatusInput): WalletStatusView {
  const shortGap = !!s.haveConfirmedBalance && s.chainLen > 0 && s.chainLen - s.scannedBlocks < SHORT_GAP_BLOCKS;
  const pct = shortGap ? null : pctOf(s.scannedBlocks, s.chainLen, s.scanFrom);
  const pctFine = shortGap ? null : pctFineOf(s.scannedBlocks, s.chainLen, s.scanFrom);
  const progress = s.chainLen > 0 ? { scanned: s.scannedBlocks, total: s.chainLen } : null;
  const eta = s.etaSeconds != null ? i18n.t("status.etaLeft", { duration: formatDuration(s.etaSeconds) }) : null;

  if (!s.online) {
    return {
      phase: "offline",
      label: i18n.t("status.offlineLabel"),
      detail: i18n.t("status.offlineDetail"),
      pct: null,
      pctFine: null,
      progress: null,
      eta: null,
      tone: "busy",
      balanceIsFinal: false,
      canSpend: walletCanSpend(s),
    };
  }

  // Nothing known at all: the wallet is being loaded and the daemon genuinely cannot say
  // where it was. Zeros here mean "I don't know yet", never "you have none", so nothing
  // downstream may describe the balance.
  //
  // `loading` no longer forces this on its own. The daemon now keeps a durable last-known
  // status per wallet and serves it while the real one loads, so `loading` usually arrives
  // WITH a real cursor and balance — and blocking on "Opening your wallet" for the length
  // of a 177-522 MB restore (median 8.8 s, p90 93.6 s) while holding the answer would be
  // absurd. A zero cursor is still the honest trigger: it is the one case where there is
  // nothing true to show.
  //
  // The stale-`synced` hazard this guard was written for is unaffected. A wallet re-opened
  // after a daemon restart that briefly holds `synced: true` over a zero balance still has
  // `scannedBlocks === 0` and is still caught here. What changed is only that a KNOWN
  // cursor is now allowed through, and every branch below it reports
  // `balanceIsFinal: false`, so nothing is announced off a last-known figure.
  if ((s.loading || !s.synced) && s.scannedBlocks === 0) {
    return {
      phase: "opening",
      label: i18n.t("status.openingLabel"),
      detail: loadingDetail(s, i18n.t("status.openingDetail")),
      pct: null,
      pctFine: null,
      progress: null,
      eta: null,
      tone: "busy",
      balanceIsFinal: false,
      canSpend: walletCanSpend(s),
    };
  }

  // The daemon is answering, but ITS link to a node is down. Nothing used to read
  // this, so a wallet in that state still announced "Ready to pay · You can send
  // now" — and a payment built from it would have been proved and then had
  // nowhere to go.
  //
  // `canSpend` is deliberately left as the daemon reports it. `spendReady` is
  // defined as exactly what `/prepare` enforces and the daemon's own note says
  // this card must not diverge from it; refusing here would make the UI stricter
  // than the daemon, which is the same fault mirrored. A send gate hung off a
  // liveness flag has silently blocked withdrawals on this project before. So
  // this changes what we SAY, not what we allow.
  if (s.nodeConnected === false) {
    return {
      phase: "offline",
      label: i18n.t("status.offlineLabel"),
      detail: i18n.t("status.offlineDetail"),
      pct,
      pctFine,
      progress,
      eta,
      tone: "busy",
      balanceIsFinal: false,
      canSpend: walletCanSpend(s),
    };
  }

  if (!s.synced) {
    // Behind the tip, but far enough along that the daemon will ACCEPT a payment.
    //
    // A spend proves against an anchor ~630 blocks deep, not against the chain head, so
    // a wallet that trails the tip can still hold every note and witness a payment
    // consumes. Labelling that "Catching up 99.9%" told people to wait for something
    // that had already happened — and on a wallet that hovers behind the tip, it never
    // stops telling them that. Lead with what they can do; keep the caveat, because
    // arrivals inside the lag window genuinely are not counted yet.
    if (walletCanSpend(s)) {
      return {
        phase: "catching-up",
        label: i18n.t("status.readyToPayLabel"),
        detail: behindDetail(s.blocksBehind),
        pct,
        pctFine,
        progress,
        eta,
        tone: "busy",
        // The balance is NOT final — recent arrivals are still missing — but everything
        // it does show is real and spendable.
        balanceIsFinal: false,
        canSpend: true,
      };
    }
    // Never scanned to completion: everything on screen is a running count.
    if (!s.haveConfirmedBalance) {
      return {
        phase: "setting-up",
        label: i18n.t("status.settingUpLabel"),
        detail: loadingDetail(s, i18n.t("status.settingUpDetail")),
        pct,
        pctFine,
        progress,
        eta,
        tone: "busy",
        balanceIsFinal: false,
        canSpend: walletCanSpend(s),
      };
    }
    // Has a confirmed figure from before, and is checking the chain since then.
    return {
      phase: "catching-up",
      label: i18n.t("status.catchingUpLabel"),
      detail: loadingDetail(s, i18n.t("status.catchingUpDetail")),
      pct,
      pctFine,
      progress,
      eta,
      tone: "busy",
      balanceIsFinal: false,
      canSpend: walletCanSpend(s),
    };
  }

  // Scanned to the tip, but the daemon still would not accept a spend. This is the
  // state that produced the contradiction in the header comment: the scan is done, so
  // every progress signal says finished, and the card said "Ready" — then Send refused.
  // It is a real state with a real cause (the wallet's mirror of the chain tree is not
  // valid yet), it resolves on its own in seconds, and the only honest thing to do is
  // name it instead of claiming readiness the daemon will not honour.
  // Browser mode and nothing spendable yet (no matured anchor, or every coin still maturing):
  // the balance is final; the wait is only the network's maturity rule.
  if (s.browserMode && !walletCanSpend(s)) {
    return {
      phase: "ready",
      label: i18n.t("status.browserReadyLabel"),
      detail: i18n.t("status.browserReadyDetail"),
      pct: null,
      pctFine: null,
      progress: null,
      eta: null,
      tone: "ok",
      balanceIsFinal: true,
      canSpend: false,
    };
  }
  // Up to date, nothing to spend, and the daemon not yet able to spend for this wallet. A NEW
  // wallet sits here for ~10 minutes: the daemon wants a matured anchor from the wallet's own
  // history, about 600 blocks after its birthday. "Finishing up" for ten minutes read as a stuck
  // wallet (5 Dec), and with no coins there is nothing it could pay anyway. What the user can do
  // is receive, so say that. A wallet WITH coins keeps the honest "Finishing up" below.
  if (!walletCanSpend(s) && s.holdsCoins === false) {
    return {
      phase: "ready",
      label: i18n.t("status.readyToReceiveLabel"),
      detail: i18n.t("status.readyToReceiveDetail"),
      pct: null,
      pctFine: null,
      progress: null,
      eta: null,
      tone: "ok",
      balanceIsFinal: true,
      canSpend: false,
    };
  }
  if (!walletCanSpend(s)) {
    return {
      phase: "almost-ready",
      label: i18n.t("status.finishingLabel"),
      detail: i18n.t("status.finishingDetail"),
      pct: null,
      pctFine: null,
      progress: null,
      eta: null,
      tone: "busy",
      balanceIsFinal: true,
      canSpend: false,
    };
  }

  if (s.warming) {
    // Elapsed rather than a promise. There is no progress counter behind this state, so
    // any "about N minutes" would be invented — and a wallet that says two minutes and
    // takes six has lied. A number that is simply TRUE ("2m so far") still answers the
    // real question, which is "is this moving or is it stuck".
    //
    // ...unless the daemon IS counting: while it builds the spend index it reports a
    // percentage and an ETA from the measured rate, and those are shown as-is.
    const waited = s.warmingSeconds != null && s.warmingSeconds >= 5 ? formatDuration(s.warmingSeconds) : "";
    const counted = typeof s.warmingPct === "number" ? s.warmingPct : null;
    return {
      phase: "almost-ready",
      label: counted != null ? i18n.t("status.preparingToPayLabel") : i18n.t("status.almostReadyLabel"),
      detail:
        counted != null
          ? waited
            ? i18n.t("status.warmingCountedDetailWaited", { pct: formatAmount(counted.toFixed(1)), waited })
            : i18n.t("status.warmingCountedDetail", { pct: formatAmount(counted.toFixed(1)) })
          : waited
            ? i18n.t("status.warmingDetailWaited", { waited })
            : i18n.t("status.warmingDetail"),
      pct: counted != null ? Math.max(0, Math.min(100, Math.floor(counted))) : null,
      pctFine: counted != null ? `${counted.toFixed(1)}%` : null,
      progress: null,
      eta: counted != null && s.warmingEtaSeconds != null && s.warmingEtaSeconds > 0 ? formatDuration(s.warmingEtaSeconds) : null,
      tone: "busy",
      balanceIsFinal: true,
      canSpend: walletCanSpend(s),
    };
  }

  // A cursor of ZERO is not a finished count, whatever `synced` says.
  //
  // A daemon that is simply WRONG about `synced` — restarting, or answering
  // with a chain length of 0 — reached this branch and the screen said
  // "0 ZKAS · Ready" with Send enabled, for a funded wallet whose own History
  // still listed its payments. The zero was then written through to
  // `last_final_balance_` and the status cache, so it outlived the daemon and
  // came back after a reload as "Last confirmed balance 0 ZKAS".
  //
  // Rule 1 of this file is never to present an unfinished count as a balance;
  // one bad boolean should not bypass it. Only `balanceIsFinal` changes here —
  // the phase stays "ready", because the opening bar is driven by a genuinely
  // unknown cursor and a wallet mid-reload with real history behind it should
  // not be thrown back to the opening screen.
  const cursorKnown = s.scannedBlocks > 0;
  return {
    phase: "ready",
    label: i18n.t("status.readyLabel"),
    detail: i18n.t("status.readyDetail"),
    pct: null,
    pctFine: null,
    progress: null,
    eta: null,
    tone: "ok",
    balanceIsFinal: cursorKnown,
    canSpend: walletCanSpend(s),
  };
}

/// `arrivalAmount` lives in `arrivals.ts`.
///
/// Deciding that money ARRIVED needs more than the balance rising: change returning from
/// your own send raises it too, and announcing that as an incoming payment is a claim the
/// user cannot check. The rule now weighs this device's own outgoing history, which does
/// not belong in a module about how a wallet's sync state reads.

/// What a note the wallet service put in `status.error` means for the person reading the wallet.
///
/// walletd writes two different things into that one field. Some are faults that stop the wallet
/// until somebody acts ("sync halted", "repoint at an archival node"). Most are a step it is
/// already taking by itself: a page that timed out ("node is slow to answer; retrying"), a short
/// reorg ("…; retrying"), a node not yet at the wallet's cursor ("…; waiting"). The app read every
/// one of them as a fault and said "Not updating. Your coins are safe." on the first 30-second page
/// timeout, then took it back at the next good pass: seen twice in one session on a phone whose
/// wallet was in fact catching up (7 Dec).
///
/// `retrying` notes are a problem only once the wallet has stopped moving (`NOT_MOVING_MS`).
export type DaemonNote = "none" | "retrying" | "fault";

export function daemonNoteKind(msg: string | null | undefined): DaemonNote {
  const m = (msg ?? "").trim().toLowerCase();
  if (!m) return "none";
  // Progress notes ("scanning…"): never a fault.
  if (/[….]{1,3}$/.test(m) && m.length < 40) return "retrying";
  // A transient node failure on one page; the next pass asks again.
  if (/^get_shielded_blocks failed/.test(m)) return "retrying";
  // "…; retrying", "…; waiting", "…; rescanning", "…; resuming from the last checkpoint",
  // "…; rebuilding from the node": what the service is already doing about it.
  if (/;\s*(retrying|waiting|rescanning|resuming\b[^;]*|rebuilding\b[^;]*)$/.test(m)) return "retrying";
  return "fault";
}

/// How long a wallet with a `retrying` note may stand still before the app calls it stuck. Three
/// minutes covers several 30-second page timeouts and a node reconnect (three 10-second health
/// probes), and is short enough that a wallet which really stopped is named within the time a
/// person waits for a payment to show.
export const NOT_MOVING_MS = 3 * 60_000;

/// The engine's own note for a missing node link. walletd sets it exactly when it reports
/// `node_connected: false` and has nothing else to say ("cannot reach the ZKas node[: detail]"),
/// so it is the SAME fact as that flag and must wait as long as the flag does (the wallet screen
/// holds a down link for NODE_DOWN_HOLD_MS). Classed on its own it was a fault, shown at once: every
/// engine start and every reopen after Android cut the engine's network put "Not updating. Your
/// coins are safe." and a muted, "as of" balance on screen for the seconds the engine took to
/// reconnect (measured, Android 15 emulator, 8 Dec).
export function isNodeLinkNote(msg: string | null | undefined): boolean {
  return /^cannot reach the zkas node\b/i.test((msg ?? "").trim());
}

/// The slow-node note in particular, which has its own plainer wording.
export function isSlowNodeNote(msg: string | null | undefined): boolean {
  return /^node is slow/i.test((msg ?? "").trim());
}

/// Whether the daemon's note should be shown as a problem now: a fault at once, a retrying note
/// only after the wallet has not moved for `NOT_MOVING_MS`.
export function daemonNoteIsProblem(msg: string | null | undefined, msSinceProgress: number): boolean {
  const kind = daemonNoteKind(msg);
  return kind === "fault" || (kind === "retrying" && msSinceProgress >= NOT_MOVING_MS);
}

/// History: which incoming rows are still arriving (received, not yet spendable).
///
/// The daemon reports how much is still maturing (`maturing_sompi`) but not which notes, and a
/// coin matures by age, newest last. So the newest received and mined rows are the arriving ones,
/// as many as the maturing amount covers, and only rows young enough to be maturing at all
/// (`ARRIVING_ROW_DAA`). Display only: what can be spent is the daemon's `spendable`, never this.
export const ARRIVING_ROW_DAA = 1_500;

export function arrivingRowKeys(
  rows: { kind: string; txid: string; daaScore: number; amountSompi: number }[],
  maturingSompi: number,
  tipDaa: number,
): Set<string> {
  const out = new Set<string>();
  if (!(maturingSompi > 0) || !(tipDaa > 0)) return out;
  let left = maturingSompi;
  const incoming = rows.filter((r) => (r.kind === "received" || r.kind === "coinbase") && r.daaScore > tipDaa - ARRIVING_ROW_DAA).sort((a, b) => b.daaScore - a.daaScore);
  for (const r of incoming) {
    if (r.amountSompi > left) break;
    left -= r.amountSompi;
    out.add(`${r.txid}:${r.kind}`);
  }
  return out;
}
