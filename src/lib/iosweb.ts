// iPhone/iPad web: where the page runs, and what Safari may do to its storage.

/// Is this page running as an iOS Home Screen web app (its own storage partition)?
export function iosStandalone(): boolean {
  if (typeof window === "undefined") return false;
  if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
  return typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches;
}

/// iPhone or iPad browser (iPadOS reports itself as a Mac, but with touch).
export function isIosBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/// Safari on iPhone/iPad, in a tab (not installed to the Home Screen). Safari there deletes a
/// site's script-written storage (localStorage, IndexedDB) after 7 days of Safari use without a
/// visit to the site: in browser mode that is the seed, the wallet list and the scan checkpoint.
/// Home Screen web apps are exempt. Other iOS browsers (Chrome, Firefox, Edge, Opera) are left
/// out: they are not Safari, and this is a statement about Safari's rule.
export function safariMayEraseStorage(): boolean {
  if (!isIosBrowser() || iosStandalone()) return false;
  return !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\//.test(navigator.userAgent);
}
