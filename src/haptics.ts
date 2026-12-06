// Haptic feedback for the native app. Web and desktop are untouched (every call is a no-op
// there, and `navigator.vibrate` is never called on the web build).
//
// The vocabulary (one weight per meaning):
//   any button, row or link ........ light impact (the global tick)
//   bottom bar tab, segmented
//   control, filter choice ......... selection (one step softer than a button)
//   PIN digit ...................... light impact;  PIN delete: selection
//   eye: seal or open amounts ...... medium impact (the heaviest ordinary tap)
//   the button that sends money .... medium impact
//   payment sent or received ....... success pattern
//   not sent, wrong PIN, refused ... error pattern
//
// Fire and forget: nothing here is ever awaited, and at most one haptic plays per 50 ms. One
// switch turns all of it off (Settings: Vibration, on by default).
//
// @capacitor/haptics is loaded lazily so the web bundle never pays for it, with a
// navigator.vibrate fallback for native WebViews where the plugin is unavailable.

import { isNative } from "./api";

type HapticsModule = typeof import("@capacitor/haptics");
let mod: Promise<HapticsModule> | null = null;
function load(): Promise<HapticsModule> {
  if (!mod) mod = import("@capacitor/haptics");
  return mod;
}

const KEY = "haptics";

export function hapticsOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function setHapticsOn(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "0");
  } catch {
    /* private mode: the default stands */
  }
}

const MIN_GAP_MS = 50;
let lastAt = 0;
/// True when a haptic may play now: native, switched on, and none in the last 50 ms.
function ready(): boolean {
  if (!isNative() || !hapticsOn()) return false;
  const now = Date.now();
  if (now - lastAt < MIN_GAP_MS) return false;
  lastAt = now;
  return true;
}

function play(run: (m: HapticsModule) => Promise<void>, fallback: number | number[]): void {
  load()
    .then(run)
    .catch(() => {
      try {
        navigator.vibrate?.(fallback);
      } catch {
        /* no vibrator */
      }
    });
}

/** Soft tick for any tap on a control (buttons, links, list rows, PIN digits). */
export function tapFeedback(): void {
  if (!ready()) return;
  play(({ Haptics, ImpactStyle }) => Haptics.impact({ style: ImpactStyle.Light }), 8);
}

/** A choice among siblings: bottom bar tab, segmented control, filter. Also PIN delete. */
export function selectionFeedback(): void {
  if (!ready()) return;
  play(async ({ Haptics }) => {
    void Haptics.selectionStart();
    void Haptics.selectionChanged();
    void Haptics.selectionEnd();
  }, 4);
}

/** The eye (seal or open amounts) and the button that sends money. */
export function mediumFeedback(): void {
  if (!ready()) return;
  play(({ Haptics, ImpactStyle }) => Haptics.impact({ style: ImpactStyle.Medium }), 14);
}

/** A payment was sent, or one arrived. */
export function successFeedback(): void {
  if (!ready()) return;
  play(({ Haptics, NotificationType }) => Haptics.notification({ type: NotificationType.Success }), [25, 40, 25]);
}

/** Not sent, a wrong PIN, a refused field. */
export function errorFeedback(): void {
  if (!ready()) return;
  play(({ Haptics, NotificationType }) => Haptics.notification({ type: NotificationType.Error }), [20, 30, 20, 30, 20, 30, 20]);
}

/// What a tap on this element plays. `data-haptic` on the element (or an ancestor) names it;
/// otherwise the kind of control decides. "none" is for a control whose handler plays its own.
type Kind = "tap" | "select" | "medium" | "none";
const SELECT = '[role="tab"], [role="radio"], .app-page-links > button, .segmented button, .rcv-seg, .theme-opt, .accent-opt, .services-tabs button, .mode-tabs button';
const MEDIUM = ".balance-eye";
const TAP = "button, a, input[type='checkbox'], .txrow";

export function hapticKindFor(el: Element | null): Kind | null {
  if (!el?.closest) return null;
  const named = el.closest("[data-haptic]")?.getAttribute("data-haptic");
  if (named === "tap" || named === "select" || named === "medium" || named === "none") return named;
  if (el.closest(MEDIUM)) return "medium";
  if (el.closest(SELECT)) return "select";
  if (el.closest(TAP)) return "tap";
  return null;
}

/** Attach the global tap listener (capture phase, so it fires for every control
 * before React handlers). Call once at app mount; returns the cleanup. */
export function attachTapHaptics(): () => void {
  if (!isNative()) return () => {};
  const onTap = (e: Event) => {
    const kind = hapticKindFor(e.target as Element | null);
    if (kind === "tap") tapFeedback();
    else if (kind === "select") selectionFeedback();
    else if (kind === "medium") mediumFeedback();
  };
  document.addEventListener("click", onTap, true);
  return () => document.removeEventListener("click", onTap, true);
}
