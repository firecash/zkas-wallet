import { readFileSync } from "node:fs";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";

// FLAG_SECURE on the screens that show a secret (Android), and the secret blurred
// whenever the window is away (everywhere).
const setSecure = vi.fn(async (_o: { secure: boolean }) => {});
vi.mock("@capacitor/core", async (orig) => {
  const real = (await orig()) as typeof import("@capacitor/core");
  return {
    ...real,
    Capacitor: { ...real.Capacitor, getPlatform: () => "android", isNativePlatform: () => false },
    registerPlugin: (name: string) => (name === "ScreenPrivacy" ? { setSecure } : real.registerPlugin(name)),
  };
});

describe("screen privacy", () => {
  beforeEach(() => {
    setSecure.mockClear();
    localStorage.clear();
  });
  afterEach(cleanup);

  it("holds FLAG_SECURE while any secret screen is open, and drops it with the last one", async () => {
    const { holdSecureScreen, secureScreenHolders } = await import("../src/screenprivacy");
    const a = holdSecureScreen();
    const b = holdSecureScreen();
    expect(setSecure.mock.calls).toEqual([[{ secure: true }]]);
    a();
    a(); // a second release of the same hold is ignored
    expect(secureScreenHolders()).toBe(1);
    expect(setSecure).toHaveBeenCalledTimes(1);
    b();
    expect(secureScreenHolders()).toBe(0);
    expect(setSecure.mock.calls[1]).toEqual([{ secure: false }]);
  });

  it("the unlock screen holds it while mounted", async () => {
    const { secureScreenHolders } = await import("../src/screenprivacy");
    const { AppLockScreen } = await import("../src/AppLockScreen");
    const r = render(<AppLockScreen onUnlocked={() => {}} />);
    expect(secureScreenHolders()).toBe(1);
    r.unmount();
    expect(secureScreenHolders()).toBe(0);
  });

  it("blurs while the window is away and clears on return", async () => {
    const { useConcealWhenAway } = await import("../src/screenprivacy");
    let focused = true;
    const spy = vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    function Secret() {
      const away = useConcealWhenAway();
      return <div data-testid="s" className={away ? "secret-concealed" : ""}>words</div>;
    }
    const r = render(<Secret />);
    expect(r.getByTestId("s").className).toBe("");
    focused = false;
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(r.getByTestId("s").className).toBe("secret-concealed");
    focused = true;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(r.getByTestId("s").className).toBe("");
    spy.mockRestore();
  });

  it("every screen that shows the recovery phrase, backup or viewing key asks for it", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    const body = (name: string) => {
      const i = app.search(new RegExp(`function ${name}\\(`));
      expect(i, name).toBeGreaterThan(0);
      return app.slice(i, i + 4000);
    };
    expect(body("SeedBackup")).toContain("useSecureScreen(true)");
    expect(body("RevealSeedCard")).toContain('useSecureScreen(step === "shown")');
    expect(body("DeviceSeedBackup")).toContain("useSecureScreen(true)");
    expect(body("WatchOnAnotherDevice")).toContain("useSecureScreen(!!key)");
    expect(body("RecoverWallet")).toContain("useSecureScreen(true)");
    expect(readFileSync("src/styles.css", "utf8")).toContain(".secret-concealed");
  });

  it("native side: the plugin sets FLAG_SECURE, is registered, and Android 13+ hides the switcher thumbnail", () => {
    const plugin = readFileSync("android/app/src/main/java/com/firecash/wallet/ScreenPrivacyPlugin.java", "utf8");
    const main = readFileSync("android/app/src/main/java/com/firecash/wallet/MainActivity.java", "utf8");
    expect(plugin).toContain('@CapacitorPlugin(name = "ScreenPrivacy")');
    expect(plugin).toContain("FLAG_SECURE");
    expect(main).toContain("registerPlugin(ScreenPrivacyPlugin.class)");
    expect(main).toContain("setRecentsScreenshotEnabled(false)");
  });
});
