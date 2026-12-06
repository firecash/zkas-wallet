// The app's own notices: a newer desktop release, the guessed language, Safari's 7-day erase
// rule, the Home Screen note. One shows at a time. With a wallet open they are candidates for
// the home screen's single notice line (App.tsx, HomeNotice), ranked there with the wallet's
// own; before a wallet exists the most useful one shows as a line on the welcome screen.
// "Browser wallet. Get the app." is no longer a notice: it told every web visitor, on every
// screen, that they were on the lesser product. Settings, About carries the link.
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { checkForDesktopUpdate, isDesktop, type DesktopUpdate } from "./desktop";
import { isNative } from "./api";
import { iosStandalone, isIosBrowser, safariMayEraseStorage } from "./lib/iosweb";
import { currentLanguage, hasChosenLanguage, languageName, setLanguage } from "./i18n";
import { APP_VERSION } from "./version";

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

export type AppNotice = { id: string; body: ReactNode; text: string; dismiss: () => void; href?: string; hrefLabel?: string; version?: string };

/** The app notices that apply right now, most important first. */
export function useAppNotices(hasWallet: boolean, statusKnown: boolean): AppNotice[] {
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
  const done = (id: string, extra?: () => void) => () => {
    extra?.();
    remember(id);
    bump((n) => n + 1);
  };
  const candidates: (AppNotice | null)[] = [
    // Safari may erase the site's storage, and with it the wallet's keys, in any mode.
    web && hasWallet && safariMayEraseStorage() && Date.now() - dismissedAt("safari-erase") > SAFARI_AGAIN_MS
      ? { id: "safari-erase", body: t("safariEraseNotice.short"), text: t("safariEraseNotice.short"), dismiss: done("safari-erase") }
      : null,
    // A newer desktop release: the app has no updater, so this is the only way to hear of it.
    update && (() => {
      try { return localStorage.getItem("desktop_update_dismissed") !== update.version; } catch { return true; }
    })()
      ? {
          id: "desktop-update",
          version: update.version,
          text: t("desktopUpdateNotice.available", { version: update.version, current: APP_VERSION }),
          href: update.url,
          hrefLabel: t("desktopUpdateNotice.download"),
          body: (
            <>
              {t("desktopUpdateNotice.available", { version: update.version, current: APP_VERSION })}{" "}
              <a href={update.url} target="_blank" rel="noreferrer">{t("desktopUpdateNotice.download")}</a>
            </>
          ),
          dismiss: done("desktop-update", () => { try { localStorage.setItem("desktop_update_dismissed", update.version); } catch { /* best effort */ } }),
        }
      : null,
    // The language was guessed from the device: say so once.
    lang !== "en" && !hasChosenLanguage()
      ? { id: "language", body: t("languagePicker.autoNotice", { name: languageName(lang) }), text: t("languagePicker.autoNotice", { name: languageName(lang) }), dismiss: done("language", () => void setLanguage(lang)) }
      : null,
    // iPhone: the Home Screen copy has its own storage. Said on both sides of the move.
    // Only the installed copy with no wallet yet (A2 3.5 #4). The tab's side of the move is the
    // Safari notice above, which already says "add it to your Home Screen".
    web && statusKnown && isIosBrowser() && iosStandalone() && !hasWallet && !iosLegacy && !dismissedAt("ios-install")
      ? (() => {
          const text = t("iosInstallNotice.installedCopy");
          return { id: "ios-install", body: text, text, dismiss: done("ios-install") };
        })()
      : null,
  ];
  return candidates.filter((n): n is AppNotice => !!n);
}

export function TopNotice({ hasWallet, statusKnown }: { hasWallet: boolean; statusKnown: boolean }) {
  const { t } = useTranslation();
  const notice = useAppNotices(hasWallet, statusKnown)[0];
  if (!notice) return null;
  const dismiss = notice.dismiss;
  return (
    <div className="topnotice" role="note" data-notice={notice.id}>
      <span className="topnotice-text">{notice.body}</span>
      <button type="button" className="topnotice-x" onClick={dismiss} aria-label={t("topNotice.dismiss")} title={t("topNotice.dismiss")}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
