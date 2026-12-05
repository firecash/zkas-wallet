// Settings -> App lock -> "Require PIN for payments and keys" (see applock.ts and pinpolicy.ts).
//
// Off by default, offered only with an app lock and never on a watch-only device (it holds no
// seed to protect). Every change here, turning it on included, needs the TYPED PIN: the
// setting decides what a fingerprint can do, so a fingerprint must not be able to change it.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { disableViewPolicy, enableViewPolicy, isLockEnabled, setViewPolicy, type ViewPolicy } from "./applock";
import { biometricOpensViewOnly, enableBiometricUnlock, isBiometricConfigured } from "./biometric";
import { currentPolicy, endTypedUse, pinPolicyOn, GRACE_CHOICES } from "./pinpolicy";
import { TypedLockGate } from "./TypedLockGate";
import { isWatchOnly } from "./lib/watchonly";
import { decimalMarkFor, parseAmountText, amountForField } from "./lib/utils";
import { failureText } from "./lib/failure";
import i18n from "./i18n";

/** A ZKAS amount typed in a field, as sompi; null when it is not a clean positive amount. */
export function zkasFieldToSompi(raw: string, decMark?: "." | ","): bigint | null {
  const r = parseAmountText(raw, decMark);
  if (r.kind !== "ok") return null;
  const [whole, frac = ""] = r.value.split(".");
  const sompi = BigInt(whole || "0") * 100_000_000n + BigInt((frac + "00000000").slice(0, 8));
  return sompi > 0n ? sompi : null;
}

/** Sompi as a plain ZKAS decimal ("1.5"), for a field. */
export function sompiToZkasText(sompi: string | undefined): string {
  if (!sompi || !/^\d+$/.test(sompi)) return "";
  const v = BigInt(sompi);
  const frac = (v % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${v / 100_000_000n}${frac ? "." + frac : ""}`;
}

type Pending = "enable" | "save" | "disable" | null;

export function PinPaymentsSetting() {
  const { t } = useTranslation();
  const decMark = decimalMarkFor(i18n.language);
  const [on, setOn] = useState(pinPolicyOn());
  const saved = currentPolicy();
  const [grace, setGrace] = useState<number>(saved.graceMin || 0);
  const [allow, setAllow] = useState(!!saved.allowUnderSompi);
  const [under, setUnder] = useState(amountForField(sompiToZkasText(saved.allowUnderSompi), decMark));
  const [day, setDay] = useState(amountForField(sompiToZkasText(saved.allowDaySompi), decMark));
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  if (!isLockEnabled() || isWatchOnly()) return null;

  const underSompi = allow ? zkasFieldToSompi(under, decMark) : null;
  const daySompi = allow ? zkasFieldToSompi(day, decMark) : null;
  const allowBad = allow && (underSompi === null || daySompi === null);
  const draft = (): ViewPolicy =>
    allow && underSompi !== null && daySompi !== null
      ? { graceMin: grace, allowUnderSompi: underSompi.toString(), allowDaySompi: daySompi.toString() }
      : { graceMin: grace };
  const changed =
    grace !== (saved.graceMin || 0) ||
    allow !== !!saved.allowUnderSompi ||
    (allow && (underSompi?.toString() !== saved.allowUnderSompi || daySompi?.toString() !== saved.allowDaySompi));

  const apply = async (secret: string) => {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      if (pending === "enable") {
        const viewKey = await enableViewPolicy(secret, draft());
        if (viewKey === null) throw new Error(t("pinPolicy.failed"));
        // The fingerprint moves from the PIN to the view key: from now on it opens a view-only
        // session. A cancelled prompt turns fingerprint unlock off (it would still hold the PIN).
        // The view key just made is handed over, so the PIN typed at the gate is checked once.
        if (isBiometricConfigured() && !biometricOpensViewOnly()) {
          setMsg((await enableBiometricUnlock(secret, { viewKey })) ? t("pinPolicy.onFingerprint") : t("pinPolicy.onFingerprintOff"));
        } else {
          setMsg(t("pinPolicy.onDone"));
        }
        setOn(true);
      } else if (pending === "save") {
        if (!(await setViewPolicy(secret, draft()))) throw new Error(t("pinPolicy.failed"));
        setMsg(t("pinPolicy.saved"));
      } else if (pending === "disable") {
        if (!(await disableViewPolicy(secret))) throw new Error(t("pinPolicy.failed"));
        // Back to the fingerprint opening everything, as before the setting: re-link it to the PIN.
        if (isBiometricConfigured() && biometricOpensViewOnly()) await enableBiometricUnlock(secret);
        setOn(false);
        setGrace(0);
        setAllow(false);
        setMsg(t("pinPolicy.offDone"));
      }
    } catch (e) {
      setErr(failureText(e));
    } finally {
      // The PIN typed here was for this setting, not for a payment: the seeds go now.
      endTypedUse();
      setPending(null);
      setBusy(false);
    }
  };

  const graceLabel = (m: number) => (m === 0 ? t("pinPolicy.graceEvery") : m === 1 ? t("pinPolicy.grace1") : t("pinPolicy.grace5"));

  return (
    <div className="pin-policy" style={{ margin: "10px 0", paddingTop: 10, borderTop: "1px solid var(--border)" }}>
      <h3 style={{ margin: "0 0 4px", fontSize: 15 }}>{t("pinPolicy.title")}</h3>
      <p className="muted small" style={{ marginTop: 0 }}>{t("pinPolicy.explain")}</p>
      {!on && !pending && (
        <>
          <p className="muted small">{t("pinPolicy.offIntro")}</p>
          <button className="btn small" onClick={() => { setMsg(""); setPending("enable"); }}>
            {t("pinPolicy.turnOn")}
          </button>
        </>
      )}
      {on && (
        <div className="stack" style={{ gap: 8 }}>
          <span className="small">{t("pinPolicy.graceLabel")}</span>
          <div className="segmented" role="group" aria-label={t("pinPolicy.graceLabel")}>
            {GRACE_CHOICES.map((m) => (
              <button key={m} type="button" className={grace === m ? "on" : ""} aria-pressed={grace === m} disabled={busy || !!pending} onClick={() => setGrace(m)}>
                {graceLabel(m)}
              </button>
            ))}
          </div>
          <label className="choice" style={{ margin: "6px 0 0", display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" checked={allow} disabled={busy || !!pending} onChange={(e) => setAllow(e.target.checked)} />
            <span className="small">{t("pinPolicy.allowLabel")}</span>
          </label>
          {allow && (
            <>
              <label htmlFor="pin-allow-under">{t("pinPolicy.allowUnder")}</label>
              <input id="pin-allow-under" inputMode="decimal" value={under} disabled={busy || !!pending} onChange={(e) => setUnder(e.target.value)} placeholder="1" />
              <label htmlFor="pin-allow-day">{t("pinPolicy.allowDay")}</label>
              <input id="pin-allow-day" inputMode="decimal" value={day} disabled={busy || !!pending} onChange={(e) => setDay(e.target.value)} placeholder="5" />
              {allowBad && (under.trim() || day.trim()) ? <div className="msg warn">{t("pinPolicy.allowBad")}</div> : null}
              <p className="muted small" style={{ margin: 0 }}>{t("pinPolicy.allowNote")}</p>
            </>
          )}
          {!pending && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="btn small" disabled={busy || !changed || allowBad} onClick={() => { setMsg(""); setPending("save"); }}>
                {t("pinPolicy.save")}
              </button>
              <button className="btn ghost small" disabled={busy} onClick={() => { setMsg(""); setPending("disable"); }}>
                {t("pinPolicy.turnOff")}
              </button>
            </div>
          )}
        </div>
      )}
      {pending && (
        <div style={{ marginTop: 10 }}>
          <TypedLockGate intro={t("pinPolicy.confirmIntro")} onVerified={(secret) => void apply(secret)} onCancel={() => setPending(null)} />
        </div>
      )}
      {busy && <div className="muted small"><span className="spin" /></div>}
      {msg && <div className="msg ok">{msg}</div>}
      {err && <div className="msg err">{err}</div>}
    </div>
  );
}
