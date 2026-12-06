import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { hapticKindFor, hapticsOn, setHapticsOn } from "../src/haptics";
import { applyStoredTheme, currentAccent, setAccent, setTheme } from "../src/theme";

describe("haptics vocabulary", () => {
  afterEach(() => {
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("is on unless switched off", () => {
    expect(hapticsOn()).toBe(true);
    setHapticsOn(false);
    expect(hapticsOn()).toBe(false);
    setHapticsOn(true);
    expect(hapticsOn()).toBe(true);
  });

  it("gives each kind of control its weight", () => {
    document.body.innerHTML = `
      <button id="plain">Copy</button>
      <div class="app-page-links"><button id="tab">Wallet</button></div>
      <div class="segmented"><button id="seg">All</button></div>
      <button class="balance-eye" id="eye"><svg id="eye-icon"></svg></button>
      <button data-haptic="medium" id="send"><span id="send-label">Send</span></button>
      <a class="txrow" id="row">row</a>
      <p id="text">words</p>`;
    const kind = (id: string) => hapticKindFor(document.getElementById(id));
    expect(kind("plain")).toBe("tap");
    expect(kind("row")).toBe("tap");
    expect(kind("tab")).toBe("select");
    expect(kind("seg")).toBe("select");
    expect(kind("eye-icon")).toBe("medium");
    expect(kind("send-label")).toBe("medium");
    expect(kind("text")).toBeNull();
  });

  it("is never awaited anywhere in the app", () => {
    for (const f of ["src/App.tsx", "src/AppLockScreen.tsx", "src/TypedLockGate.tsx", "src/haptics.ts"]) {
      expect(readFileSync(f, "utf8")).not.toMatch(/await\s+(tap|selection|medium|success|error)Feedback|await\s+Haptics\./);
    }
  });
});

describe("accent: Mint by default, three alternates by choice", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("style");
    document.documentElement.removeAttribute("data-accent");
  });

  it("the default writes nothing: no attribute, no inline override, no stored key", () => {
    applyStoredTheme();
    expect(currentAccent()).toBe("mint");
    expect(document.documentElement.hasAttribute("data-accent")).toBe(false);
    expect(document.documentElement.getAttribute("style") ?? "").toBe("");
    setAccent("mint");
    expect(localStorage.getItem("accent_v2")).toBeNull();
    expect(document.documentElement.hasAttribute("data-accent")).toBe(false);
  });

  it("an alternate is a name on <html>, never an inline colour, and survives a reload and a theme change", () => {
    setAccent("violet");
    expect(document.documentElement.getAttribute("data-accent")).toBe("violet");
    expect(document.documentElement.getAttribute("style") ?? "").toBe("");
    document.documentElement.removeAttribute("data-accent");
    applyStoredTheme();
    expect(currentAccent()).toBe("violet");
    expect(document.documentElement.getAttribute("data-accent")).toBe("violet");
    setTheme("light");
    expect(document.documentElement.getAttribute("data-accent")).toBe("violet");
    setAccent("mint");
    expect(document.documentElement.hasAttribute("data-accent")).toBe(false);
  });

  it("a garbage stored value reads as Mint", () => {
    localStorage.setItem("accent_v2", "chartreuse");
    expect(currentAccent()).toBe("mint");
  });

  it("every accent has its own light-theme shades in the stylesheet, and each pair clears 4.5:1", () => {
    const css = readFileSync("src/styles.css", "utf8");
    const lum = (h: string) => {
      const c = [0, 2, 4].map((i) => parseInt(h.slice(1 + i, 3 + i), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const grounds = { dark: ["#060d0b", "#0b1613", "#0f1d18"], light: ["#eef2f0", "#f9fbfa", "#e6ece9"] };
    for (const a of ["ice", "lime", "violet"]) {
      for (const theme of ["dark", "light"] as const) {
        const sel = theme === "dark" ? `:root[data-accent="${a}"] {` : `:root[data-theme="light"][data-accent="${a}"] {`;
        const at = css.indexOf(sel);
        expect(at, sel).toBeGreaterThan(0);
        const block = css.slice(at, css.indexOf("}", at));
        const v = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6})`).exec(block)![1];
        for (const g of grounds[theme]) expect(ratio(v("ember-text"), g), `${a} ${theme} text on ${g}`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(v("ember-ink"), v("ember")), `${a} ${theme} ink on fill`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(v("ember-ink"), v("ember-hover")), `${a} ${theme} ink on hover`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
