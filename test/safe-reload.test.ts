import { afterEach, describe, expect, it, vi } from "vitest";
import { reloadWhenSafe, safeToReloadNow, trackTyping, typedContentOnScreen } from "../src/lib/safereload";

// The service-worker takeover reload (main.tsx) waits for a moment that loses nothing: it wiped a
// half-typed PIN on the lock screen in the rc32 -> new upgrade test.

function typeInto(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
  el.value = text;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  document.body.innerHTML = "";
  setHidden(false);
  vi.useRealTimers();
});

describe("safe reload", () => {
  it("the pure rule", () => {
    expect(safeToReloadNow({ hidden: false, typed: false, busy: false, lockOpen: false })).toBe(true);
    expect(safeToReloadNow({ hidden: false, typed: true, busy: false, lockOpen: false })).toBe(false);
    expect(safeToReloadNow({ hidden: false, typed: false, busy: false, lockOpen: true })).toBe(false);
    expect(safeToReloadNow({ hidden: true, typed: true, busy: false, lockOpen: true })).toBe(true);
    expect(safeToReloadNow({ hidden: true, typed: false, busy: true, lockOpen: false })).toBe(false);
  });

  it("reloads at once when nothing is typed (a locked app with an empty PIN field)", () => {
    document.body.innerHTML = '<input type="password" id="pin">';
    const reload = vi.fn();
    reloadWhenSafe({ reload, busy: () => false, lockOpen: () => false });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a half-typed PIN holds the reload; clearing it lets it run", () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<input type="password" id="pin">';
    const pin = document.getElementById("pin") as HTMLInputElement;
    trackTyping();
    typeInto(pin, "135");
    const reload = vi.fn();
    reloadWhenSafe({ reload, busy: () => false, lockOpen: () => false, pollMs: 100 });
    vi.advanceTimersByTime(1000);
    expect(reload).not.toHaveBeenCalled();
    expect(pin.value).toBe("135");
    typeInto(pin, "");
    vi.advanceTimersByTime(150);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("after the PIN unlocks (field gone, lock open) it waits for the page to be hidden", () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<input type="password" id="pin">';
    const pin = document.getElementById("pin") as HTMLInputElement;
    trackTyping();
    typeInto(pin, "135790");
    let open = false;
    const reload = vi.fn();
    reloadWhenSafe({ reload, busy: () => false, lockOpen: () => open, pollMs: 100 });
    pin.remove();
    open = true;
    vi.advanceTimersByTime(1000);
    expect(reload).not.toHaveBeenCalled();
    setHidden(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a pre-filled field the user never typed into does not hold it", () => {
    document.body.innerHTML = '<input type="number" value="90">';
    const reload = vi.fn();
    reloadWhenSafe({ reload, busy: () => false, lockOpen: () => false });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("never while a payment is going out, even hidden; a failed chunk load reloads at once otherwise", () => {
    vi.useFakeTimers();
    let busy = true;
    const reload = vi.fn();
    reloadWhenSafe({ reload, busy: () => busy, lockOpen: () => true, pollMs: 100 });
    setHidden(true);
    window.dispatchEvent(new Event("vite:preloadError"));
    expect(reload).not.toHaveBeenCalled();
    busy = false;
    window.dispatchEvent(new Event("vite:preloadError"));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a textarea counts as typed content too, and a removed one no longer does", () => {
    document.body.innerHTML = "<textarea></textarea>";
    const ta = document.querySelector("textarea")!;
    trackTyping();
    typeInto(ta, "abandon ability");
    expect(typedContentOnScreen()).toBe(true);
    ta.remove();
    expect(typedContentOnScreen()).toBe(false);
  });
});

describe("stale chunk recovery (rc34 audit P2-41)", () => {
  it("reloads once on a failed chunk, without waiting for a new service worker, and not in a loop", async () => {
    const { installStaleChunkRecovery } = await import("../src/lib/safereload");
    sessionStorage.clear();
    let now = 1_000_000;
    const reload = vi.fn();
    const off = installStaleChunkRecovery({ reload, busy: () => false, now: () => now });
    window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    expect(reload).toHaveBeenCalledTimes(1);
    now += 5_000;
    window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    expect(reload).toHaveBeenCalledTimes(1);
    now += 120_000;
    window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    expect(reload).toHaveBeenCalledTimes(2);
    off();
  });

  it("not while a payment is going out", async () => {
    const { installStaleChunkRecovery } = await import("../src/lib/safereload");
    sessionStorage.clear();
    const reload = vi.fn();
    const off = installStaleChunkRecovery({ reload, busy: () => true });
    window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    expect(reload).not.toHaveBeenCalled();
    off();
  });
});
