import { readLocal, removeLocal, writeLocal } from "./lib/safestore";

// Theme choice: Dark (the default), Light, or Match device.
//
// The wallet's identity is dark: the same green-black ground and mint accent as zkas.info,
// explorer.zkas.info and services.zkas.info. Nothing stored means Dark, on every install and
// every device. Light (its own darker mint on a pale green-grey ground) and Match device are
// explicit choices made in Settings > Appearance; each is stored and kept.
//
// The resolved palette is always stamped on <html> as data-theme="dark" | "light", so the
// stylesheet has one switch to read. Before this script runs, the boot splash in index.html
// is dark unless boot-probe.js stamped a stored Light or Match device.
export type Theme = "dark" | "light" | "system";

const KEY = "theme";

/// Keys left behind by the old accent picker (six user accents, written as inline overrides).
/// A choice stored by it is dropped on boot so no inline override ever paints over the
/// stylesheet. That matters most in light mode, which ships its own darker shades: an inline
/// bright accent would measure under 2:1 on the light ground.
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
  // before React mounts. Dark is the answer then, as it is for anything not chosen.
  let v: string | null = null;
  try {
    v = readLocal(KEY);
  } catch {
    /* storage unavailable: dark */
  }
  return v === "light" || v === "system" ? v : "dark";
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

/// Unreleased development builds followed the device by default and stored nothing for that
/// choice ("Auto"), leaving only this marker behind. An install that carries the marker and no
/// stored theme is read as having chosen Auto, so it becomes a stored Match device, once; the
/// marker is then dropped. Released builds never wrote the marker, so they get Dark.
/// boot-probe.js reads the same pair for the first paint of that one boot.
const LEGACY_SEEN_KEY = "theme_choice_seen";

function migrateLegacyAuto(): void {
  try {
    if (readLocal(LEGACY_SEEN_KEY) === null) return;
    if (readLocal(KEY) === null) writeLocal(KEY, "system");
    removeLocal(LEGACY_SEEN_KEY);
  } catch {
    /* storage blocked: dark */
  }
}

export function applyStoredTheme(): void {
  dropLegacyAccent();
  migrateLegacyAuto();
  apply(currentTheme());
  applyAccent(currentAccent());
  installSystemThemeWatcher();
}

// Accent: Mint (the default) and three alternates, chosen in Settings > Appearance.
//
// An accent is a name stamped on <html> as data-accent; the stylesheet holds each accent's
// dark shades and its own darker light-theme shades, all checked for contrast. Nothing is
// ever written inline. The default writes NOTHING at all: no attribute and no stored key, so
// the stylesheet's own mint pair stands in both themes.
export type Accent = "mint" | "ice" | "lime" | "violet";
export const ACCENTS: readonly Accent[] = ["mint", "ice", "lime", "violet"];
export const DEFAULT_ACCENT: Accent = "mint";
const ACCENT_KEY = "accent_v2";

export function currentAccent(): Accent {
  let v: string | null = null;
  try {
    v = readLocal(ACCENT_KEY);
  } catch {
    /* storage unavailable: the default */
  }
  return (ACCENTS as readonly string[]).includes(v ?? "") ? (v as Accent) : DEFAULT_ACCENT;
}

export function setAccent(a: Accent): void {
  applyAccent(a);
  if (a === DEFAULT_ACCENT) removeLocal(ACCENT_KEY);
  else writeLocal(ACCENT_KEY, a);
}

function applyAccent(a: Accent): void {
  try {
    const root = document.documentElement;
    if (a === DEFAULT_ACCENT) root.removeAttribute("data-accent");
    else root.setAttribute("data-accent", a);
  } catch {
    /* no document (tests without DOM) */
  }
}

export function setTheme(t: Theme): void {
  // Apply FIRST, and never let the storage write stop it: on a browser with site data blocked
  // a raw write throws out of the click handler and the tap would do nothing at all.
  // Through safestore in both directions, so the choice holds for this session even when it
  // cannot be persisted.
  apply(t);
  writeLocal(KEY, t);
}

/// Follow device palette changes live while the choice is Match device. Installed once.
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
  // index.html ships the dark theme-color (boot-probe.js swaps it for a stored light choice).
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", chrome.color));
  document
    .querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-status-bar-style"]')
    ?.setAttribute("content", chrome.statusBar);
}
