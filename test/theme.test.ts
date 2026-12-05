import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyStoredTheme, currentTheme, resolveTheme, setTheme } from "../src/theme";

/// The OS palette, faked: matchMedia("(prefers-color-scheme: light)").matches === osLight.
function stubOs(osLight: boolean) {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q.includes("light") ? osLight : false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

describe("one accent: the old accent picker leaves nothing behind", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("style");
  });

  it("drops a stored accent and its rebrand marker on boot, without throwing", () => {
    localStorage.setItem("accent", "violet");
    localStorage.setItem("accent.rebrand.green", "1");
    expect(() => applyStoredTheme()).not.toThrow();
    expect(localStorage.getItem("accent")).toBeNull();
    expect(localStorage.getItem("accent.rebrand.green")).toBeNull();
  });

  it("clears every inline accent override, so light mode keeps its own darker mint", () => {
    // What the old applyAccent wrote for a non-default accent. Left in place, the bright
    // dark-mode shade would paint over the light theme's contrast-tuned one.
    const s = document.documentElement.style;
    for (const p of ["--ember", "--ember-hover", "--ember-ink", "--ember-soft", "--ember-rgb", "--glow-1", "--glow-2"]) {
      s.setProperty(p, "#9d8bff");
    }
    applyStoredTheme();
    for (const p of ["--ember", "--ember-hover", "--ember-ink", "--ember-soft", "--ember-rgb", "--glow-1", "--glow-2"]) {
      expect(s.getPropertyValue(p)).toBe("");
    }
  });

  it("ignores a garbage stored accent", () => {
    localStorage.setItem("accent", "chartreuse");
    expect(() => applyStoredTheme()).not.toThrow();
    expect(localStorage.getItem("accent")).toBeNull();
  });
});

describe("Auto / Light / Dark", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("defaults to Auto and stores nothing for it", () => {
    expect(currentTheme()).toBe("system");
    setTheme("light");
    setTheme("system");
    expect(localStorage.getItem("theme")).toBeNull();
  });

  it("Auto follows a light device", () => {
    stubOs(true);
    applyStoredTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("Auto follows a dark device", () => {
    stubOs(false);
    applyStoredTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("an explicit Dark wins over a light device, and persists", () => {
    stubOs(true);
    setTheme("dark");
    expect(localStorage.getItem("theme")).toBe("dark");
    expect(currentTheme()).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("an explicit Light wins over a dark device, and persists", () => {
    stubOs(false);
    setTheme("light");
    expect(localStorage.getItem("theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("a stored choice survives a reload (boot no longer deletes it)", () => {
    stubOs(false);
    localStorage.setItem("theme", "light");
    applyStoredTheme();
    expect(currentTheme()).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("a stored 'system' from an older build reads as Auto", () => {
    localStorage.setItem("theme", "system");
    expect(currentTheme()).toBe("system");
  });

  it("resolveTheme without matchMedia falls back to dark", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(resolveTheme("system")).toBe("dark");
  });

  it("boot keeps the stored theme: main.tsx no longer removes it", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/main.tsx", "utf8")).not.toMatch(/removeItem\(\s*["']theme["']\s*\)/);
  });
});

describe("an install from before the theme choice stays dark", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("an rc32 profile (wallet and lock, no theme) on a light device keeps Dark, stored once", () => {
    stubOs(true);
    localStorage.setItem("wallets_v1", "[]");
    localStorage.setItem("wallet_token", "tokA");
    localStorage.setItem("app_lock_v2", "{}");
    applyStoredTheme();
    expect(localStorage.getItem("theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("an rc32 profile with only a plaintext seed counts as existing too", () => {
    stubOs(true);
    localStorage.setItem("device_seed_tokA", "11".repeat(32));
    applyStoredTheme();
    expect(currentTheme()).toBe("dark");
  });

  it("choosing Auto afterwards sticks across a reboot", () => {
    stubOs(true);
    localStorage.setItem("wallets_v1", "[]");
    applyStoredTheme();
    setTheme("system");
    applyStoredTheme();
    expect(localStorage.getItem("theme")).toBeNull();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("a fresh install follows the device, and still does after a wallet is created", () => {
    stubOs(true);
    applyStoredTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    localStorage.setItem("wallets_v1", "[]");
    localStorage.setItem("wallet_token", "tokA");
    applyStoredTheme();
    expect(localStorage.getItem("theme")).toBeNull();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("an explicit Light on an existing install is kept", () => {
    stubOs(false);
    localStorage.setItem("wallets_v1", "[]");
    localStorage.setItem("theme", "light");
    applyStoredTheme();
    expect(currentTheme()).toBe("light");
  });
});
