import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { looksLikeAddress } from "../lib/utils";
import { useParams } from "react-router-dom";
import { useRouteNavigate } from "../lib/routenav";
import { SkeletonRows } from "../components/Skeleton";
import { ArrowUpRight, ChevronLeft } from "lucide-react";
import { clearnetAllowed, onionBase } from "../lib/privacy";
import { useTranslation } from "react-i18next";
import i18n from "../i18n";
import {
  explorerApi,
  type BlockdagInfo,
  type BlockDetail,
  type BlockRewardInfo,
  type BlockSummary,
  type HalvingInfo,
  type PulseInfo,
  type TransactionDetail,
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
  return i18n.t("explorer.hoursAgo", { n: Math.floor(seconds / 3_600) });
}

/// "in 4 days", in the reader's language (the API's own `nextHalvingDate` is English).
function until(unixSeconds: number): string {
  const secs = unixSeconds - Date.now() / 1000;
  const rtf = new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto" });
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

function DashboardView() {
  const { t } = useTranslation();
  const navigate = useRouteNavigate();
  const [data, setData] = useState<Dashboard | null>(() => cachedDashboard());
  const dataRef = useRef(data);
  const fullRefreshInFlight = useRef(false);
  const blocksRefreshInFlight = useRef(false);
  const [error, setError] = useState("");
  const [feed, setFeed] = useState<"payments" | "rewards">("payments");

  const refreshAll = useCallback(async () => {
    if (fullRefreshInFlight.current) return;
    fullRefreshInFlight.current = true;
    try {
      // Settled, not all-or-nothing: one endpoint hiccuping costs one tile, not the screen.
      const [dag, pulse, reward, halving, blocks] = await Promise.all([
        settled(explorerApi.blockdag()),
        settled(explorerApi.pulse("15m")),
        settled(explorerApi.blockReward()),
        settled(explorerApi.halving()),
        settled(explorerApi.recentBlocks()),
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
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(next)); } catch { /* storage full or blocked */ }
      setError("");
    } catch {
      setError(dataRef.current ? t("dashboardView.liveUnavailable") : t("dashboardView.notResponding"));
    } finally {
      fullRefreshInFlight.current = false;
    }
  }, [t]);

  // A snapshot older than a couple of poll intervals is not a live feed, and the
  // chrome around it must say so.
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  const stale = !!data && nowTick - data.savedAt > 30_000;
  const ageLabel = ago(Math.floor(data ? data.savedAt / 1000 : 0));

  const refreshBlocks = useCallback(async () => {
    if (blocksRefreshInFlight.current) return;
    blocksRefreshInFlight.current = true;
    try {
      const blocks = await explorerApi.recentBlocks();
      setData((previous) => {
        if (!previous) return previous;
        const next = { ...previous, blocks, savedAt: Date.now() };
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
        <span className={`status-pill ${data && !stale ? "good" : "warm"}`}>{pill}</span>
      </div>

      {/* An <iframe> is a request from the user's IP made with no user action, so it
          passes the same gate every fetch does: with Tor on it is not loaded at all. */}
      {clearnetAllowed() ? (
        <section className="explorer-live-hero" aria-label={t("dashboardView.heroAria")}>
          <LiveFrame title={t("dashboardView.heroTitle")} />
          <a className="explorer-live-full" href={`${EXPLORER_SITE}/live`} target="_blank" rel="noreferrer">{t("dashboardView.fullView")}</a>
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
        if (live) setError((e as Error).message);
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
            <div className="detail-row"><span className="k">{t("blockView.timestamp")}</span><span className="v">{new Date(block.header.timestamp).toLocaleString()}</span></div>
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
        if (live) setError((e as Error).message);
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
              <div className="detail-row"><span className="k">{t("transactionView.time")}</span><span className="v">{new Date(tx.block_time).toLocaleString()}</span></div>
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

/// The network's live view, embedded. Dark until it has loaded (never a white box in a dark
/// app), and if it has not loaded in 6 seconds, or the device is offline, a plain line and a
/// link to open it instead (A4 F18).
function LiveFrame({ title }: { title: string }) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState(false);
  const [late, setLate] = useState(() => typeof navigator !== "undefined" && navigator.onLine === false);
  useEffect(() => {
    if (loaded) return;
    const timer = window.setTimeout(() => setLate(true), 6_000);
    return () => window.clearTimeout(timer);
  }, [loaded]);
  return (
    <div className={"explorer-live-box" + (loaded ? " loaded" : "")}>
      {!(late && !loaded) && (
        <iframe
          className="explorer-live-frame"
          src={`${EXPLORER_SITE}/live?embed=1`}
          title={title}
          loading="lazy"
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin"
          onLoad={() => setLoaded(true)}
          // The wallet page can be cross-origin isolated (its browser engine needs
          // threads). explorer.zkas.info/live answers with Cross-Origin-Embedder-Policy:
          // require-corp and Cross-Origin-Resource-Policy: cross-origin (checked 5 Dec),
          // so it embeds in every browser; `credentialless` stays for Chrome/Edge as a
          // second way in should those headers ever regress. The page takes no ?lang=
          // (English only as of 5 Dec), so none is passed.
          {...({ credentialless: "" } as Record<string, string>)}
        />
      )}
      {late && !loaded && (
        <div className="explorer-live-down" role="status">
          <p>{t("liveView.down")}</p>
          <a href={`${EXPLORER_SITE}/live`} target="_blank" rel="noreferrer">{t("dashboardView.openExplorer")}</a>
        </div>
      )}
    </div>
  );
}
