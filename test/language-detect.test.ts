import { describe, it, expect, afterEach, vi } from "vitest";
import { matchLanguage, detectLanguage, LANGUAGES } from "../src/i18n";

// The wallet opens in the device's language on every build type: a browser or PWA (navigator),
// the Android WebView (the app's locale, which can arrive as a Java tag), Tauri's WebView2 /
// WKWebView / WebKitGTK, iPhone Safari.
describe("device language on first open", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("maps regional and script variants to the language we ship", () => {
    const cases: [string, string][] = [
      ["pt-PT", "pt-BR"], ["pt", "pt-BR"], ["zh-HK", "zh-TW"], ["zh-Hant-HK", "zh-TW"], ["zh-MO", "zh-TW"], ["zh-SG", "zh-CN"], ["zh-Hans-CN", "zh-CN"], ["zh", "zh-CN"],
      ["de-AT", "de"], ["es-419", "es"], ["fr-CA", "fr"], ["ar-EG", "ar"], ["fa-AF", "fa"], ["ur-IN", "ur"], ["sw-TZ", "sw"], ["ms-MY", "ms"], ["bn-IN", "bn"],
      ["in-ID", "id"], ["in", "id"], ["id_ID", "id"], ["prs-AF", "fa"], ["yue-HK", "zh-TW"], ["zsm", "ms"], ["EN-us", "en"], ["uk-UA", "uk"],
    ];
    for (const [tag, want] of cases) expect([tag, matchLanguage(tag)]).toEqual([tag, want]);
    for (const l of LANGUAGES) expect(matchLanguage(l.code)).toBe(l.code);
    expect(matchLanguage("sr-Latn-RS")).toBeNull();
    expect(matchLanguage("")).toBeNull();
  });

  it("takes the first shipped language from the device list, skipping ones we do not ship", () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["sr-Latn-RS", "de-CH", "en-US"]);
    expect(detectLanguage()).toBe("de");
  });

  it("uses navigator.language when navigator.languages is empty (some Android WebViews)", () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue([]);
    vi.spyOn(navigator, "language", "get").mockReturnValue("ru-RU");
    expect(detectLanguage()).toBe("ru");
  });

  it("a saved choice wins over the device", () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["ja-JP"]);
    localStorage.setItem("lang", "fr");
    expect(detectLanguage()).toBe("fr");
  });
});
