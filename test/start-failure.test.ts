import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Owner, 9 Dec: rc34 on WebKit before Safari 16.4 stopped at start with "SyntaxError: Invalid regular
// expression: invalid group specifier name". A module that cannot load or run before main.tsx starts
// must leave a readable screen with the details (public/boot-probe.js), never a spinning splash; a
// lazy chunk that cannot be parsed must reach the error screen, not be swallowed as a stale deploy.

type W = Window & { __zkasMainStarted?: boolean; __zkasShowStartFailure?: unknown };

function page() {
  document.head.innerHTML = '<meta name="zkas-version" content="1.0.52-rc35 (built test)" />';
  document.body.innerHTML = '<div id="boot-splash" class="boot"><div class="boot-stack">splash</div></div><div id="root"></div>';
}
function runProbe() {
  new Function(readFileSync("public/boot-probe.js", "utf8"))();
}
const boot = () => document.querySelector(".boot") as HTMLElement;

describe("start failure before the app runs (boot-probe.js)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    delete (window as W).__zkasMainStarted;
    page();
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (window as W).__zkasMainStarted;
  });

  it("a module that throws while it loads leaves the error, its details and Copy on screen", () => {
    runProbe();
    const err = new SyntaxError("Invalid regular expression: invalid group specifier name");
    err.stack = "SyntaxError: Invalid regular expression\n    at https://wallet.zkas.info/assets/App-x.js:1:2345";
    window.dispatchEvent(new ErrorEvent("error", { error: err, message: err.message, filename: "https://wallet.zkas.info/assets/App-x.js", lineno: 1, colno: 2345 }));
    expect(boot().textContent).toContain("splash"); // not before the grace period
    vi.advanceTimersByTime(1500);
    const text = boot().textContent ?? "";
    expect(text).toContain("could not start");
    expect(text).toContain("SyntaxError: Invalid regular expression: invalid group specifier name");
    expect(text).toContain("Technical details");
    expect(text).toContain("ZKas Wallet 1.0.52-rc35 (built test)");
    expect(text).toContain("App-x.js:1:2345");
    expect(text).toContain("Copy");
    expect(boot().getAttribute("role")).toBe("alert");
  });

  it("a script of the app that does not load at all", () => {
    runProbe();
    const s = document.createElement("script");
    s.src = "https://wallet.zkas.info/assets/index-x.js";
    document.body.appendChild(s);
    s.dispatchEvent(new Event("error"));
    vi.advanceTimersByTime(1500);
    expect(boot().textContent).toContain("could not load https://wallet.zkas.info/assets/index-x.js");
  });

  it("a rejected dynamic import (a lazy chunk this engine cannot parse) before main ran", () => {
    runProbe();
    const ev = new Event("unhandledrejection") as Event & { reason?: unknown };
    ev.reason = new SyntaxError("Unexpected token '{'");
    window.dispatchEvent(ev);
    vi.advanceTimersByTime(1500);
    expect(boot().textContent).toContain("SyntaxError: Unexpected token '{'");
  });

  it("does nothing once main.tsx runs: its own error screens own failures from then on", () => {
    runProbe();
    window.dispatchEvent(new ErrorEvent("error", { error: new TypeError("x is not a function"), message: "x is not a function" }));
    (window as W).__zkasMainStarted = true;
    vi.advanceTimersByTime(1500);
    expect(boot().textContent).toBe("splash");
  });

  it("an image or font that fails to load is not a start failure", () => {
    runProbe();
    const img = document.createElement("img");
    document.body.appendChild(img);
    img.dispatchEvent(new Event("error"));
    vi.advanceTimersByTime(1500);
    expect(boot().textContent).toBe("splash");
  });
});

describe("a chunk that cannot be parsed is not a stale deploy", () => {
  it("is neither reloaded nor swallowed, so the error screen shows it", async () => {
    const { installStaleChunkRecovery } = await import("../src/lib/safereload");
    sessionStorage.clear();
    const reload = vi.fn();
    const off = installStaleChunkRecovery({ reload, busy: () => false });
    const ev = new Event("vite:preloadError", { cancelable: true }) as Event & { payload?: unknown };
    ev.payload = new SyntaxError("Invalid regular expression: invalid group specifier name");
    window.dispatchEvent(ev);
    expect(reload).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
    // A chunk that is gone (older deploy) still reloads.
    const gone = new Event("vite:preloadError", { cancelable: true }) as Event & { payload?: unknown };
    gone.payload = new TypeError("Failed to fetch dynamically imported module");
    window.dispatchEvent(gone);
    expect(reload).toHaveBeenCalledTimes(1);
    off();
  });
});
