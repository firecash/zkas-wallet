// Keeping secrets off screenshots, screen recordings and the app switcher.
//
// Android: while a screen that shows a secret is mounted (the recovery phrase, the
// encrypted backup, the viewing key, the unlock screen) the window carries
// FLAG_SECURE (ScreenPrivacyPlugin.java). Screenshots and recordings come out black
// and the app switcher shows a blank card. It is held per screen, counted, and
// dropped when the last one closes, so an address or a payment request can still be
// screenshotted. The switcher thumbnail of the other screens (the balance) is hidden
// in MainActivity on Android 13 and later.
//
// Everywhere (desktop, browser, and the phone too): the secret itself is blurred
// whenever the window loses focus or is hidden, so it is not left readable on a
// screen the user has stepped away from, in a window switcher preview, or behind a
// screen-share picker. It comes back on return without asking again.

import { useEffect, useLayoutEffect, useState } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";

interface ScreenPrivacyPlugin {
  setSecure(opts: { secure: boolean }): Promise<void>;
}

const Native = registerPlugin<ScreenPrivacyPlugin>("ScreenPrivacy");

function onAndroid(): boolean {
  try {
    return Capacitor.getPlatform() === "android";
  } catch {
    return false;
  }
}

let holders = 0;
/** Settles once the window carries FLAG_SECURE for the current holders (Android). */
let secureSet: Promise<void> = Promise.resolve();

/** Ask for FLAG_SECURE until the returned release is called. Counted across screens. */
export function holdSecureScreen(): () => void {
  holders += 1;
  if (holders === 1 && onAndroid()) secureSet = Native.setSecure({ secure: true }).catch(() => undefined);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders = Math.max(0, holders - 1);
    if (holders === 0 && onAndroid()) void Native.setSecure({ secure: false }).catch(() => undefined);
  };
}

/** How many screens currently hold the flag (for tests). */
export function secureScreenHolders(): number {
  return holders;
}

/** Resolves when FLAG_SECURE is on for the current holders (at once off Android). */
export function secureScreenSet(): Promise<void> {
  return secureSet;
}

/**
 * Hold FLAG_SECURE while `active` (and the component is mounted). Returns whether the secret may
 * be drawn: on Android, false until the native call that sets the flag has resolved, so the first
 * frames of a secret screen never reach a screenshot or the switcher thumbnail (the flag is set
 * asynchronously over the plugin bridge). Callers conceal the secret while it is false. Always
 * true elsewhere, and while inactive (nothing secret to draw).
 */
export function useSecureScreen(active: boolean = true): boolean {
  const [secured, setSecured] = useState(false);
  // A layout effect: the hold starts before the browser paints the screen that asked for it.
  useLayoutEffect(() => {
    if (!active) return;
    const release = holdSecureScreen();
    let alive = true;
    void secureSet.then(() => {
      if (alive) setSecured(true);
    });
    return () => {
      alive = false;
      setSecured(false);
      release();
    };
  }, [active]);
  if (!active || !onAndroid()) return true;
  return secured;
}

function away(): boolean {
  if (typeof document === "undefined") return false;
  if (document.hidden) return true;
  return typeof document.hasFocus === "function" ? !document.hasFocus() : false;
}

/** True while the window is hidden or has lost focus: blur the secret then. */
export function useConcealWhenAway(): boolean {
  const [hidden, setHidden] = useState(away);
  useEffect(() => {
    const update = () => setHidden(away());
    window.addEventListener("blur", update);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      window.removeEventListener("blur", update);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return hidden;
}
