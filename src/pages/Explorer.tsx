import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { looksLikeAddress } from "../lib/utils";
import { useParams } from "react-router-dom";
import { useRouteNavigate } from "../lib/routenav";
import { SkeletonRows } from "../components/Skeleton";
import { ArrowUpRight, ChevronLeft } from "lucide-react";
import { clearnetAllowed, onionBase } from "../lib/privacy";
import { useTranslation } from "react-i18next";
import i18n, { formatDate } from "../i18n";
import {
  explorerApi,
  type BlockdagInfo,
  type BlockDetail,
  type BlockRewardInfo,
  type BlockSummary,
  type HalvingInfo,
  type PulseInfo,
  type TransactionDetail,
  ExplorerError,
} from "../api/explorer";

type Dashboard = {
  // Nullable because a panel whose endpoint has never answered has no value to
  // show: on a cold cache there is nothing to fall back to. The renderers treat
  // null as a dash rather than crashing the dashboard.
  dag: BlockdagInfo | null;
  pulse: PulseInfo | null;
  reward: BlockRewardInfo | null;
  halving: HalvingInfo | null;
  blocks: BlockSummary[] | null;
  savedAt: number;
};

/// A panel whose endpoint has never answered has no number to show. These render
/// a dash instead of a confident, wrong zero.
const DASH = "–";
const num = (v: number | null | undefined, fmt: (n: number) => string): string =>
  v == null || !Number.isFinite(v) || v === 0 ? DASH : fmt(v);

const CACHE_KEY = "zkas_explorer_dashboard_v3";
const EXPLORER_SITE = "https://explorer.zkas.info";

/// Resolve to the value, or to null if the call failed. Lets one endpoint fail
/// without taking the rest of the dashboard with it.
function settled<T>(p: Promise<T>): Promise<T | null> {
  return p.then((v) => v).catch(() => null);
}

function cachedDashboard(): Dashboard | null {
  try {
    const value = JSON.parse(localStorage.getItem(CACHE_KEY) || "null") as Dashboard | null;
    return value?.dag && Array.isArray(value.blocks) ? value : null;
  } catch {
    return null;
  }
}

function short(value: string, width = 10): string {
  return value.length > width * 2 + 1 ? `${value.slice(0, width)}…${value.slice(-width)}` : value;
}

function integer(value: string | number): string {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? new Intl.NumberFormat(i18n.language).format(parsed) : String(value);
}

function decimal(value: number, digits: number): string {
  return new Intl.NumberFormat(i18n.language, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

/// The explorer's own formatting: one decimal, scaled to the unit (the network runs in PH/s).
function hashrate(value: number): string {
  const units = ["H/s", "kH/s", "MH/s", "GH/s", "TH/s", "PH/s", "EH/s"];
  let n = value;
  let i = 0;
  while (Math.abs(n) >= 1_000 && i < units.length - 1) {
    n /= 1_000;
    i += 1;
  }
  return `${decimal(n, 1)} ${units[i]}`;
}

function ago(timestamp: string | number): string {
  const raw = Number(timestamp);
  const ms = raw < 10_000_000_000 ? raw * 1_000 : raw;
  const seconds = Math.max(0, Math.floor((Date.now() - ms) / 1_000));
  if (seconds < 5) return i18n.t("explorer.now");
  if (seconds < 60) return i18n.t("explorer.secondsAgo", { n: seconds });
  if (seconds < 3_600) return i18n.t("explorer.minutesAgo", { n: Math.floor(seconds / 60) });
  if (seconds < 86_400) return i18n.t("explorer.hoursAgo", { n: Math.floor(seconds / 3_600) });
  // Days past a day: "72h ago" made a reader do the sum.
  return i18n.t("explorer.daysAgo", { n: Math.floor(seconds / 86_400) });
}

/** What a failed block or transaction lookup says: "nothing with this id" for the explorer's
 *  404, "could not be reached" for the rest. Never the server's or the browser's English. */
function lookupFailure(e: unknown): string {
  return e instanceof ExplorerError && e.status === 404 ? i18n.t("explorer.detailNotFound") : i18n.t("explorer.detailUnreachable");
}

/// "in 4 days", in the reader's language (the API's own `nextHalvingDate` is English). A moment
/// already past (the figure is older than the event) reads as past, "5 minutes ago", never as
/// "in 1 minute" for ever.
function until(unixSeconds: number): string {
  const secs = unixSeconds - Date.now() / 1000;
  const rtf = new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto" });
  if (secs < -30) {
    const past = -secs;
    if (past < 3_600) return rtf.format(-Math.max(1, Math.round(past / 60)), "minute");
    if (past < 2 * 86_400) return rtf.format(-Math.round(past / 3_600), "hour");
    return rtf.format(-Math.round(past / 86_400), "day");
  }
  if (secs < 3_600) return rtf.format(Math.max(1, Math.round(secs / 60)), "minute");
  if (secs < 2 * 86_400) return rtf.format(Math.round(secs / 3_600), "hour");
  return rtf.format(Math.round(secs / 86_400), "day");
}

type FeedRow = { id: string; block: string; timestamp: string; rewardSompi: number };

/// The explorer's reading of a block: its first transaction is the block reward (public
/// amounts), every later one a private payment (nothing to show but that it happened).
function splitFeed(blocks: BlockSummary[]): { payments: FeedRow[]; rewards: FeedRow[] } {
  const seen = new Set<string>();
  const payments: FeedRow[] = [];
  const rewards: FeedRow[] = [];
  const ordered = [...blocks].sort((a, b) => Number(b.blueScore) - Number(a.blueScore) || Number(b.timestamp) - Number(a.timestamp));
  for (const block of ordered) {
    (block.txs ?? []).forEach((tx, index) => {
      if (!tx?.txId || seen.has(tx.txId)) return;
      seen.add(tx.txId);
      if (index === 0) {
        const rewardSompi = (tx.outputs ?? []).reduce((sum, o) => sum + (Number(o?.[0]) || 0), 0);
        if (rewardSompi > 0) rewards.push({ id: tx.txId, block: block.block_hash, timestamp: block.timestamp, rewardSompi });
      } else {
        payments.push({ id: tx.txId, block: block.block_hash, timestamp: block.timestamp, rewardSompi: 0 });
      }
    });
  }
  return { payments, rewards };
}

/// The same recent blocks, in the same order, with the same transactions.
function sameBlocks(a: BlockSummary[] | null | undefined, b: BlockSummary[] | null | undefined): boolean {
  if (!a || !b || a.length !== b.length) return a === b;
  return a.every((x, i) => x.block_hash === b[i].block_hash && (x.txs?.length ?? 0) === (b[i].txs?.length ?? 0));
}

function DashboardView() {
  const { t } = useTranslation();
  const navigate = useRouteNavigate();
  const [data, setData] = useState<Dashboard | null>(() => cachedDashboard());
  const dataRef = useRef(data);
  const cacheWrittenAt = useRef(0);
  const fullRefreshInFlight = useRef(false);
  const blocksRefreshInFlight = useRef(false);
  const [error, setError] = useState("");
  const [feed, setFeed] = useState<"payments" | "rewards">("payments");

  const refreshAll = useCallback(async () => {
    if (fullRefreshInFlight.current) return;
    fullRefreshInFlight.current = true;
    try {
      // Settled, not all-or-nothing: one endpoint hiccuping costs one tile, not the screen.
      // And each tile is drawn the moment ITS answer lands. This waited for all five, so the
      // screen was as slow as the slowest answer (the ~18 KB block list): on a phone's slow link
      // the small tiles sat on old numbers for seconds after their own answers had arrived.
      const asItLands = <K extends "dag" | "pulse" | "reward" | "halving" | "blocks">(key: K, p: Promise<Dashboard[K] | null>) =>
        p.then((v) => {
          // A cold cache starts from an empty dashboard, so the first answer is drawn too.
          const before = dataRef.current ?? { dag: null, pulse: null, reward: null, halving: null, blocks: null, savedAt: Date.now() };
          if (v !== null) {
            const next = { ...before, [key]: v, savedAt: Date.now() };
            dataRef.current = next;
            setData(next);
          }
          return v;
        });
      const [dag, pulse, reward, halving, blocks] = await Promise.all([
        asItLands("dag", settled(explorerApi.blockdag())),
        asItLands("pulse", settled(explorerApi.pulse("15m"))),
        asItLands("reward", settled(explorerApi.blockReward())),
        asItLands("halving", settled(explorerApi.halving())),
        asItLands("blocks", settled(explorerApi.recentBlocks())),
      ]);
      const previous = dataRef.current;
      if (![dag, pulse, reward, halving, blocks].some((r) => r !== null)) {
        // "Your privacy setting forbids this" is not "the server is down": with Tor on and
        // no onion every request is refused before it is made.
        const blocked = !clearnetAllowed() && !onionBase();
        setError(blocked ? t("dashboardView.unavailableOverTor") : previous ? t("dashboardView.liveUnavailable") : t("dashboardView.notResponding"));
        return;
      }
      const keep = <T,>(fresh: T | null, before: T | null | undefined): T | null => fresh ?? before ?? null;
      const next: Dashboard = {
        dag: keep(dag, previous?.dag),
        pulse: keep(pulse, previous?.pulse),
        reward: keep(reward, previous?.reward),
        halving: keep(halving, previous?.halving),
        blocks: keep(blocks, previous?.blocks),
        savedAt: Date.now(),
      };
      dataRef.current = next;
      setData(next);
      // ~73 KB of JSON, written synchronously on every 15 s refresh (292 KB a minute while Explore
      // was open). The copy only serves the next visit: once a minute is enough.
      if (Date.now() - cacheWrittenAt.current > 60_000) {
        cacheWrittenAt.current = Date.now();
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(next)); } catch { /* storage full or blocked */ }
      }
      setError("");
    } catch {
      setError(dataRef.current ? t("dashboardView.liveUnavailable") : t("dashboardView.notResponding"));
    } finally {
      fullRefreshInFlight.current = false;
    }
  }, [t]);

  // A snapshot older than a couple of poll intervals is not a live feed, and the
  // chrome around it must say so.
  // The 3 s blocks poll records its time in `dataRef` only, so an unchanged answer renders nothing;
  // this 5 s tick renders only while the snapshot is stale (its age label moves) or turns stale.
  const [nowTick, setNowTick] = useState(() => Date.now());
  const staleShown = useRef(false);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const d = dataRef.current;
      const isStale = !!d && Date.now() - d.savedAt > 30_000;
      if (isStale || isStale !== staleShown.current) setNowTick(Date.now());
    }, 5_000);
    return () => window.clearInterval(timer);
  }, []);
  const savedAt = dataRef.current?.savedAt ?? data?.savedAt ?? 0;
  const stale = !!data && nowTick - savedAt > 30_000;
  staleShown.current = stale;
  const ageLabel = ago(Math.floor(data ? savedAt / 1000 : 0));

  const refreshBlocks = useCallback(async () => {
    if (blocksRefreshInFlight.current) return;
    blocksRefreshInFlight.current = true;
    try {
      const blocks = await explorerApi.recentBlocks();
      const previous = dataRef.current;
      if (!previous) return;
      // Most answers are the list already on screen: keep the time, skip the render.
      if (sameBlocks(previous.blocks, blocks)) {
        dataRef.current = { ...previous, savedAt: Date.now() };
        return;
      }
      setData((before) => {
        if (!before) return before;
        const next = { ...before, blocks, savedAt: Date.now() };
        dataRef.current = next;
        return next;
      });
    } catch {
      // The slower full refresh owns the visible offline state.
    } finally {
      blocksRefreshInFlight.current = false;
    }
  }, []);

  useEffect(() => {
    void refreshAll();
    // Skip the tick while nobody is looking: a hidden tab polling zkas hosts is a
    // long-lived traffic signature from the user's own IP, for a screen nobody sees.
    const blocks = window.setInterval(() => { if (!document.hidden) void refreshBlocks(); }, 3_000);
    const dashboard = window.setInterval(() => { if (!document.hidden) void refreshAll(); }, 15_000);
    const onVisible = () => { if (!document.hidden) void refreshAll(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(blocks);
      clearInterval(dashboard);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshAll, refreshBlocks]);

  const { payments, rewards } = useMemo(() => splitFeed(data?.blocks ?? []), [data?.blocks]);
  const rows = feed === "payments" ? payments : rewards;
  const pill = !data ? t("dashboardView.offline") : stale ? t("dashboardView.lastUpdated", { age: ageLabel }) : t("dashboardView.live");

  return (
    <>
      <div className="control-heading">
        <div>
          <h1>{t("dashboardView.title")}</h1>
          <p>{t("dashboardView.intro")}</p>
        </div>
        {/* Full view sits up here, not in a band of its own under the frame: that band was ~56 px
            of empty dark box between the live view and the figures (owner, 1.0.53 desktop). */}
        <div className="control-heading-side">
          {clearnetAllowed() && <a className="explorer-live-full" href={`${EXPLORER_SITE}/live`} target="_blank" rel="noreferrer">{t("dashboardView.fullView")}</a>}
          <span className={`status-pill ${data && !stale ? "good" : "warm"}`}>{pill}</span>
        </div>
      </div>

      {/* An <iframe> is a request from the user's IP made with no user action, so it
          passes the same gate every fetch does: with Tor on it is not loaded at all. */}
      {clearnetAllowed() ? (
        <section className="explorer-live-hero" aria-label={t("dashboardView.heroAria")}>
          <LiveFrame title={t("dashboardView.heroTitle")} />
        </section>
      ) : (
        <section className="control-card" aria-label={t("dashboardView.heroAria")}>
          <p className="muted small" style={{ margin: 0 }}>{t("dashboardView.liveHiddenOnTor")}</p>
        </section>
      )}
      {error && <div className="control-notice">{error}</div>}
      {!data ? (
        !error && <SkeletonRows rows={5} label={t("dashboardView.connecting")} />
      ) : (
        <>
          <div className="explorer-metrics">
            <div className="metric"><span>{t("dashboardView.tileBlocks")}</span><strong>{num(Number(data.dag?.virtualDaaScore), integer)}</strong></div>
            <div className="metric"><span>{t("dashboardView.tileBlockTime")}</span><strong>{num(data.pulse?.averageBlockTime15m, (n) => t("dashboardView.seconds", { n: decimal(n, 2) }))}</strong></div>
            <div className="metric"><span>{t("dashboardView.tileHashrate")}</span><strong>{num(data.dag ? data.dag.difficulty * 2 : null, hashrate)}</strong></div>
            <div className="metric"><span>{t("dashboardView.tileReward")}</span><strong>{num(data.reward?.blockreward, (n) => t("dashboardView.amountZkas", { amount: decimal(n, 2) }))}</strong><small>{t("dashboardView.rewardNote")}</small></div>
          </div>

          <section className="control-card explorer-feed">
            <div className="explorer-feed-tabs" role="tablist" aria-label={t("dashboardView.activity")}>
              <button role="tab" aria-selected={feed === "payments"} className={feed === "payments" ? "active" : ""} onClick={() => setFeed("payments")}>{t("dashboardView.payments")}</button>
              <button role="tab" aria-selected={feed === "rewards"} className={feed === "rewards" ? "active" : ""} onClick={() => setFeed("rewards")}>{t("dashboardView.rewards")}</button>
            </div>
            <div className="explorer-list" role="tabpanel">
              {rows.length === 0 && <p className="muted explorer-feed-empty">{feed === "payments" ? t("dashboardView.noPayments") : t("dashboardView.noRewards")}</p>}
              {rows.slice(0, 10).map((row) => (
                <button key={row.id} onClick={() => navigate(`/explore/tx/${row.id}`)}>
                  <span>
                    <b>{feed === "payments" ? t("dashboardView.paymentRow") : t("dashboardView.rewardRow", { amount: decimal(row.rewardSompi / 1e8, 2) })}</b>
                    <small className="mono">{short(row.id, 7)}</small>
                  </span>
                  <span>
                    {feed === "payments" ? <b className="explorer-sealed">{t("dashboardView.sealed")}</b> : <b>{t("dashboardView.toMiners")}</b>}
                    <small>{ago(row.timestamp)}</small>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="control-card explorer-schedule">
            <div className="detail-row">
              <span className="k">{t("dashboardView.nextDrop")}</span>
              <span className="v">{data.halving?.nextHalvingTimestamp ? t("dashboardView.nextDropValue", { when: until(data.halving.nextHalvingTimestamp), amount: decimal(data.halving.nextHalvingAmount, 2) }) : DASH}</span>
            </div>
            <p className="subtle explorer-note">{t("dashboardView.tailNote")}</p>
          </section>

          <nav className="explorer-links" aria-label={t("dashboardView.moreAria")}>
            <a href={`${EXPLORER_SITE}/analytics`} target="_blank" rel="noreferrer">{t("dashboardView.miners")} <ArrowUpRight size={14} aria-hidden="true" /></a>
            <a href={`${EXPLORER_SITE}/map`} target="_blank" rel="noreferrer">{t("dashboardView.nodes")} <ArrowUpRight size={14} aria-hidden="true" /></a>
            <a href={EXPLORER_SITE} target="_blank" rel="noreferrer">{t("dashboardView.openExplorer")} <ArrowUpRight size={14} aria-hidden="true" /></a>
          </nav>
        </>
      )}
    </>
  );
}

function BlockView({ id }: { id: string }) {
  const { t } = useTranslation();
  const navigate = useRouteNavigate();
  const [block, setBlock] = useState<BlockDetail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    // `live`, because this effect is keyed on the route id and the answers can land out of
    // order. Following "selected parent" from block A to block B starts a second request
    // while the first is still open; if A is slower, B renders and is then OVERWRITTEN by A,
    // leaving this page showing one block's contents under another block's hash — in the
    // explorer someone opens to check a payment. Services.tsx and the history poll already
    // guard their fetches the same way.
    let live = true;
    setBlock(null);
    setError("");
    explorerApi
      .block(id)
      .then((b) => {
        if (live) setBlock(b);
      })
      .catch((e) => {
        if (live) setError(lookupFailure(e));
      });
    return () => {
      live = false;
    };
  }, [id]);
  return (
    <DetailShell title={t("blockView.title")} id={id} error={error}>
      {block && (
        <>
          <div className="explorer-metrics">
            <div className="metric"><span title={t("blockView.blueScore")}>{t("blockView.blueScore")}</span><strong>{integer(block.header.blueScore)}</strong></div>
            <div className="metric"><span title={t("blockView.daaScore")}>{t("blockView.daaScore")}</span><strong>{integer(block.header.daaScore)}</strong></div>
            <div className="metric"><span title={t("blockView.transactions")}>{t("blockView.transactions")}</span><strong>{block.verboseData.transactionIds.length}</strong></div>
            <div className="metric"><span title={t("blockView.chainBlock")}>{t("blockView.chainBlock")}</span><strong>{block.verboseData.isChainBlock ? t("blockView.yes") : t("blockView.no")}</strong></div>
          </div>
          <section className="control-card">
            <div className="detail-row"><span className="k">{t("blockView.timestamp")}</span><span className="v">{formatDate(new Date(block.header.timestamp))}</span></div>
            <div className="detail-row"><span className="k">{t("blockView.difficulty")}</span><span className="v mono">{block.verboseData.difficulty.toPrecision(8)}</span></div>
            <div className="detail-row"><span className="k">{t("blockView.selectedParent")}</span><button className="text-button mono v" onClick={() => navigate(`/explore/block/${block.verboseData.selectedParentHash}`)}>{short(block.verboseData.selectedParentHash, 12)}</button></div>
            <div className="detail-row"><span className="k">{t("blockView.nonce")}</span><span className="v mono">{block.header.nonce}</span></div>
          </section>
          <section className="control-card">
            <h2>{t("blockView.transactionsHeading")}</h2>
            <div className="explorer-list">
              {block.verboseData.transactionIds.map((txid, index) => (
                <button key={txid} onClick={() => navigate(`/explore/tx/${txid}`)}>
                  <span><b>{index === 0 ? t("blockView.coinbase") : t("blockView.shieldedTransaction")}</b><small className="mono">{short(txid, 10)}</small></span><span>›</span>
                </button>
              ))}
            </div>
          </section>
        </>
      )}
    </DetailShell>
  );
}

function TransactionView({ id }: { id: string }) {
  const { t } = useTranslation();
  const navigate = useRouteNavigate();
  const [tx, setTx] = useState<TransactionDetail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    // Same race as the block view above: keyed on the route id, so a slow earlier request can
    // land after a fast later one and show the wrong transaction under the right hash.
    let live = true;
    setTx(null);
    setError("");
    explorerApi
      .transaction(id)
      .then((x) => {
        if (live) setTx(x);
      })
      .catch((e) => {
        if (live) setError(lookupFailure(e));
      });
    return () => {
      live = false;
    };
  }, [id]);
  return (
    <DetailShell title={t("transactionView.title")} id={id} error={error}>
      {tx && (
        <>
          <div className="explorer-metrics">
            <div className="metric"><span title={t("transactionView.status")}>{t("transactionView.status")}</span><strong>{tx.is_accepted ? t("transactionView.confirmed") : t("transactionView.pending")}</strong></div>
            <div className="metric"><span title={t("transactionView.confirmations")}>{t("transactionView.confirmations")}</span><strong>{integer(tx.confirmations)}</strong></div>
            <div className="metric"><span title={t("transactionView.blueScore")}>{t("transactionView.blueScore")}</span><strong>{integer(tx.accepting_block_blue_score)}</strong></div>
            <div className="metric"><span title={t("transactionView.mass")}>{t("transactionView.mass")}</span><strong>{integer(tx.mass)}</strong></div>
          </div>
          <section className="control-card privacy-explainer">
            <h2>{t("transactionView.privateTitle")}</h2>
            <p>{t("transactionView.privateNote")}</p>
          </section>
          {tx.accepting_block_hash && (
            <section className="control-card">
              <div className="detail-row"><span className="k">{t("transactionView.acceptedIn")}</span><button className="text-button mono v" onClick={() => navigate(`/explore/block/${tx.accepting_block_hash}`)}>{short(tx.accepting_block_hash, 12)}</button></div>
              <div className="detail-row"><span className="k">{t("transactionView.time")}</span><span className="v">{formatDate(new Date(tx.block_time))}</span></div>
              <div className="detail-row"><span className="k">{t("transactionView.visibility")}</span><span className="v">{t("transactionView.hidden")}</span></div>
            </section>
          )}
        </>
      )}
    </DetailShell>
  );
}

function AddressView({ id }: { id: string }) {
  const { t } = useTranslation();
  // Same shared test as everywhere else. Read-only here, so a weak check only wasted a
  // lookup — but there is no reason for this file to hold the sixth copy of a regex that
  // accepts the characters bech32 deliberately omits.
  const valid = looksLikeAddress(id);
  return (
    <DetailShell title={t("addressView.title")} id={id} error={valid ? "" : t("addressView.invalid")}>
      {valid && (
        <section className="control-card privacy-explainer">
          <h2>{t("addressView.noPublic")}</h2>
          <p>{t("addressView.noPublicNote")}</p>
          <div className="detail-row"><span className="k">{t("addressView.network")}</span><span className="v">{t("addressView.mainnet")}</span></div>
          <div className="detail-row"><span className="k">{t("addressView.privacy")}</span><span className="v">{t("addressView.mandatory")}</span></div>
        </section>
      )}
    </DetailShell>
  );
}

function DetailShell({ title, id, error, children }: { title: string; id: string; error: string; children: React.ReactNode }) {
  const { t } = useTranslation();
  const navigate = useRouteNavigate();
  return (
    <>
      <button className="pane-back" onClick={() => navigate("/explore")}><ChevronLeft className="dir-icon" size={18} aria-hidden="true" />{t("detailShell.back")}</button>
      <div className="control-heading explorer-detail-heading">
        <div><span className="eyebrow">{title}</span><h1>{short(id, 13)}</h1><p className="mono explorer-full-id">{id}</p></div>
      </div>
      {error && <div className="control-error">{error}</div>}
      {!error && !children && <SkeletonRows rows={6} height={40} label={t("detailShell.loading")} />}
      {children}
    </>
  );
}

export function Explorer() {
  const { kind, id } = useParams();
  return (
    <main className="control-page explorer-page">
      {!kind || !id ? <DashboardView /> : kind === "block" ? <BlockView id={id} /> : kind === "tx" ? <TransactionView id={id} /> : kind === "address" ? <AddressView id={decodeURIComponent(id)} /> : <DashboardView />}
    </main>
  );
}

/// The network's live view, embedded, with the ZKas against Zcash pool comparison card
/// (?embed=pools): under the scene in a phone-width frame, beside it from 760 px. Plain ?embed=1
/// reduced the comparison to a "13x" chip with no words under 420 px, which read as missing.
/// The network's live view, embedded. Dark until it has loaded (never a white box in a dark
/// app), and if it has not loaded in 6 seconds, or the device is offline, a plain line and a
/// link to open it instead (A4 F18).
export function LiveFrame({ title }: { title: string }) {
  const { t, i18n: i18nInstance } = useTranslation();
  // The live page speaks the app's language (?lang=, the wallet's codes); a change of language
  // gives the frame a new key, so it loads again in the new one.
  const lang = i18nInstance.language || "en";
  const [loaded, setLoaded] = useState(false);
  const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;
  // The note ("Live view unavailable" and a link) over a frame that has not loaded yet. It never
  // removes the frame: on a slow phone the 6 s note used to unmount the frame mid-load, and the
  // flag was never cleared, so Explore said "unavailable" until the app restarted.
  const [late, setLate] = useState(offline);
  const [online, setOnline] = useState(() => !offline());
  /** Each try is a fresh frame (its key). Tries come by themselves with growing waits while the
   *  frame is on screen and has not loaded, and at once when the device comes back online. */
  const [attempt, setAttempt] = useState(0);
  // The live view is a page with two canvases on animation-frame loops, and explorer.zkas.info is
  // the same site as the wallet, so it runs on the wallet's own main thread (an Android WebView
  // has no other): at 4x CPU it held that thread at ~100 % while Explore was open, every tap there
  // waited 200-320 ms, and its load dropped ~100 frames of the tab switch (A3 6 Dec). So it mounts
  // once Explore has painted and gone idle, and only while its box is on screen and the page is
  // visible; scrolled away or hidden it is unmounted and costs nothing. A placeholder of the same
  // size and colour holds its place, so nothing moves.
  const box = useRef<HTMLDivElement | null>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  /** Tell the frame whether it can be seen; it pauses its drawing and polls while not. */
  const postVisible = (visible: boolean) => {
    try {
      frame.current?.contentWindow?.postMessage({ type: "zkas:frame-visible", visible }, EXPLORER_SITE);
    } catch {
      /* not loaded yet: it starts visible, and its own observers cover the page being hidden */
    }
  };
  // The live page says it is running ({type: "zkas:frame-ready"}, live.html since 15 Dec). A frame's
  // load event also fires when the page was REFUSED: the macOS desktop app (tauri://localhost) is
  // outside a `frame-ancestors *` policy, so WebKit fetched the page, refused to show it and still
  // fired load, and Explore showed an empty box with no note for as long as the app ran (owner,
  // 1.0.52 desktop, 15 Dec). Loaded but silent for 8 s gets the note and the link instead.
  const [ready, setReady] = useState(false);
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== EXPLORER_SITE || !frame.current || e.source !== frame.current.contentWindow) return;
      if ((e.data as { type?: unknown } | null)?.type !== "zkas:frame-ready") return;
      setReady(true);
      setSilent(false);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  const [settled, setSettled] = useState(false);
  const [onScreen, setOnScreen] = useState(() => typeof IntersectionObserver === "undefined");
  const [visible, setVisible] = useState(() => typeof document === "undefined" || !document.hidden);
  useEffect(() => {
    // Right after the tab switch has painted (two frames). It waited 300 ms and then for an idle
    // main thread (up to 1.2 s more) so its load could not cost the switch any frames; since the
    // page and its data come from the device (HTTP cache, live.html's own copy, 9 Dec) that wait was
    // most of what the owner timed on every first Explore open of a session.
    let raf = 0;
    raf = requestAnimationFrame(() => { raf = requestAnimationFrame(() => setSettled(true)); });
    // Shown again (Explore's effects run again): a frame already loaded resumes at once.
    postVisible(!document.hidden);
    const onVis = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVis);
    const onOnline = () => {
      setOnline(true);
      setLate(false);
      setAttempt((n) => n + 1);
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    const el = box.current;
    let io: IntersectionObserver | null = null;
    if (el && typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver((entries) => setOnScreen(entries.some((e) => e.isIntersecting)), { rootMargin: "80px 0px" });
      io.observe(el);
    }
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      io?.disconnect();
      // Explore is kept mounted, hidden, while another tab is shown (keptScreens.tsx), and this
      // cleanup is what runs when it is hidden. The frame is PAUSED, not emptied: told it cannot be
      // seen, it stops drawing and stops every poll (live.html `paused()`), so it costs the main
      // thread nothing. It used to be emptied here and reloaded from scratch on every visit (a new
      // TLS connection, the 109 KB page, its data, its start-up): the "Explore takes ~5 s to show
      // the network" the owner timed on a phone link (9 Dec). Shown again it resumes at once.
      postVisible(false);
    };
  }, []);
  // Once loaded, the frame stays: scrolled away or hidden it is paused, never reloaded. Offline
  // before its first load there is nothing to load: the note shows and it waits for `online`.
  const [kept, setKept] = useState(false);
  useEffect(() => { if (loaded) setKept(true); }, [loaded]);
  const mounted = kept || (settled && onScreen && visible && online);
  const shown = onScreen && visible;
  useEffect(() => { postVisible(shown); }, [shown, loaded]);
  // An unmounted frame loads again from scratch: fade it in again, and time its load from then.
  // Mounted again (shown, scrolled back, online), it gets a fresh 6 s before the note shows.
  useEffect(() => {
    if (!mounted) {
      setLoaded(false);
      setReady(false);
    } else setLate(false);
  }, [mounted]);
  // Every new frame (another try, another language) has to say again that it runs. Only a real new
  // frame: Explore shown again runs its effects again, and resetting then would put the note over
  // the kept frame, which said so long ago and will not say it again.
  const readyFor = useRef(`${attempt}:${lang}`);
  useEffect(() => {
    const key = `${attempt}:${lang}`;
    if (readyFor.current === key) return;
    readyFor.current = key;
    setReady(false);
    setSilent(false);
  }, [attempt, lang]);
  useEffect(() => {
    if (!loaded || ready) return;
    const quiet = window.setTimeout(() => setSilent(true), 8_000);
    return () => window.clearTimeout(quiet);
  }, [loaded, ready, attempt]);
  // A new language is a new frame: it fades in and is timed again like a first load. Only a real
  // change: Explore shown again after another tab runs its effects again (hidden <Activity>), and
  // this reset then hid the kept frame, which is loaded and never fires load again, under "Live
  // view unavailable" until a fresh frame 20 s later (owner, rc35 desktop, 9 Dec).
  const shownLang = useRef(lang);
  useEffect(() => {
    if (shownLang.current === lang) return;
    shownLang.current = lang;
    setLoaded(false);
  }, [lang]);
  useEffect(() => {
    if (loaded || !mounted) return;
    const note = window.setTimeout(() => setLate(true), 6_000);
    // Not loaded by now: a fresh frame, after 20 s, then 40, 80, 160, at most every 5 minutes.
    const retry = window.setTimeout(() => setAttempt((n) => n + 1), Math.min(300_000, 20_000 * 2 ** Math.min(attempt, 4)));
    return () => {
      window.clearTimeout(note);
      window.clearTimeout(retry);
    };
  }, [loaded, mounted, attempt]);
  return (
    // A silent frame is shown like one that has not loaded: invisible under the note, never an empty box.
    <div ref={box} className={"explorer-live-box" + (loaded && !(silent && !ready) ? " loaded" : "")}>
      {mounted ? (
        <iframe
          key={`${attempt}:${lang}`}
          ref={frame}
          className="explorer-live-frame"
          // ready=1: this frame waits for the page's zkas:frame-ready, and the URL is new, so a copy of
          // live.html from before that message (cached up to a day) is never the one shown.
          src={`${EXPLORER_SITE}/live?embed=pools&lang=${encodeURIComponent(lang)}&ready=1`}
          title={title}
          loading="lazy"
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin"
          onLoad={(e) => {
            if (e.currentTarget.src === "about:blank") return;
            setLoaded(true);
            setLate(false);
          }}
          // The wallet page can be cross-origin isolated (its browser engine needs
          // threads). explorer.zkas.info/live answers with Cross-Origin-Embedder-Policy:
          // require-corp and Cross-Origin-Resource-Policy: cross-origin (checked 5 Dec),
          // so it embeds in every browser; `credentialless` stays for Chrome/Edge as a
          // second way in should those headers ever regress.
          {...({ credentialless: "" } as Record<string, string>)}
        />
      ) : (
        <div className="explorer-live-frame" aria-hidden="true" />
      )}
      {((late && !loaded) || (silent && !ready)) && (
        <div className="explorer-live-down" role="status">
          <p>{t("liveView.down")}</p>
          <a href={`${EXPLORER_SITE}/live`} target="_blank" rel="noreferrer">{t("dashboardView.openExplorer")}</a>
        </div>
      )}
    </div>
  );
}

/** For tests: the age and time words and the lookup failure text. */
export const __explorerText = { ago, until, lookupFailure };
