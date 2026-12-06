// Small pieces of the Send sheet's result and waiting views.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, X } from "lucide-react";

/// The mark at the top of a result: a stamped check for a payment that went out, a cross in an
/// amber ring for one that did not. Amber, not red: nothing was lost.
export function ResultMark({ kind }: { kind: "ok" | "refused" | "unknown" }) {
  return (
    <div className={"result-mark " + kind} aria-hidden="true">
      <span className="result-ring" />
      {kind === "ok" ? <Check className="result-glyph" size={30} strokeWidth={2.4} /> : kind === "refused" ? <X className="result-glyph" size={28} strokeWidth={2.4} /> : <span className="result-glyph result-q">?</span>}
    </div>
  );
}

/// What a long wait says, in stages. A payment's request may run for up to five minutes before
/// the wallet gives up on it; the screen says so before that happens, not after.
export function SendWait({ startedAt, sending }: { startedAt: number; sending: boolean }) {
  const { t } = useTranslation();
  const [secs, setSecs] = useState(() => Math.max(0, Math.round((Date.now() - startedAt) / 1000)));
  useEffect(() => {
    const id = setInterval(() => setSecs(Math.max(0, Math.round((Date.now() - startedAt) / 1000))), 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  if (secs < 20) return <div className="send-wait" role="status" />;
  return (
    <div className="send-wait" role="status">
      {!sending && <p>{t("send.waitStill")}</p>}
      {secs >= 90 && <p>{t("send.waitLong")}</p>}
    </div>
  );
}
