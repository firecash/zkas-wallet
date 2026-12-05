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

import { useEffect, useState } from "react";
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

/** Ask for FLAG_SECURE until the returned release is called. Counted across screens. */
export function holdSecureScreen(): () => void {
  holders += 1;
  if (holders === 1 && onAndroid()) void Native.setSecure({ secure: true }).catch(() => undefined);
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

/** Hold FLAG_SECURE while `active` (and the component is mounted). */
export function useSecureScreen(active: boolean = true): void {
  useEffect(() => {
    if (!active) return;
    return holdSecureScreen();
  }, [active]);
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
