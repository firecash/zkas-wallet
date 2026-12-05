import { readLocal, removeLocal, writeLocal } from "./lib/safestore";

// Theme choice: Auto (follow the device), Light or Dark.
//
// The wallet uses the same palette as zkas.info, explorer.zkas.info and services.zkas.info:
// one mint accent on a green-black ground in dark, and its own darker mint on a pale
// green-grey ground in light. Auto is the default and stores nothing; an explicit Light or
// Dark is remembered and wins over the device.
//
// The resolved palette is always stamped on <html> as data-theme="dark" | "light", so the
// stylesheet has one switch to read. Before this script runs (the boot splash in index.html),
// a prefers-color-scheme media query paints the same choice Auto would make.
export type Theme = "dark" | "light" | "system";

const KEY = "theme";

/// Keys left behind by the old accent picker (six user accents). There is one accent now;
/// a stored choice is dropped on boot so no inline override ever paints over the stylesheet.
/// That matters most in light mode, which ships its own darker mint: an inline bright accent
/// would measure under 2:1 on the light ground (see wallet-black-green-redesign notes).
const LEGACY_ACCENT_KEYS = ["accent", "accent.rebrand.green"];
const LEGACY_ACCENT_PROPS = ["--ember", "--ember-hover", "--ember-ink", "--ember-soft", "--ember-rgb", "--glow-1", "--glow-2"];

function dropLegacyAccent(): void {
  for (const k of LEGACY_ACCENT_KEYS) {
    try {
      removeLocal(k);
    } catch {
      /* storage blocked: nothing stored to drop */
    }
  }
  try {
    const s = document.documentElement.style;
    for (const p of LEGACY_ACCENT_PROPS) s.removeProperty(p);
  } catch {
    /* no document (tests without DOM) */
  }
}

export function currentTheme(): Theme {
  // Guarded: with site storage blocked the accessor throws, and this runs on the boot path
  // before React mounts. Auto is the right answer then.
  let v: string | null = null;
  try {
    v = readLocal(KEY);
  } catch {
    /* storage unavailable: follow the device */
  }
  return v === "light" || v === "dark" ? v : "system";
}

/// The concrete palette to paint right now: "system" resolves against the device.
export function resolveTheme(t: Theme): "dark" | "light" {
  if (t !== "system") return t;
  try {
    return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
  } catch {
    return "dark";
  }
}

/// Installs from before the theme choice (rc32 and older) were dark-only and stored no theme.
/// Read as Auto, every such user on a light-mode device would wake up to a light wallet they
/// never chose. So once, on the first boot of a build with the choice: an install that already
/// holds wallet data and has no stored theme gets Dark written; a fresh install stores nothing
/// and follows the device. The marker makes it once: a later switch to Auto (which stores no
/// theme) is not undone on the next boot.
const SEEN_KEY = "theme_choice_seen";
/// Keys only an install that has been used holds (a wallet, a lock, a cached status).
const EXISTING_INSTALL_KEYS = ["wallets_v1", "wallet_token", "device_mnemonic", "app_lock_v2"];
const EXISTING_INSTALL_PREFIXES = ["device_seed_", "app_lock_v1_", "status_cache_", "watch_fvk_", "local_txs_"];

function looksLikeExistingInstall(): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (EXISTING_INSTALL_KEYS.includes(k) || EXISTING_INSTALL_PREFIXES.some((p) => k.startsWith(p))) return true;
    }
  } catch {
    /* storage blocked: nothing installed here to keep */
  }
  return false;
}

export function keepDarkForExistingInstall(): void {
  try {
    if (readLocal(SEEN_KEY)) return;
    if (readLocal(KEY) === null && looksLikeExistingInstall()) writeLocal(KEY, "dark");
    writeLocal(SEEN_KEY, "1");
  } catch {
    /* storage blocked: follow the device */
  }
}

export function applyStoredTheme(): void {
  dropLegacyAccent();
  keepDarkForExistingInstall();
  apply(currentTheme());
  installSystemThemeWatcher();
}

export function setTheme(t: Theme): void {
  // Apply FIRST, and never let the storage write stop it: on a browser with site data blocked
  // a raw write throws out of the click handler and the tap would do nothing at all.
  // Through safestore in both directions, so the choice holds for this session even when it
  // cannot be persisted.
  apply(t);
  if (t === "system") removeLocal(KEY);
  else writeLocal(KEY, t);
}

/// Follow device palette changes live while the choice is Auto. Installed once.
let watcherInstalled = false;
function installSystemThemeWatcher(): void {
  if (watcherInstalled) return;
  watcherInstalled = true;
  try {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    mq.addEventListener?.("change", () => {
      if (currentTheme() === "system") apply("system");
    });
  } catch {
    /* engines without matchMedia never fire; the stamped palette stays */
  }
}

/// Browser/OS chrome colors per palette, the same grounds as the sites. `theme-color` paints
/// the tab strip and the PWA title bar; the Apple status-bar style is read at launch.
const CHROME = {
  dark: { color: "#060d0b", statusBar: "black-translucent" },
  light: { color: "#eef2f0", statusBar: "default" },
} as const;

function apply(t: Theme): void {
  const root = document.documentElement;
  const resolved = resolveTheme(t);
  root.setAttribute("data-theme", resolved);
  const chrome = CHROME[resolved];
  // index.html ships one theme-color per device scheme (for the first paint); once the
  // choice is known they all carry the resolved one.
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", chrome.color));
  document
    .querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-status-bar-style"]')
    ?.setAttribute("content", chrome.statusBar);
}
