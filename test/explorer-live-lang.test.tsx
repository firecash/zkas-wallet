import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import i18n, { applyLanguage } from "../src/i18n";
import { LiveFrame } from "../src/pages/Explorer";

// Explore's live view (the ZKas vs Zcash pool card) was English in every language: the frame URL
// carried no language (audit P2-12). It now passes the app's language, and a change of language
// loads the frame again in the new one.

beforeEach(async () => {
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => true);
  await applyLanguage("en");
  vi.useFakeTimers();
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await applyLanguage("en");
});

const frame = () => document.querySelector("iframe.explorer-live-frame") as HTMLIFrameElement | null;
const langOf = (f: HTMLIFrameElement | null) => (f ? new URL(f.src).searchParams.get("lang") : null);

describe("live view language", () => {
  it("passes the app's language and reloads the frame when it changes", async () => {
    render(<LiveFrame title="Live" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const first = frame();
    expect(first).not.toBeNull();
    expect(new URL(first!.src).searchParams.get("embed")).toBe("pools");
    // The frame waits for zkas:frame-ready; its own URL keeps a cached live.html without it out.
    expect(new URL(first!.src).searchParams.get("ready")).toBe("1");
    expect(langOf(first)).toBe("en");

    await act(async () => {
      await i18n.changeLanguage("ar");
    });
    const second = frame();
    expect(langOf(second)).toBe("ar");
    // A new frame element (its key changed), not the old one pointed elsewhere.
    expect(second).not.toBe(first);

    await act(async () => {
      await i18n.changeLanguage("zh-TW");
    });
    expect(langOf(frame())).toBe("zh-TW");
  });
});
