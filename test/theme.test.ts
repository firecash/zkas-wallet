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

describe("Dark by default; Light and Match device are choices", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("nothing stored is Dark, on a light device too", () => {
    stubOs(true);
    expect(currentTheme()).toBe("dark");
    applyStoredTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem("theme")).toBeNull();
  });

  it("nothing stored is Dark on a dark device", () => {
    stubOs(false);
    applyStoredTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("Match device is stored, and follows a light device", () => {
    stubOs(true);
    setTheme("system");
    expect(localStorage.getItem("theme")).toBe("system");
    expect(currentTheme()).toBe("system");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    applyStoredTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("Match device follows a dark device", () => {
    stubOs(false);
    setTheme("system");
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

  it("a garbage stored value reads as Dark", () => {
    localStorage.setItem("theme", "sepia");
    expect(currentTheme()).toBe("dark");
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

describe("installs from before the default was Dark", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("an rc32 profile (wallet and lock, no theme) on a light device is Dark", () => {
    stubOs(true);
    localStorage.setItem("wallets_v1", "[]");
    localStorage.setItem("wallet_token", "tokA");
    localStorage.setItem("app_lock_v2", "{}");
    applyStoredTheme();
    expect(currentTheme()).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("a fresh install is Dark on a light device, and still is after a wallet is created", () => {
    stubOs(true);
    applyStoredTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    localStorage.setItem("wallets_v1", "[]");
    localStorage.setItem("wallet_token", "tokA");
    applyStoredTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("a development build's Auto (its marker, no stored theme) becomes a stored Match device, once", () => {
    stubOs(true);
    localStorage.setItem("wallets_v1", "[]");
    localStorage.setItem("theme_choice_seen", "1");
    applyStoredTheme();
    expect(localStorage.getItem("theme")).toBe("system");
    expect(localStorage.getItem("theme_choice_seen")).toBeNull();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    // Choosing Dark afterwards is not undone by the next boot.
    setTheme("dark");
    applyStoredTheme();
    expect(localStorage.getItem("theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("a development build's stored Dark or Light is kept, and the marker is dropped", () => {
    stubOs(true);
    localStorage.setItem("theme_choice_seen", "1");
    localStorage.setItem("theme", "dark");
    applyStoredTheme();
    expect(localStorage.getItem("theme")).toBe("dark");
    expect(localStorage.getItem("theme_choice_seen")).toBeNull();
    localStorage.setItem("theme_choice_seen", "1");
    localStorage.setItem("theme", "light");
    stubOs(false);
    applyStoredTheme();
    expect(currentTheme()).toBe("light");
  });
});

describe("boot splash: dark unless a choice is stored", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.head.innerHTML = '<meta name="theme-color" content="#060d0b" />';
  });
  afterEach(() => vi.unstubAllGlobals());

  async function runProbe() {
    const { readFileSync } = await import("node:fs");
    // The classic script as the page runs it.
    new Function(readFileSync("public/boot-probe.js", "utf8"))();
  }
  const themeColor = () => document.querySelector('meta[name="theme-color"]')?.getAttribute("content");

  it("stamps nothing on a light device with nothing stored", async () => {
    stubOs(true);
    await runProbe();
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
    expect(themeColor()).toBe("#060d0b");
  });

  it("stamps a stored Light", async () => {
    stubOs(false);
    localStorage.setItem("theme", "light");
    await runProbe();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(themeColor()).toBe("#eef2f0");
  });

  it("stamps a stored Match device on a light device only", async () => {
    localStorage.setItem("theme", "system");
    stubOs(false);
    await runProbe();
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
    stubOs(true);
    await runProbe();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("a stored Dark stays dark on a light device", async () => {
    stubOs(true);
    localStorage.setItem("theme", "dark");
    await runProbe();
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
  });

  it("index.html has no device-scheme rule and no inline script", async () => {
    const { readFileSync } = await import("node:fs");
    const html = readFileSync("index.html", "utf8");
    expect(html).not.toMatch(/prefers-color-scheme/);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html.match(/<meta name="theme-color"[^>]*>/g)).toEqual(['<meta name="theme-color" content="#060d0b" />']);
  });
});
