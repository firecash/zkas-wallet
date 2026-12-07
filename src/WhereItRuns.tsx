// "Where your wallet runs": the one screen for the one choice (A2 section 3.2).
//
// Three cards (on this device, the ZKas wallet service, my own server) and a Tor switch on top.
// Used by Settings, by the status line's "Where it runs" row, by the welcome screen's "Change"
// and by first run on Android and desktop. Every card moves the wallet through
// `switchRunMode` (runmode.ts), which carries the scan and puts every key back on failure.
//
// First run (`firstRun`): nothing is sent before Continue (owner, 21 Aug). The preselected card
// is the platform's recommendation; Continue applies it.

import { useEffect, useState, type ReactNode } from "react";
import { failureText } from "./lib/failure";
import { formatDate } from "./i18n";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight, Copy, Trash2 } from "lucide-react";
import { isNative } from "./api";
import { isDesktop, initDesktop, type DesktopConfig } from "./desktop";
import { embeddedAvailable } from "./embedded";
import { browserEngineAvailable } from "./webengine";
import { clearnetAllowed } from "./lib/privacy";
import { safariMayEraseStorage } from "./lib/iosweb";
import { ONION_WALLETD_URL } from "./lib/relay";
import { showAccessTokenField } from "./lib/accesstoken";
import { walletNodeProfiles, walletdProfiles, type EndpointProfile } from "./connection-profiles";
import { OrbotHelp } from "./OrbotHelp";
import { Sheet } from "./components/Sheet";
import { parsePairingUri } from "./pairing";
import { endMoving, movingState, onMovingChange, runMode, switchRunMode, SwitchFailed, type Moving, type RunTarget, type Where } from "./runmode";

/** The words for one place, per platform. Shared by the chip, the Settings summary and the cards. */
export function placeLabel(t: (k: string) => string, where: Where, tor = false): string {
  const base =
    where === "device"
      ? isDesktop()
        ? t("whereRuns.deviceDesktop")
        : embeddedAvailable()
          ? t("whereRuns.devicePhone")
          : t("whereRuns.deviceBrowser")
      : where === "service"
        ? t("whereRuns.service")
        : t("whereRuns.own");
  return tor ? `${base} · Tor` : base;
}

/** "Move your wallet to this browser?": one whole sentence per place, so every language can
 *  build it grammatically (a place name dropped into one sentence read "Move your wallet to In
 *  this browser?"). */
export function moveTitle(t: (k: string) => string, where: Where): string {
  if (where === "service") return t("whereRuns.moveToService");
  if (where === "own") return t("whereRuns.moveToOwn");
  return isDesktop() ? t("whereRuns.moveToComputer") : embeddedAvailable() ? t("whereRuns.moveToPhone") : t("whereRuns.moveToBrowser");
}

/** The web wallet's own onion address (the site, not its /daemon). */
export const WALLET_ONION_SITE = ONION_WALLETD_URL.replace(/\/daemon\/?$/, "/");

type Pending = { target: RunTarget; title: string; body: string } | null;

export function WhereItRuns({
  firstRun = false,
  confirm = true,
  onDone,
  scanner,
  advanced,
  background,
  titled = true,
}: {
  firstRun?: boolean;
  /** Show its own heading. Off on the Settings page, whose header already names it: the page
   *  read "Where it runs" then "Where your wallet runs". */
  titled?: boolean;
  /** Ask "Move your wallet to …?" before a switch (not before a wallet exists). */
  confirm?: boolean;
  /** First run: called once the choice is applied. Elsewhere: after a switch that needs no reload. */
  onDone?: () => void;
  /** Opens the QR scanner for a pairing code; the screen hands it the scanned text. */
  scanner?: (onResult: (text: string) => void, onClose: () => void) => ReactNode;
  /** The footer "Advanced" link (Settings passes its own page). */
  advanced?: () => void;
  /** Android: "Stay up to date in the background", rendered by the host. */
  background?: ReactNode;
}) {
  const { t } = useTranslation();
  const desktop = isDesktop();
  const android = !desktop && embeddedAvailable();
  const web = !desktop && !android;
  const [cfg, setCfg] = useState<DesktopConfig | null>(null);
  useEffect(() => {
    if (desktop) void initDesktop().then(setCfg).catch(() => undefined);
  }, [desktop]);
  const mode = runMode(desktop ? cfg : null);
  // First run preselects the platform's recommendation (A2 3.2): this phone, this computer, or
  // on the web the ZKas service. Nothing is applied before Continue.
  const [choice, setChoice] = useState<Where>(() => (firstRun ? (web ? "service" : "device") : mode.where));
  const [torOn, setTorOn] = useState<boolean>(() => (firstRun ? false : mode.tor));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [needTor, setNeedTor] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  const [desktopTorAsk, setDesktopTorAsk] = useState(false);
  const [showOwn, setShowOwn] = useState(false);
  const [addr, setAddr] = useState("");
  const [bearer, setBearer] = useState("");
  const [askToken, setAskToken] = useState(showAccessTokenField());
  const [scanning, setScanning] = useState(false);
  const [profiles, setProfiles] = useState<EndpointProfile[]>(() => (desktop ? walletNodeProfiles.load() : walletdProfiles.load()));

  const deviceOk = desktop || android || browserEngineAvailable();
  // Web card A under Tor Browser: shown, disabled, with the reason (never vanishing).
  const deviceBlocked = web && !browserEngineAvailable() && !clearnetAllowed();
  const current = firstRun ? null : mode.where;
  const nowLabel = placeLabel(t, mode.where, mode.tor);

  const run = async (target: RunTarget) => {
    setBusy(true);
    setErr("");
    setNeedTor(false);
    try {
      const r = await switchRunMode(target, { timeoutMessage: t("whereRuns.timedOut"), firstRun });
      if (r.reload) {
        location.reload();
        return;
      }
      if (desktop) setCfg(await initDesktop().catch(() => cfg));
      setBusy(false);
      onDone?.();
    } catch (e) {
      setBusy(false);
      if (e instanceof SwitchFailed && e.needTor) {
        setNeedTor(true);
        return;
      }
      setErr(firstRun ? failureText(e) : t("whereRuns.couldNotStart", { previous: nowLabel }) + " " + failureText(e));
    }
  };

  const pick = (where: Where) => {
    if (busy) return;
    setErr("");
    if (where === "own") {
      setChoice("own");
      setShowOwn(true);
      return;
    }
    if (firstRun) {
      setChoice(where);
      setShowOwn(false);
      return;
    }
    if (where === current) return;
    const target: RunTarget = where === "device" ? { where: "device", tor: android ? torOn : undefined } : { where: "service", tor: desktop || android ? torOn : false };
    if (!confirm) {
      void run(target);
      return;
    }
    setPending({ target, title: moveTitle(t, where), body: where === "device" ? t("whereRuns.deviceShares") : t("whereRuns.serviceShares") });
  };

  const connectOwn = (raw: string, token: string, name?: string) => {
    const entered = raw.trim();
    if (!entered) {
      setErr(t("whereRuns.enterAddress"));
      return;
    }
    const target: RunTarget = { where: "own", address: entered, bearer: token, name: name ?? hostOf(entered) };
    // Moving a wallet that exists away from where it runs asks first, as the other two places do.
    if (confirm && !firstRun && current !== "own") {
      setPending({ target, title: moveTitle(t, "own"), body: t("whereRuns.ownShares") });
      return;
    }
    void run(target);
  };

  const toggleTor = (on: boolean) => {
    if (busy) return;
    setErr("");
    if (firstRun) {
      setTorOn(on);
      return;
    }
    if (desktop) {
      // The engine on this computer has no Tor route: say so and offer the move, never move silently.
      if (on && mode.where !== "service") {
        setDesktopTorAsk(true);
        return;
      }
      void run({ where: "service", tor: on });
      return;
    }
    if (mode.where === "device") void run({ where: "device", tor: on });
    else if (mode.where === "service") void run({ where: "service", tor: on });
  };

  const cont = () => {
    if (choice === "own") {
      connectOwn(addr, bearer);
      return;
    }
    void run(choice === "device" ? { where: "device", tor: android ? torOn : undefined } : { where: "service", tor: (desktop || android) && torOn });
  };

  const card = (where: Where, title: string, shares: string, cost: string, extra?: ReactNode, disabled?: string) => {
    const selected = firstRun ? choice === where : current === where;
    return (
      <div className={"where-card" + (selected ? " on" : "") + (disabled ? " off" : "")}>
        <button type="button" role="radio" aria-checked={selected} className="where-card-main" disabled={busy || !!disabled} onClick={() => pick(where)}>
          <span className="where-radio" aria-hidden="true">{selected ? <Check size={14} strokeWidth={3} /> : null}</span>
          <span className="where-text">
            <b>{title}</b>
            <small>{shares}</small>
            <small className="where-cost">{disabled ?? cost}</small>
          </span>
          {!firstRun && current === where && <span className="where-inuse">{t("whereRuns.inUse")}</span>}
        </button>
        {extra}
      </div>
    );
  };

  const ownForm = (choice === "own" && showOwn) || (!firstRun && current === "own") ? (
    <div className="where-own">
      {desktop ? (
        <>
          <button type="button" className={"where-own-row" + (cfg?.mode === "local" ? " on" : "")} disabled={busy} onClick={() => {
            if (!cfg?.node_running) {
              location.hash = "#/node";
              return;
            }
            void run({ where: "own", address: "", desktopMode: "local" });
          }}>
            <span>{t("whereRuns.thisComputerNode")}</span>
            {cfg?.mode === "local" ? <span className="where-inuse">{t("whereRuns.inUse")}</span> : <ChevronRight className="dir-icon" size={18} aria-hidden="true" />}
          </button>
        </>
      ) : (
        scanner && (
          <button type="button" className="btn ghost small" disabled={busy} onClick={() => setScanning(true)}>
            {t("whereRuns.scanPairing")}
          </button>
        )
      )}
      {profiles.map((p) => {
        const active = !firstRun && current === "own" && (desktop ? cfg?.mode === "custom" && cfg?.node_addr?.toLowerCase() === p.address.toLowerCase() : sameAddr(p.address));
        return (
          <div key={p.id} className={"where-own-row saved" + (active ? " on" : "")}>
            <button type="button" disabled={busy || active} onClick={() => (desktop ? void run({ where: "own", address: p.address, desktopMode: "custom" }) : void run({ where: "own", address: p.address, bearer: p.bearer ?? "" }))}>
              <span><b>{p.name}</b><small className="mono">{p.address}</small></span>
              {active && <span className="where-inuse">{t("whereRuns.inUse")}</span>}
            </button>
            <button
              type="button"
              className="where-remove"
              aria-label={t("whereRuns.removeAria", { name: p.name })}
              disabled={busy || active}
              onClick={() => {
                (desktop ? walletNodeProfiles : walletdProfiles).remove(p.id);
                setProfiles(desktop ? walletNodeProfiles.load() : walletdProfiles.load());
              }}
            >
              <Trash2 size={16} aria-hidden="true" />
            </button>
          </div>
        );
      })}
      <label htmlFor="where-own-addr" className="where-label">{desktop ? t("whereRuns.nodeAddress") : t("whereRuns.serverAddress")}</label>
      <input
        id="where-own-addr"
        className="mono"
        value={addr}
        onChange={(e) => setAddr(e.target.value)}
        placeholder={desktop ? "203.0.113.5:16110" : isNative() ? "192.168.1.20:8501" : "https://wallet.example.com"}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        disabled={busy}
      />
      {!desktop && askToken && (
        <input type="password" className="mono" value={bearer} onChange={(e) => setBearer(e.target.value)} placeholder={t("whereRuns.accessToken")} autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={busy} />
      )}
      {!desktop && !askToken && (
        <button type="button" className="linkbtn" onClick={() => setAskToken(true)}>{t("whereRuns.addToken")}</button>
      )}
      {!firstRun && (
        <button type="button" className="btn small" disabled={busy || !addr.trim()} onClick={() => (desktop ? void run({ where: "own", address: addr.trim(), desktopMode: "custom", name: hostOf(addr) }) : connectOwn(addr, bearer))}>
          {busy ? t("whereRuns.connecting") : t("whereRuns.connect")}
        </button>
      )}
    </div>
  ) : null;

  const deviceCost = desktop ? t("whereRuns.deviceCostDesktop") : android ? t("whereRuns.deviceCostPhone") : t("whereRuns.deviceCostBrowser");
  const torHelp = android ? t("whereRuns.torHelpPhone") : desktop ? t("whereRuns.torHelpDesktop") : t("whereRuns.torHelpWeb");
  const torShown = firstRun ? torOn : mode.tor;

  return (
    <div className="where">
      {titled && <h2 className="where-title">{t("whereRuns.title")}</h2>}
      <p className="where-intro">{t("whereRuns.keysStay")}</p>
      <div className="where-cards" role="radiogroup" aria-label={t("whereRuns.title")}>
        {(deviceOk || deviceBlocked) &&
          card("device", placeLabel(t, "device"), t("whereRuns.deviceShares"), deviceCost, web && safariMayEraseStorage() ? <p className="where-warn">{t("whereRuns.safariErase")}</p> : undefined, deviceBlocked ? t("whereRuns.notInTorBrowser") : undefined)}
        {card("service", t("whereRuns.service"), t("whereRuns.serviceShares"), t("whereRuns.serviceCost"))}
        {card("own", t("whereRuns.own"), t("whereRuns.ownShares"), t("whereRuns.ownCost"), ownForm)}
      </div>

      <div className="where-tor">
        {web ? (
          <div className="where-tor-web">
            <b>{t("whereRuns.torTitle")}</b>
            <small>{mode.tor ? t("whereRuns.inUse") : t("whereRuns.torHelpWeb")}</small>
            {!mode.tor && (
              <button type="button" className="linkbtn" onClick={() => void navigator.clipboard?.writeText(WALLET_ONION_SITE).catch(() => undefined)}>
                <Copy size={14} aria-hidden="true" /> {t("whereRuns.copyOnion")}
              </button>
            )}
          </div>
        ) : (
          <label className="where-switch">
            <span>
              <b>{t("whereRuns.torTitle")}</b>
              <small>{torHelp}</small>
            </span>
            <input type="checkbox" role="switch" checked={torShown} disabled={busy || (!firstRun && mode.where === "own") || (firstRun && choice === "own")} onChange={(e) => toggleTor(e.target.checked)} />
          </label>
        )}
        {torShown && <p className="where-torcost">{t("whereRuns.torCost")}</p>}
      </div>

      {background}

      {needTor && <OrbotHelp />}
      {err && <div className="msg err" role="alert">{err}</div>}
      {busy && !firstRun && <p className="muted small" role="status"><span className="spin sm" aria-hidden="true" /> {t("whereRuns.moving")}</p>}

      {firstRun ? (
        <button type="button" className="btn where-continue" disabled={busy || (choice === "own" && !addr.trim())} onClick={cont}>
          {busy ? t("whereRuns.connecting") : t("whereRuns.continue")}
        </button>
      ) : null}
      {advanced && (
        <button type="button" className="linkbtn where-advanced" onClick={advanced}>
          {t("whereRuns.advanced")}
        </button>
      )}

      {pending && (
        <Sheet onClose={() => setPending(null)} label={pending.title} workspace={false}>
          <h2 className="sheet-title">{pending.title}</h2>
          <p className="where-confirm-body">{pending.body}</p>
          <div className="where-confirm-actions">
            <button type="button" className="btn" disabled={busy} onClick={() => { const p = pending; setPending(null); void run(p.target); }}>
              {t("whereRuns.move")}
            </button>
            <button type="button" className="btn ghost" onClick={() => setPending(null)}>{t("whereRuns.cancel")}</button>
          </div>
        </Sheet>
      )}
      {desktopTorAsk && (
        <Sheet onClose={() => setDesktopTorAsk(false)} label={t("whereRuns.torDesktopAsk")} workspace={false}>
          <p className="where-confirm-body">{t("whereRuns.torDesktopAsk")}</p>
          <div className="where-confirm-actions">
            <button type="button" className="btn" onClick={() => { setDesktopTorAsk(false); void run({ where: "service", tor: true }); }}>{t("whereRuns.switch")}</button>
            <button type="button" className="btn ghost" onClick={() => setDesktopTorAsk(false)}>{t("whereRuns.cancel")}</button>
          </div>
        </Sheet>
      )}
      {scanning && scanner?.(
        (text) => {
          setScanning(false);
          if (!parsePairingUri(text)) {
            setErr(t("whereRuns.notPairingCode"));
            return;
          }
          connectOwn(text, "", t("whereRuns.own"));
        },
        () => setScanning(false),
      )}
    </div>
  );
}

function hostOf(entered: string): string {
  return entered.replace(/^https?:\/\//, "").split(/[/?]/)[0] || entered;
}

function sameAddr(address: string): boolean {
  try {
    const base = (localStorage.getItem("walletd_base") || "").replace(/\/$/, "").toLowerCase();
    return base === address.replace(/\/$/, "").toLowerCase();
  } catch {
    return false;
  }
}

/// "Moving your wallet": the switch's progress, after the reload it needs, over the wallet. Three
/// steps and one end line; never a 0% bar. Shown until its owner closes it.
export function MovingSheet({ hasWallet, synced, scanned, tip, fromDate }: { hasWallet: boolean; synced: boolean; scanned: number; tip: number; fromDate: string | null }) {
  const { t } = useTranslation();
  const [m, setM] = useState<Moving | null>(() => movingState());
  useEffect(() => onMovingChange(() => setM(movingState())), []);
  if (!m) return null;
  const started = hasWallet;
  const place = placeLabel(t, m.to, m.tor);
  // One block a second: the distance still to read, as the day it reaches back to.
  const from = fromDate ?? formatDate(new Date(Date.now() - Math.max(0, tip - scanned) * 1000), { dateStyle: "medium" });
  const end = !started ? null : synced ? t("moving.doneUpToDate") : t("moving.doneCatchingUp", { date: from });
  const step = (n: number, label: string, done: boolean, active: boolean) => (
    <li className={"moving-step" + (done ? " done" : active ? " now" : "")}>
      <span className="moving-num" aria-hidden="true">{done ? <Check size={14} strokeWidth={3} /> : n}</span>
      <span>{label}</span>
      <span className="moving-state">{done ? t("moving.stepDone") : active ? <span className="spin sm" aria-hidden="true" /> : null}</span>
    </li>
  );
  return (
    <Sheet onClose={endMoving} label={t("moving.title")} workspace={false}>
      <h2 className="sheet-title">{t("moving.title")}</h2>
      <ol className="moving-steps">
        {/* A wallet that was somewhere but whose scan could not be carried says so: step 3 then
            reads the network again from its start date, and "Saving your place" ticked would be
            the one line on this sheet that is not true. */}
        {step(1, m.address && !m.carried ? t("moving.savingNone") : t("moving.saving"), true, false)}
        {step(2, t("moving.starting", { place }), started, !started)}
        {step(3, t("moving.pickingUp"), started && synced, started && !synced)}
      </ol>
      <p className="moving-end" role="status">{end ?? t("moving.keepUsing")}</p>
      <button type="button" className="btn" onClick={endMoving}>{t("moving.ok")}</button>
    </Sheet>
  );
}
