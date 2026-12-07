import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { exportFile, exportMessage } from "../src/exportfile";

// The bug these guard against: exporting was an `<a download>` click, which a browser
// honours and a Capacitor/Tauri WebView silently ignores. The button "worked" and
// produced nothing, with no error — so the tests that matter are the ones asserting
// something ALWAYS happens, and that we report which thing.

const origShare = (navigator as Navigator & { share?: unknown }).share;
const origCanShare = (navigator as Navigator & { canShare?: unknown }).canShare;
const origClipboard = navigator.clipboard;

function setNav(props: Record<string, unknown>) {
  for (const [k, v] of Object.entries(props)) {
    Object.defineProperty(navigator, k, { value: v, configurable: true, writable: true });
  }
}

beforeEach(() => {
  setNav({ share: undefined, canShare: undefined, clipboard: undefined });
  // jsdom has no object URLs; the download path only needs these to not throw.
  globalThis.URL.createObjectURL = vi.fn(() => "blob:x");
  globalThis.URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  setNav({ share: origShare, canShare: origCanShare, clipboard: origClipboard });
  vi.restoreAllMocks();
});

// A plain browser (the jsdom default) downloads first: the file is what a web user
// expects, and every HTTPS browser has a clipboard, so any other order made the
// download unreachable and "Create backup file" quietly copied the backup instead.
describe("getting a file out of the wallet in a browser", () => {
  it("downloads the file even when share and clipboard exist", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn().mockResolvedValue(undefined);
    setNav({ share, canShare: () => true, clipboard: { writeText } });
    expect(await exportFile("a.csv", "text/csv", "x,y")).toBe("downloaded");
    expect(share).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
  });
});

// The native shells (Capacitor WebView, Tauri) ignore <a download>, so there the
// share sheet comes first and the clipboard is the fallback.
describe("getting a file out of the wallet in a native shell", () => {
  beforeEach(() => {
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the native share sheet when it can take a file", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    setNav({ share, canShare: () => true });
    expect(await exportFile("a.csv", "text/csv", "x,y")).toBe("shared");
    expect(share).toHaveBeenCalled();
  });

  // Dismissing the share sheet is a decision, not a failure. Treating it as failure
  // would quietly dump an encrypted wallet backup onto the clipboard of a user who
  // just chose not to export it.
  // ...and not as a save either (rc34 audit P1-5): "shared" here made the backup form say
  // "Backup written" when nothing was. It is reported as cancelled.
  it("treats a dismissed share sheet as cancelled, not as a reason to copy the backup", async () => {
    const err = Object.assign(new Error("cancelled"), { name: "AbortError" });
    const writeText = vi.fn().mockResolvedValue(undefined);
    setNav({ share: vi.fn().mockRejectedValue(err), canShare: () => true, clipboard: { writeText } });
    expect(await exportFile("b.json", "application/json", "{}")).toBe("cancelled");
    expect(writeText).not.toHaveBeenCalled();
    expect(exportMessage("cancelled", "b.json")).not.toBe(exportMessage("shared", "b.json"));
  });

  it("falls back to the clipboard when sharing is unavailable", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setNav({ clipboard: { writeText } });
    expect(await exportFile("c.csv", "text/csv", "hello")).toBe("copied");
    expect(writeText).toHaveBeenCalledWith("hello");
  });

  // The whole point: on a shell with neither share nor clipboard, it must still do
  // SOMETHING rather than return quietly having done nothing.
  it("always reports a route, never silently does nothing", async () => {
    const outcome = await exportFile("d.csv", "text/csv", "z");
    expect(["shared", "copied", "downloaded"]).toContain(outcome);
  });

  it("never claims a file was saved when it was only copied", () => {
    expect(exportMessage("copied", "w.json")).toMatch(/clipboard/i);
    expect(exportMessage("copied", "w.json")).not.toMatch(/downloads/i);
    expect(exportMessage("downloaded", "w.json")).toMatch(/downloads/i);
    expect(exportMessage("shared", "w.json")).toMatch(/save or send/i);
  });
});
