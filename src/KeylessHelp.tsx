// What a wallet with no spending key on this phone is told, and the ways back.
//
// Shown in place of the backup form when the device holds no key for the wallet on screen
// (DeviceSeedBackup). The wallet's balance still shows, because the wallet service watches it
// with its viewing key, which cannot spend; the spending key never left the phone, so only
// something the owner has can bring it back: the recovery phrase or 64-character key, a backup
// file, or (Android) an older copy still in this app's own storage (lib/keyrecovery.ts). Below
// the options, the read-only "Key check" (lib/keycheck.ts): states and counts only, never a key.

import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { loadStatusCache } from "./api";
import { activeToken, listWallets } from "./wallets";
import { keyForWallet, persistSeedFor, bindResolvedKey, isSecretShaped } from "./lib/deviceseed";
import { searchPhoneForLostKeys, phoneSearchAvailable } from "./lib/keyrecovery";
import { keyCheck, noteSearch, type KeyCheck } from "./lib/keycheck";
import { withProtected, PinCancelled } from "./pinpolicy";

/** Fired whenever a wallet key was filed again (heal, phone search, typed key): screens re-read. */
export const KEYS_CHANGED = "wallet-keys-changed";
export function announceKeysChanged(): void {
  try {
    window.dispatchEvent(new CustomEvent(KEYS_CHANGED));
  } catch {
    /* no window (tests) */
  }
}

export function KeyCheckPanel() {
  const { t } = useTranslation();
  const [report, setReport] = useState<KeyCheck | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => void keyCheck().then((r) => alive && setReport(r)).catch(() => undefined);
    load();
    window.addEventListener(KEYS_CHANGED, load);
    return () => {
      alive = false;
      window.removeEventListener(KEYS_CHANGED, load);
    };
  }, []);
  if (!report) return null;
  const v = (s: string | number | boolean | null) => <code translate="no">{s === null ? "-" : String(s)}</code>;
  return (
    <details className="keycheck" style={{ marginTop: 12 }}>
      <summary>{t("keylessHelp.checkTitle")}</summary>
      <p className="muted small">{t("keylessHelp.checkIntro")}</p>
      <div className="small" data-testid="keycheck">
        <div>
          {t("keylessHelp.checkLock")} {v(report.lock)} · {t("keylessHelp.checkPhrase")} {v(report.phrase)} · {t("keylessHelp.checkStrays")} {v(report.strays)}
        </div>
        {report.rows.map((r, i) => (
          <div key={i} style={{ marginTop: 8 }}>
            <b>{r.label}</b>
            {r.active ? " *" : ""} {v(r.address)}
            <div>
              {t("keylessHelp.checkOrigin")} {v(r.origin)}
              {r.account !== null ? <> {v(r.account)}</> : null} · {t("keylessHelp.checkSlot")} {v(r.slot)}
              {r.sealed ? <> {v("sealed")}</> : null}
            </div>
            <div>
              {t("keylessHelp.checkPhraseRow")} {v(r.phrase)}
              {r.phraseAccount !== null ? <> {v(r.phraseAccount)}</> : null} · {t("keylessHelp.checkStraysRow")} {v(r.straysOwning)}
            </div>
          </div>
        ))}
        <div style={{ marginTop: 8 }}>
          {t("keylessHelp.checkHeal")} {v(report.heal)}
        </div>
        <div>
          {t("keylessHelp.checkSearch")} {v(report.search)}
        </div>
      </div>
    </details>
  );
}

export function KeylessHelp({ backupRestore, onKeyBack }: { backupRestore: (back: () => void) => ReactNode; onKeyBack: () => void }) {
  const { t } = useTranslation();
  const [way, setWay] = useState<"" | "enter" | "file">("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const applyEntered = async () => {
    setMsg(null);
    const token = activeToken();
    const address = loadStatusCache()?.address || listWallets().find((w) => w.token === token)?.address;
    const s = secret.trim();
    if (!address || !token) return setMsg({ ok: false, text: t("keylessHelp.storeFailed") });
    if (!isSecretShaped(s)) return setMsg({ ok: false, text: t("keylessHelp.enterInvalid") });
    setBusy(true);
    try {
      // With "Require PIN for payments and keys" on, the seeds (and the lock secret that seals a new
      // one) are open only inside a typed PIN: storing a key outside it would leave it in the clear.
      await withProtected("wallet", async () => {
        let r: { keyHex: string; account: number | null } | null = null;
        try {
          r = await keyForWallet(s, address);
        } catch {
          r = null;
        }
        if (!r) return setMsg({ ok: false, text: t("keylessHelp.enterWrong") });
        if (!(await persistSeedFor(r.keyHex, token))) return setMsg({ ok: false, text: t("keylessHelp.storeFailed") });
        await bindResolvedKey(token, s, r).catch(() => undefined);
        setSecret("");
        announceKeysChanged();
        onKeyBack();
      });
    } catch (e) {
      if (!(e instanceof PinCancelled)) setMsg({ ok: false, text: t("keylessHelp.storeFailed") });
    } finally {
      setBusy(false);
    }
  };

  const search = async () => {
    setMsg(null);
    setBusy(true);
    try {
      // Inside a typed PIN when "Require PIN for payments and keys" is on: sealed copies open, and a
      // found key is filed sealed.
      const r = await withProtected("wallet", () => searchPhoneForLostKeys());
      noteSearch(r.outcome, r.recovered.length, r.stillMissing);
      announceKeysChanged();
      const token = activeToken();
      if (r.outcome === "recovered" && token && r.recovered.includes(token)) {
        onKeyBack();
        return;
      }
      setMsg({
        ok: r.outcome === "recovered",
        text:
          r.outcome === "locked"
            ? t("keylessHelp.searchLocked")
            : r.outcome === "recovered"
              ? t("keylessHelp.searchOther", { count: r.recovered.length })
              : t("keylessHelp.searchNone"),
      });
    } catch (e) {
      if (!(e instanceof PinCancelled)) setMsg({ ok: false, text: t("keylessHelp.searchNone") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="keyless">
      <p className="muted small" style={{ marginTop: 0 }}>
        {t("keylessHelp.intro")}
      </p>
      {msg && <div className={"msg " + (msg.ok ? "ok" : "err")}>{msg.text}</div>}
      {way === "enter" ? (
        <>
          <label htmlFor="keyless-secret">{t("keylessHelp.enterLabel")}</label>
          <textarea
            id="keyless-secret"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            rows={3}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={t("keylessHelp.enterPlaceholder")}
          />
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <button className="btn ghost" onClick={() => { setWay(""); setSecret(""); }} disabled={busy}>
              {t("keylessHelp.back")}
            </button>
            <button className="btn" onClick={() => void applyEntered()} disabled={busy || !secret.trim()}>
              {busy ? <span className="spin" /> : t("keylessHelp.enterButton")}
            </button>
          </div>
        </>
      ) : way === "file" ? (
        backupRestore(() => setWay(""))
      ) : (
        <div className="col" style={{ gap: 8, display: "flex", flexDirection: "column" }}>
          <button className="btn" onClick={() => setWay("enter")}>
            {t("keylessHelp.wayEnter")}
          </button>
          <button className="btn ghost" onClick={() => setWay("file")}>
            {t("keylessHelp.wayFile")}
          </button>
          {phoneSearchAvailable() && (
            <>
              <button className="btn ghost" onClick={() => void search()} disabled={busy}>
                {busy ? <span className="spin" /> : t("keylessHelp.waySearch")}
              </button>
              <p className="muted small" style={{ margin: 0 }}>
                {t("keylessHelp.searchExplain")}
              </p>
            </>
          )}
        </div>
      )}
      <KeyCheckPanel />
    </div>
  );
}
