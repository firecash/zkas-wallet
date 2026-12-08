import type { Status, ChainHistoryRow } from "../api";
import { type LocalTx, loadSnapshot } from "../localtx";
import { CONF_MAX_TRIES, CONF_RECENT_RETRY_MS } from "./constants";
import i18n from "../i18n";

export function sameStatus(a: Status, b: Status): boolean {
  return (
    a.has_wallet === b.has_wallet &&
    a.address === b.address &&
    a.synced === b.synced &&
    a.warming === b.warming &&
    a.warming_pct === b.warming_pct &&
    a.warming_eta_secs === b.warming_eta_secs &&
    // Mirrors App.tsx's sameStatus: the spend gate can flip on its own.
    a.spend_ready === b.spend_ready &&
    // It did NOT mirror it, despite the line above: `private_sends` was compared in
    // App.tsx's copy and missing here, and this is the copy store/wallet.ts uses to
    // decide whether to publish a new status at all. A status whose only change was the
    // private-sends setting counted as unchanged, so the store would have kept the old
    // one and anything reading it would show a stale privacy state. Latent rather than
    // live only because nothing imports that store yet — and the test for this function
    // was asserting this copy's field list while the app ran the other one.
    a.private_sends === b.private_sends &&
    a.loading === b.loading &&
    a.node_connected === b.node_connected &&
    a.balance_fc === b.balance_fc &&
    a.spendable_fc === b.spendable_fc &&
    a.maturing_fc === b.maturing_fc &&
    a.pending_in_fc === b.pending_in_fc &&
    a.pending_out_fc === b.pending_out_fc &&
    a.pending_change_fc === b.pending_change_fc &&
    a.note_count === b.note_count &&
    a.error === b.error &&
    a.missing_history === b.missing_history &&
    a.history_from_daa === b.history_from_daa &&
    a.watch_only === b.watch_only &&
    (a.synced ? true : a.scanned_blocks === b.scanned_blocks && a.chain_len === b.chain_len && a.blocks_behind === b.blocks_behind)
  );
}

export function sameTxs(a: LocalTx[], b: LocalTx[]): boolean {
  if (a.length !== b.length) return false;
  // `confTries` belongs here too. It is what `confBadge` reads to decide a send
  // was never seen on chain, and leaving it out froze the badge: the counter kept
  // rising in storage while the React copy stayed put, so a send the chain never
  // acknowledged displayed "Sending…" for the rest of the session. It only moves
  // on a genuinely unanswered lookup, so including it costs nothing at rest.
  return a.every(
    (x, i) => x.txid === b[i].txid && x.confs === b[i].confs && x.pending === b[i].pending && x.confTries === b[i].confTries && x.returned === b[i].returned,
  );
}

export function spendableFc(status: Status | null): number {
  if (!status) return 0;
  return status.spendable_fc != null ? parseFloat(status.spendable_fc) : parseFloat(status.balance_fc || "0");
}

export function maturingFc(status: Status | null): number {
  return status?.maturing_fc != null ? parseFloat(status.maturing_fc) : 0;
}

export function reliablePreFc(status: Status | null): number {
  const b = parseFloat(status?.balance_fc || "0");
  return b > 0 ? b : loadSnapshot()?.balanceFc ?? 0;
}

export function pendingInFc(status: Status | null): number {
  return status?.pending_in_fc != null ? parseFloat(status.pending_in_fc) : 0;
}

export function pendingOutFc(status: Status | null): number {
  return status?.pending_out_fc != null ? parseFloat(status.pending_out_fc) : 0;
}


let lastSnapshotKey = "";
export function snapshotDirty(s: Status): boolean {
  const key = `${s.balance_fc}|${s.spendable_fc}|${s.maturing_fc}|${s.note_count}`;
  if (key === lastSnapshotKey) return false;
  lastSnapshotKey = key;
  return true;
}

export function visibleDeviceRows(txs: LocalTx[], chainRows: { txid: string; kind: string }[]): LocalTx[] {
  const sentOnChain = new Set(chainRows.filter((r) => r.kind === "sent").map((r) => r.txid));
  return txs.filter((t) => !sentOnChain.has(t.txid));
}

export function isTransientNote(msg: string): boolean {
  const m = msg.trim();
  return /[….]{1,3}$/.test(m) && m === m.toLowerCase() && m.length < 40;
}

