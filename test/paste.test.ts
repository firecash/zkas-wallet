import { afterEach, describe, expect, it, vi } from "vitest";
import { pasteText } from "../src/lib/utils";

// The bug this exists for: Android's WebView does not implement clipboard READ, so the
// web path can never work there — and the app shipped THREE clipboard readers, only one
// of which was fixed. The Paste button used a private copy in App.tsx and kept failing
// with "this browser won't share the clipboard" in an app that is not a browser.
describe("reading the clipboard in the native shell", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("asks the platform plugin when running natively", async () => {
    const read = vi.fn().mockResolvedValue({ value: "  zkas:pqabc  " });
    vi.doMock("@capacitor/clipboard", () => ({ Clipboard: { read } }));
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
    // Re-import so the mock applies to the dynamic import inside pasteText.
    const { pasteText: nativePaste } = await import("../src/lib/utils");
    await expect(nativePaste()).resolves.toEqual({ ok: true, text: "zkas:pqabc" });
    expect(read).toHaveBeenCalled();
  });

  it("reports an empty clipboard as empty, not as a failure", async () => {
    vi.doMock("@capacitor/clipboard", () => ({ Clipboard: { read: vi.fn().mockResolvedValue({ value: "   " }) } }));
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
    const { pasteText: nativePaste } = await import("../src/lib/utils");
    await expect(nativePaste()).resolves.toEqual({ ok: false, reason: "empty" });
  });

  // In a real browser the standard api is still the right one.
  it("uses the web clipboard when not native", async () => {
    vi.stubGlobal("Capacitor", undefined);
    vi.stubGlobal("navigator", { clipboard: { readText: vi.fn().mockResolvedValue("zkas:pqweb") } });
    await expect(pasteText()).resolves.toEqual({ ok: true, text: "zkas:pqweb" });
  });

  // The real Android plugin REJECTS on an empty clipboard ("There is no data on the clipboard")
  // rather than answering "". That fell through to the WebView's clipboard, which never answers,
  // and an empty clipboard was reported as "this browser won't share the clipboard".
  it("an empty clipboard on Android is empty, and the WebView is never asked", async () => {
    vi.doMock("@capacitor/clipboard", () => ({ Clipboard: { read: vi.fn().mockRejectedValue(new Error("There is no data on the clipboard")) } }));
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
    const readText = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
    vi.stubGlobal("navigator", { clipboard: { readText } });
    const { pasteText: nativePaste } = await import("../src/lib/utils");
    await expect(nativePaste()).resolves.toEqual({ ok: false, reason: "empty" });
    expect(readText).not.toHaveBeenCalled();
  });

  it("a shell without the clipboard plugin still tries the web clipboard", async () => {
    vi.doMock("@capacitor/clipboard", () => ({ Clipboard: { read: vi.fn().mockRejectedValue(Object.assign(new Error("\"Clipboard\" plugin is not implemented on android"), { code: "UNIMPLEMENTED" })) } }));
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
    vi.stubGlobal("navigator", { clipboard: { readText: vi.fn().mockResolvedValue("zkas:pqweb") } });
    const { pasteText: nativePaste } = await import("../src/lib/utils");
    await expect(nativePaste()).resolves.toEqual({ ok: true, text: "zkas:pqweb" });
  });
});
