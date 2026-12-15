import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// B3 (A2 C4, C16): the wallet's tab row is gone on every width. Signatures and Wallet tools are
// Settings > Wallets > Advanced pages on EVERY platform, Android included (they were unreachable
// there), and the old links still land on them.
const app = readFileSync("src/App.tsx", "utf8");
const main = readFileSync("src/main.tsx", "utf8");

describe("Signatures and Wallet tools, everywhere", () => {
  it("Settings > Advanced reaches both, with no platform gate", () => {
    // One Advanced page since 15 Dec (it was Settings > Wallets > Advanced).
    const i = app.indexOf("case \"advanced\": {");
    expect(i).toBeGreaterThan(0);
    const page = app.slice(i, app.indexOf("break;", i));
    expect(page).toContain('openSettings("tools")');
    expect(page).toContain('openSettings("sign")');
    expect(page).not.toMatch(/isNative\(\)/);
    expect(app).toMatch(/case "tools":[\s\S]{0,200}<WalletTools status=\{status\} \/>/);
    expect(app).toMatch(/case "sign":[\s\S]{0,120}<Signatures status=\{status\} \/>/);
  });

  it("the old tab links open the Settings pages", () => {
    expect(app).toContain('tools: "#/settings?p=tools"');
    expect(app).toContain('signatures: "#/settings?p=sign"');
    expect(app).toContain('settings: "#/settings"');
    expect(main).toContain('<Route path="/tools" element={<Navigate to="/settings?p=tools" replace />} />');
  });

  it("no tab row and no per-pane back button remain", () => {
    expect(app).not.toContain('role="tablist"');
    expect(app).not.toContain("PhoneBackToWallet");
  });

  it("Settings is a nav item on every platform, the desktop rail included", () => {
    const i = main.indexOf("const pages = useMemo(() => [");
    const nav = main.slice(i, main.indexOf("], [android, desktop, t]);", i));
    expect(nav).toContain('{ path: "/settings", label: t("mainNav.settings"), icon: Settings }');
    // Not inside the desktop-only part.
    expect(nav.indexOf('path: "/settings"')).toBeLessThan(nav.indexOf("...(desktop"));
  });
});
