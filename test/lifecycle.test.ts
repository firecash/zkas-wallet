// P0 (rc34 audit): the checkpoint on the way out, the browser engine's save, another tab's
// wallet switch and the hosted keep-alive ran in the wallet screen's effects. Since rc33 that
// screen sits in a hidden <Activity> while Explore, Services or Vote is shown, and React runs
// the cleanup of its effects, so leaving the app from those tabs skipped all of them. They
// now live in the shell (lifecycle.ts), attached once, whatever screen is shown.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ checkpoint: 0, bgSync: 0, browserSave: [] as string[], status: 0, ensure: 0 }));
const mode = vi.hoisted(() => ({ embedded: false, browser: false }));

vi.mock("../src/api", () => ({
  api: { status: vi.fn(async () => { calls.status++; return {}; }) },
  checkpointNow: vi.fn(async () => { calls.checkpoint++; }),
  getBase: () => "http://127.0.0.1:8501",
  setBase: vi.fn(),
}));
vi.mock("../src/bgsync", () => ({ bgSyncNow: vi.fn(async () => { calls.bgSync++; }) }));
vi.mock("../src/embedded", () => ({
  embeddedChosen: () => mode.embedded,
  ensureEmbedded: vi.fn(async () => { calls.ensure++; return "http://127.0.0.1:8501"; }),
}));
vi.mock("../src/webengine", () => ({
  browserModeChosen: () => mode.browser,
  browserSaveNow: (why: string) => calls.browserSave.push(why),
}));

import { attachAppLifecycle, keepAlive, stillOnScreenFor, walletScreenShown, _resetLifecycleForTests, KEEPALIVE_MS } from "../src/lifecycle";

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

let detach: () => void = () => {};
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("wallet_token", "aaaaaaaaaaaaaaaa");
  calls.checkpoint = 0; calls.bgSync = 0; calls.browserSave = []; calls.status = 0; calls.ensure = 0;
  mode.embedded = false; mode.browser = false;
  _resetLifecycleForTests();
});
afterEach(() => {
  detach();
  setHidden(false);
  vi.useRealTimers();
});

describe("app lifecycle, whichever screen is shown", () => {
  it("phone engine: going to the background off the wallet screen writes the checkpoint and hands off to the background sync", () => {
    mode.embedded = true;
    detach = attachAppLifecycle();
    // The wallet was shown, then the user opened Explore (the wallet screen's effects cleaned up).
    const shown = walletScreenShown();
    shown();
    setHidden(true);
    expect(calls.checkpoint).toBe(1);
    expect(calls.bgSync).toBe(1);
  });

  it("browser mode: going to the background or leaving the page saves the engine", () => {
    mode.browser = true;
    detach = attachAppLifecycle();
    setHidden(true);
    window.dispatchEvent(new Event("pagehide"));
    expect(calls.browserSave).toEqual(["hidden", "pagehide"]);
    expect(calls.checkpoint).toBe(0);
  });

  it("hosted: nothing to checkpoint on the way out", () => {
    detach = attachAppLifecycle();
    setHidden(true);
    expect(calls.checkpoint + calls.bgSync + calls.browserSave.length).toBe(0);
  });

  it("another tab switching wallet reloads this one, from any screen", () => {
    const reload = vi.fn();
    const orig = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...orig, reload } });
    try {
      detach = attachAppLifecycle();
      window.dispatchEvent(new StorageEvent("storage", { key: "wallet_token", newValue: "aaaaaaaaaaaaaaaa" }));
      window.dispatchEvent(new StorageEvent("storage", { key: "other", newValue: "x" }));
      expect(reload).not.toHaveBeenCalled();
      window.dispatchEvent(new StorageEvent("storage", { key: "wallet_token", newValue: "bbbbbbbbbbbbbbbb" }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: orig });
    }
  });

  it("keeps the wallet active (status every 30 s, under walletd's 90 s) while another tab screen is shown", async () => {
    vi.useFakeTimers();
    detach = attachAppLifecycle();
    // Before the wallet has ever been shown (lock, first run, onboarding): nothing is asked.
    vi.advanceTimersByTime(KEEPALIVE_MS * 3);
    expect(calls.status).toBe(0);
    const hide = walletScreenShown();
    // While the wallet is shown its own poll does it.
    vi.advanceTimersByTime(KEEPALIVE_MS * 2);
    expect(calls.status).toBe(0);
    hide(); // Explore, Services or Vote
    vi.advanceTimersByTime(KEEPALIVE_MS);
    await Promise.resolve();
    expect(calls.status).toBe(1);
    expect(KEEPALIVE_MS).toBeLessThan(90_000 / 2);
  });

  it("keep-alive stays quiet while the page is hidden or no wallet exists", () => {
    const hide = walletScreenShown();
    hide();
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    keepAlive();
    expect(calls.status).toBe(0);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    localStorage.removeItem("wallet_token");
    keepAlive();
    expect(calls.status).toBe(0);
  });

  it("phone engine: coming back while another screen is shown starts the engine again", async () => {
    mode.embedded = true;
    detach = attachAppLifecycle();
    walletScreenShown()();
    setHidden(true);
    setHidden(false);
    await Promise.resolve();
    expect(calls.ensure).toBe(1);
  });
});

// The real shell outlet: a wallet screen hidden by Explore no longer counts as shown, so the
// keep-alive takes over, and showing it again hands the job back.
import { createElement, useEffect } from "react";
import { render, act, cleanup } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useNavigate } from "react-router-dom";
import { KeptScreens } from "../src/keptScreens";
import { walletScreenIsShown } from "../src/lifecycle";

describe("the wallet screen kept in a hidden <Activity>", () => {
  afterEach(() => cleanup());
  it("is not counted as shown while Explore is, and is again when it comes back", async () => {
    let go: (p: string) => void = () => {};
    function Nav() {
      go = useNavigate();
      return null;
    }
    function Wallet() {
      useEffect(() => walletScreenShown(), []);
      return createElement("p", null, "wallet");
    }
    render(
      createElement(MemoryRouter, { initialEntries: ["/"] },
        createElement(Nav),
        createElement(Routes, null,
          createElement(Route, { element: createElement(KeptScreens) },
            createElement(Route, { path: "/", element: createElement(Wallet) }),
            createElement(Route, { path: "/explore", element: createElement("p", null, "explore") }),
            createElement(Route, { path: "/vote", element: createElement("p", null, "vote") }),
          ),
        ),
      ),
    );
    expect(walletScreenIsShown()).toBe(true);
    await act(async () => go("/explore"));
    expect(walletScreenIsShown()).toBe(false);
    await act(async () => go("/"));
    expect(walletScreenIsShown()).toBe(true);
    await act(async () => go("/vote"));
    expect(walletScreenIsShown()).toBe(false);
  });
});

describe("how long the wallet has stood still, on screen", () => {
  // Measured 8 Dec (Android 15 emulator): back after 15 min, the cursor had "not moved for
  // 15 min", so the engine's first "node not reachable yet" while it reconnected read as a
  // stall and the reopened wallet showed a muted balance "as of" 15 min ago under "The node is
  // slow". Time in the background is not time the wallet failed to move.
  it("does not count the time the app spent in the background", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    detach = attachAppLifecycle();
    const lastMoved = Date.now();
    setHidden(true);
    vi.setSystemTime(1_000_000 + 15 * 60_000);
    setHidden(false);
    expect(stillOnScreenFor(lastMoved)).toBe(0);
    vi.setSystemTime(1_000_000 + 15 * 60_000 + 4_000);
    expect(stillOnScreenFor(lastMoved)).toBe(4_000);
  });

  it("counts on-screen time in full, so a wallet stuck in front of the user is still named", () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    detach = attachAppLifecycle();
    const lastMoved = Date.now();
    vi.setSystemTime(2_000_000 + 5 * 60_000);
    expect(stillOnScreenFor(lastMoved)).toBe(5 * 60_000);
  });
});
