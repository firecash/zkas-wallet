// The one notice line above the balance.
//
// There used to be five: the browser-wallet note, the guessed-language bar, Safari's 7-day
// erase warning, the Home Screen note and the desktop update. Each was a full card, several
// could show at once, and on a phone they pushed Receive and Send below the fold. Now the
// most useful one shows, as one calm line, and each can be dismissed (the language one by
// keeping the language, as before).
import { useEffect, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { checkForDesktopUpdate, isDesktop, type DesktopUpdate } from "./desktop";
import { isNative } from "./api";
import { browserModeChosen } from "./webengine";
import { iosStandalone, isIosBrowser, safariMayEraseStorage } from "./lib/iosweb";
import { currentLanguage, hasChosenLanguage, languageName, setLanguage } from "./i18n";
import { APP_VERSION } from "./version";
import { WALLET_DOWNLOAD } from "./lib/sitelinks";

const KEY = "notice_dismissed_";
// Safari's erase rule is a real risk to the wallet, so a dismissal of that one lasts a week
// (the same period Safari counts), not forever. The others are information: once is enough.
const SAFARI_AGAIN_MS = 7 * 86_400_000;

function dismissedAt(id: string): number {
  try {
    return Number(localStorage.getItem(KEY + id) || 0);
  } catch {
    return 0;
  }
}

function remember(id: string, value = String(Date.now())) {
  try {
    localStorage.setItem(KEY + id, value);
  } catch {
    /* a per-device convenience: without storage the line simply comes back */
  }
}

type Notice = { id: string; body: ReactNode; onDismiss?: () => void };

export function TopNotice({ hasWallet, statusKnown }: { hasWallet: boolean; statusKnown: boolean }) {
  const { t } = useTranslation();
  const [, bump] = useState(0);
  const [update, setUpdate] = useState<DesktopUpdate | null>(null);
  // The old iPhone note kept its own key; honour a dismissal made before this line existed.
  const iosLegacy = (() => {
    try {
      return localStorage.getItem("ios_install_notice_dismissed") === "1";
    } catch {
      return false;
    }
  })();
  useEffect(() => {
    if (!isDesktop()) return;
    let live = true;
    void checkForDesktopUpdate(APP_VERSION).then((u) => { if (live) setUpdate(u); });
    return () => { live = false; };
  }, []);

  const web = !isDesktop() && !isNative();
  const lang = currentLanguage();
  const candidates: (Notice | null)[] = [
    // A newer desktop release: the app has no updater, so this is the only way to hear of it.
    update && (() => {
      try { return localStorage.getItem("desktop_update_dismissed") !== update.version; } catch { return true; }
    })()
      ? {
          id: "desktop-update",
          body: (
            <>
              {t("desktopUpdateNotice.available", { version: update.version, current: APP_VERSION })}{" "}
              <a href={update.url} target="_blank" rel="noreferrer">{t("desktopUpdateNotice.download")}</a>
            </>
          ),
          onDismiss: () => { try { localStorage.setItem("desktop_update_dismissed", update.version); } catch { /* best effort */ } },
        }
      : null,
    // The language was guessed from the device: say so once.
    lang !== "en" && !hasChosenLanguage()
      ? { id: "language", body: t("languagePicker.autoNotice", { name: languageName(lang) }), onDismiss: () => void setLanguage(lang) }
      : null,
    // Run in this browser, in Safari: the wallet itself can be erased.
    web && hasWallet && browserModeChosen() && safariMayEraseStorage() && Date.now() - dismissedAt("safari-erase") > SAFARI_AGAIN_MS
      ? { id: "safari-erase", body: t("safariEraseNotice.text") }
      : null,
    // iPhone: the Home Screen copy has its own storage. Said on both sides of the move.
    web && statusKnown && isIosBrowser() && iosStandalone() !== hasWallet && !iosLegacy && !dismissedAt("ios-install")
      ? { id: "ios-install", body: iosStandalone() ? t("iosInstallNotice.installedCopy") : t("iosInstallNotice.beforeInstall") }
      : null,
    // The browser: one recommendation, the app.
    web && !dismissedAt("browser-wallet")
      ? {
          id: "browser-wallet",
          body: <Trans i18nKey="hostedNotice.browserWallet" components={{ b: <b />, a: <a href={WALLET_DOWNLOAD} target="_blank" rel="noreferrer" /> }} />,
        }
      : null,
  ];
  const notice = candidates.find((n): n is Notice => !!n);
  if (!notice) return null;
  const dismiss = () => {
    notice.onDismiss?.();
    remember(notice.id);
    bump((n) => n + 1);
  };
  return (
    <div className="topnotice" role="note" data-notice={notice.id}>
      <span className="topnotice-text">{notice.body}</span>
      <button type="button" className="topnotice-x" onClick={dismiss} aria-label={t("topNotice.dismiss")} title={t("topNotice.dismiss")}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
