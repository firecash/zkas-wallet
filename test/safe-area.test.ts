import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// Status bar: a sheet that fills the screen keeps its top (and its close button) below the
// status bar on every platform that reports the inset.
describe("full-screen sheets clear the status bar", () => {
  const css = readFileSync("src/styles.css", "utf8");
  it("the recovery phrase sheet pads its top by the safe area", () => {
    expect(css).toMatch(/\.action-sheet-wrap\.backup-sheet > \.action-sheet\.full \{[^}]*padding-top: calc\(10px \+ env\(safe-area-inset-top\)\)/);
  });
  it("a full sheet leaves the safe area above it", () => {
    expect(css).toMatch(/\.action-sheet\.full \{[^}]*100dvh - 12px - env\(safe-area-inset-top\)/);
  });
  it("Android 15 lays the WebView out between the system bars", () => {
    const java = readFileSync("android/app/src/main/java/com/firecash/wallet/MainActivity.java", "utf8");
    expect(java).toMatch(/keepWebViewClearOfSystemBars\(\);/);
    expect(java).toMatch(/Type\.systemBars\(\) \| androidx\.core\.view\.WindowInsetsCompat\.Type\.displayCutout\(\)/);
    expect(java).toMatch(/Type\.ime\(\)/);
  });
});
