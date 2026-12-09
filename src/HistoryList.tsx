// The rows of History, out of App.tsx so they render only when what they show changes.
//
// Measured on a mid phone (4x CPU, A3 6 Dec): every History state change (opening a payment,
// the eye, a filter) rendered every row again, and "Show all" mounted every row at once: 1.3 s
// frozen at 500 rows, 17 s and 72,000 DOM nodes at 5,000. Here each row is its own memoised
// component, the day grouping is computed once per list, and "Show all" mounts HISTORY_WINDOW rows
// and adds the next HISTORY_WINDOW as the end of the list nears the screen. The eye re-renders only the
// parts of a row that it changes (amount, fiat, who, memo, label), not the rows themselves.
//
// Those parts read the eye from RowsHidden, a deferred copy of it (useDeferredValue in
// HistoryList): with Show all on, putting hundreds of them right in the tap's own render cost
// 121 ms at 4x. The tap now only sets <html data-hide-bal>, which hides every figure still on
// screen at once (.hb-real in styles.css); the rows then print the mask in a transition, in
// slices between frames. The mask, not the figure, is what ends up in the DOM.
import { createContext, Fragment, memo, startTransition, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ArrowDownLeft, ArrowUpRight, ChevronDown, Combine, Pickaxe, SquareCheck } from "lucide-react";
import type { ChainHistoryRow } from "./api";
import { loadStatusCache } from "./api";
import { formatAmount, isolate } from "./i18n";
import { MASK, useHideBalances } from "./hidebal";
import { fmtFiat, type ZkasPrice } from "./price";
import { isConsolidationRow, usableTime, type VoteAction } from "./history";
import { groupByDay } from "./historyGroups";
import type { LocalTx } from "./localtx";
import { VoteRowContent, type VoteRow } from "./VoteActivityView";
import { shortFee } from "./voteActivity";
import { useVoteRecordRev } from "./voteRev";
import { CONF_RECENT_RETRY_MS } from "./lib/constants";

export type HistoryChainRow = ChainHistoryRow & { voteAction?: VoteAction; votePoll?: string; voteTxids?: string[] };
export type HistoryListRow = { t: "device"; ts: number; tx: LocalTx } | { t: "chain"; ts: number; daaScore: number; row: HistoryChainRow };
export type HistoryDetailRow = ChainHistoryRow & { confs?: number };

/** Contacts and labels, answered from memory (built by History once per label revision). */
export interface HistoryLookups {
  name: (address: string | null | undefined, fallback: string) => string;
  label: (txid: string) => string;
  /** The name given on Receive to one of this wallet's own addresses, if any. */
  addressName?: (address: string) => string | null;
}

/// The name of the own address a received row was paid to, when Receive gave it one.
function receivedAt(r: ChainHistoryRow, lookups: HistoryLookups): string | null {
  if (!lookups.addressName) return null;
  for (const c of r.credits ?? []) {
    const n = c.recipient ? lookups.addressName(c.recipient) : null;
    if (n) return n;
  }
  return null;
}

/** App-level helpers the rows use. Pass one module-level object so it never changes identity. */
export interface HistoryFormat {
  confBadge: (tx: LocalTx) => string;
  fmtClock: (ms: number) => string;
  dayLabel: (dayStartMs: number | null) => string;
  localTxToRow: (tx: LocalTx) => HistoryDetailRow;
}

/** Rows mounted per step once "Show all" is on. */
export const HISTORY_WINDOW = 60;

// A row is for recognising a payment, not verifying one: prefix, six characters, five.
function rowAddr(a: string): string {
  const s = a.trim();
  const c = s.indexOf(":") + 1;
  // Word joiners keep the shortened address one piece when the title wraps (Russian at a large
  // font broke it after the ellipsis, leaving "dltsh" alone on the next line).
  return s.length > c + 14 ? `${s.slice(0, c + 6)}⁠…⁠${s.slice(-5)}` : s;
}

interface RowProps {
  item: HistoryListRow;
  price: ZkasPrice | null;
  fresh: boolean;
  lookups: HistoryLookups;
  fmt: HistoryFormat;
  t: TFunction;
  voteAddress: string | undefined;
  /** Vote rows only (0 on the others): the revision of the ballot records and poll titles they read. */
  voteRev: number;
  /** A received or mined row whose coins are not spendable yet. */
  arriving?: boolean;
  onOpen: (row: HistoryDetailRow) => void;
}

/// The eye, as the rows see it (see the top of this file). Outside a HistoryList: masked.
const RowsHidden = createContext(true);

function AmountCol({ neg, zkas, price, t }: { neg: boolean; zkas: number; price: ZkasPrice | null; t: TFunction }) {
  const hide = useContext(RowsHidden);
  const fiat = hide ? null : fmtFiat(zkas, price);
  return (
    <span className={"txrow-amtcol" + (hide ? "" : " hb-real")}>
      <span className={"txrow-amt " + (neg ? "neg" : "pos")}>
        <bdi dir="ltr">
          {hide ? MASK : `${neg ? "−" : "+"} ${formatAmount(zkas)}`}
          {!hide && <span className="tx-unit"> ZKAS</span>}
        </bdi>
      </span>
      {fiat ? <span className="txrow-fiat" title={t("displayCurrency.todayTitle")}>{fiat}</span> : null}
    </span>
  );
}

/// With amounts sealed, a row also keeps who and why to itself.
function SentTitle({ to, lookups, t }: { to: string | null | undefined; lookups: HistoryLookups; t: TFunction }) {
  const hide = useContext(RowsHidden);
  return hide || !to ? <>{t("txDetail.kindSent")}</> : <span className="hb-real">{t("history.sentTo", { name: lookups.name(to, rowAddr(to)) })}</span>;
}

function MetaLine({ state, when, memo, t }: { state: string; when: string; memo?: string | null; t: TFunction }) {
  const hide = useContext(RowsHidden);
  return (
    <span className="tx-meta">
      {state && <span className="tx-state">{state}</span>}
      {state && " · "}
      {when}
      {memo && !hide ? <span className="hb-real"> · <span className="memo" dir="auto">{t("history.memoQuoted", { memo })}</span></span> : null}
    </span>
  );
}

function RowLabel({ label }: { label: string }) {
  const hide = useContext(RowsHidden);
  return label && !hide ? <span className="txrow-label hb-real">{label}</span> : null;
}

function VoteBody({ row, address, when }: { row: VoteRow; address: string | undefined; when: string }) {
  const hide = useContext(RowsHidden);
  const body = <VoteRowContent row={row} address={address} f={{ time: when, fee: formatAmount(row.feeSompi / 1e8), hidden: hide }} />;
  return hide ? body : <span className="hb-real hb-contents">{body}</span>;
}

/** One History row. Memoised: it renders again only when its own row, the price, the language or the labels change,
 *  and a vote row also when this device's ballot records or poll titles do (`voteRev`, read by the memo's comparison). */
export const HistoryRow = memo(function HistoryRow({ item, price, fresh, lookups, fmt, t, voteAddress, arriving = false, onOpen }: RowProps) {
  if (item.t === "device") {
    const tx = item.tx;
    const confs = tx.confs ?? 0;
    // A payment not yet in a block says so; one the chain has says "confirmed" (for its first hour,
    // then nothing). It said "Confirming" for that whole hour, so a payment the balance card already
    // called confirmed still read "Confirming" in History (layout audit, 9 Dec).
    // A payment the network never took says so, for as long as the row is listed.
    const state = tx.returned ? t("history.returned") : confs >= 1 ? (Date.now() - tx.ts > CONF_RECENT_RETRY_MS ? "" : t("appShell.confConfirmed")) : fmt.confBadge(tx);
    return (
      <button type="button" className={"txrow" + (fresh ? " fresh" : "") + (tx.returned ? " returned" : "")} onClick={() => onOpen(fmt.localTxToRow(tx))}>
        <span className="tx-ico sent" aria-hidden="true"><ArrowUpRight size={18} /></span>
        <span className="tx-body">
          <span className="tx-title"><SentTitle to={tx.to} lookups={lookups} t={t} /></span>
          <MetaLine state={state} when={fmt.fmtClock(tx.ts)} memo={tx.memo} t={t} />
          <RowLabel label={lookups.label(tx.txid)} />
        </span>
        <AmountCol neg zkas={tx.amountFc} price={price} t={t} />
      </button>
    );
  }
  const r = item.row;
  const when = usableTime(r.timestamp) ? fmt.fmtClock(r.timestamp) : t("history.daa", { daa: r.daaScore });
  if (r.voteAction) {
    return (
      <button type="button" className="txrow txrow-vote-row" onClick={() => onOpen(r)}>
        <span className="tx-ico vote" aria-hidden="true"><SquareCheck size={18} /></span>
        <span className="tx-body">
          <VoteBody row={r as VoteRow} address={voteAddress} when={when} />
        </span>
      </button>
    );
  }
  const merge = isConsolidationRow(r);
  // A consolidation moves value to yourself, so what actually LEFT the wallet is the fee.
  const zkas = merge ? r.feeSompi / 1e8 : r.amountZkas;
  const neg = r.kind === "sent";
  return (
    <button type="button" className="txrow" onClick={() => onOpen(r)}>
      <span className={"tx-ico " + (merge ? "merge" : r.kind === "coinbase" ? "mined" : neg ? "sent" : "recv")} aria-hidden="true">
        {merge ? <Combine size={18} /> : r.kind === "coinbase" ? <Pickaxe size={18} /> : neg ? <ArrowUpRight size={18} /> : <ArrowDownLeft size={18} />}
      </span>
      <span className="tx-body">
        <span className="tx-title">
          {merge ? t("txDetail.kindConsolidation") : r.kind === "coinbase" ? t("txDetail.kindMined") : neg ? <SentTitle to={r.recipient} lookups={lookups} t={t} /> : receivedAt(r, lookups) ? t("history.receivedAt", { name: receivedAt(r, lookups) }) : t("txDetail.kindReceived")}
        </span>
        <MetaLine state={arriving ? t("status.rowArriving") : ""} when={when} memo={merge ? null : r.memo} t={t} />
        <RowLabel label={lookups.label(r.txid)} />
      </span>
      <AmountCol neg={neg} zkas={zkas} price={price} t={t} />
    </button>
  );
});

/// Stable keys: `txid:kind:n`, n counting earlier rows with the same txid and kind (one payment
/// can bring several notes). The list index used before changed every key whenever a new row
/// arrived on top, so React remounted the whole list on each new payment.
function rowKeys(rows: HistoryListRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = row.t === "device" ? `d:${row.tx.txid}` : `${row.row.txid}:${row.row.kind}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}:${n}` : base;
  });
}

export const HistoryList = memo(function HistoryList({
  rows,
  limit,
  resetKey,
  foldVotes,
  price,
  justSent,
  lookups,
  fmt,
  arriving,
  onOpen,
}: {
  /** Received rows (`txid:kind`) not spendable yet: they say "Arriving" (status.ts `arrivingRowKeys`). */
  arriving?: Set<string>;
  /** Every row that matches, newest first. */
  rows: HistoryListRow[];
  /** At most this many are shown ("Show all" passes Infinity: then windows of HISTORY_WINDOW). */
  limit: number;
  /** A new search or filter starts from the first window again. */
  resetKey: string;
  /** Fold each day's votes into one row (not while the Votes filter is on). */
  foldVotes: boolean;
  /** Not read: the list follows the eye's store itself (hidebal.ts), the one source of truth. */
  hide?: boolean;
  price: ZkasPrice | null;
  justSent: string | null | undefined;
  lookups: HistoryLookups;
  fmt: HistoryFormat;
  onOpen: (row: HistoryDetailRow) => void;
}) {
  const { t } = useTranslation();
  // The tap re-renders this list (one component); the rows' parts follow in a transition.
  const rowsHide = useDeferredValue(useHideBalances());
  // Days whose folded "Votes" row is open.
  const [openVotes, setOpenVotes] = useState<Set<string>>(() => new Set());
  // Without IntersectionObserver (old WebViews, tests) nothing would ever add a window: show all.
  const canWindow = typeof IntersectionObserver !== "undefined";
  const [windowed, setWindowed] = useState(HISTORY_WINDOW);
  const [lastReset, setLastReset] = useState(resetKey);
  if (lastReset !== resetKey) {
    setLastReset(resetKey);
    setWindowed(HISTORY_WINDOW);
  }
  const count = Number.isFinite(limit) ? limit : canWindow ? windowed : rows.length;
  const shown = useMemo(() => rows.slice(0, count), [rows, count]);
  const keys = useMemo(() => rowKeys(shown), [shown]);
  const groups = useMemo(
    () => groupByDay(shown, (x) => x.ts, (x) => foldVotes && x.t === "chain" && !!x.row.voteAction),
    [shown, foldVotes],
  );
  // Read once per list, not once per vote row (each read parses the cached status).
  const voteRev = useVoteRecordRev();
  const voteAddress = useMemo(() => (shown.some((x) => x.t === "chain" && x.row.voteAction) ? loadStatusCache()?.address ?? undefined : undefined), [shown]);

  const more = useRef<HTMLDivElement | null>(null);
  const hasMore = !Number.isFinite(limit) && canWindow && count < rows.length;
  useEffect(() => {
    const el = more.current;
    if (!hasMore || !el) return;
    const io = new IntersectionObserver(
      (entries) => {
        // A transition: React renders the next rows in slices between frames, so a fling that
        // reaches the end of the window does not stall on one long render.
        if (entries.some((e) => e.isIntersecting)) startTransition(() => setWindowed((n) => n + HISTORY_WINDOW));
      },
      { rootMargin: "1500px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, count]);

  const row = (item: HistoryListRow, index: number) => (
    <HistoryRow
      key={keys[index]}
      item={item}
      price={price}
      fresh={item.t === "device" && item.tx.txid === justSent}
      lookups={lookups}
      fmt={fmt}
      t={t}
      voteAddress={voteAddress}
      voteRev={item.t === "chain" && item.row.voteAction ? voteRev : 0}
      arriving={item.t === "chain" && !!arriving?.has(`${item.row.txid}:${item.row.kind}`)}
      onOpen={onOpen}
    />
  );
  return (
    <RowsHidden.Provider value={rowsHide}>
      {groups.map((g) => (
        <Fragment key={g.key}>
          <div className="txday" role="heading" aria-level={3}>{fmt.dayLabel(g.dayStart)}</div>
          {g.items.map((it) => {
            if (it.kind === "row") return row(it.item, it.index);
            const open = openVotes.has(g.key);
            const fee = it.items.reduce((sum, v) => sum + (v.item.t === "chain" ? v.item.row.feeSompi : 0), 0);
            return (
              <Fragment key={`votes-${g.key}`}>
                <button
                  type="button"
                  className="txrow txrow-votes"
                  aria-expanded={open}
                  onClick={() => setOpenVotes((prev) => { const next = new Set(prev); if (next.has(g.key)) next.delete(g.key); else next.add(g.key); return next; })}
                >
                  <span className="tx-ico vote" aria-hidden="true"><SquareCheck size={18} /></span>
                  <span className="tx-body">
                    <span className="tx-title">{t("history.votesCount", { count: it.items.length })}</span>
                    <span className="tx-meta">{rowsHide ? t("history.votesFee", { fee: MASK }) : <span className="hb-real">{t("history.votesFee", { fee: isolate(shortFee(fee)) })}</span>}</span>
                  </span>
                  <ChevronDown className={"txrow-votes-chev" + (open ? " open" : "")} size={18} aria-hidden="true" />
                </button>
                {open && <div className="txvotes">{it.items.map((v) => row(v.item, v.index))}</div>}
              </Fragment>
            );
          })}
        </Fragment>
      ))}
      {/* Where the next window is fetched; the negative margin cancels the list gap. */}
      {hasMore && <div ref={more} style={{ height: 1, marginTop: -8 }} aria-hidden="true" />}
    </RowsHidden.Provider>
  );
});
