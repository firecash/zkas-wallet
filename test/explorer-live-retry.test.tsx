import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import "../src/i18n";
import { LiveFrame } from "../src/pages/Explorer";

// Explore's live view gave up for the whole session: after 6 s it REMOVED the frame mid-load on a
// slow phone, and the flag that said so was never reset, so "Live view unavailable" stayed until
// the app restarted. The same when the app opened offline.

let online = true;
beforeEach(() => {
  online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const frame = () => document.querySelector("iframe.explorer-live-frame") as HTMLIFrameElement | null;
const note = () => document.querySelector(".explorer-live-down");

describe("live view", () => {
  it("keeps loading under the note on a slow start, and the note goes when it loads", async () => {
    render(<LiveFrame title="Live" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(frame()).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_500);
    });
    expect(note()).not.toBeNull();
    // Still there, still loading.
    const f = frame();
    expect(f).not.toBeNull();
    await act(async () => {
      f!.dispatchEvent(new Event("load"));
    });
    expect(note()).toBeNull();
  });

  it("tries again by itself, with growing waits", async () => {
    render(<LiveFrame title="Live" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const first = frame();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(21_000);
    });
    // A fresh frame: the first attempt was replaced.
    expect(frame()).not.toBeNull();
    expect(frame()).not.toBe(first);
  });

  it("an offline start waits, then loads when the device is back online", async () => {
    online = false;
    render(<LiveFrame title="Live" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(note()).not.toBeNull();
    expect(frame()).toBeNull();
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(frame()).not.toBeNull();
    expect(note()).toBeNull();
  });

  it("shown again after being hidden, it starts over instead of keeping the note", async () => {
    render(<LiveFrame title="Live" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_500);
    });
    expect(note()).not.toBeNull();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(note()).toBeNull();
    expect(frame()).not.toBeNull();
  });
});

// Owner, 9 Dec: Explore took ~5 s to show the network on every visit, because the frame was emptied
// whenever Explore was hidden and reloaded from scratch. Once loaded it now stays, paused.
describe("a loaded live view is kept, paused, never reloaded", () => {
  it("hidden and shown again: the same frame, told it cannot be seen and then that it can", async () => {
    const { unmount } = render(<LiveFrame title="Live" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const f = frame()!;
    expect(f).not.toBeNull();
    const posted: unknown[] = [];
    vi.spyOn(f.contentWindow!, "postMessage").mockImplementation((m: unknown) => void posted.push(m));
    await act(async () => {
      f.dispatchEvent(new Event("load"));
    });
    const src = f.getAttribute("src");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(frame()).toBe(f);
    expect(f.getAttribute("src")).toBe(src);
    expect(posted).toContainEqual({ type: "zkas:frame-visible", visible: false });
    hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(frame()).toBe(f);
    expect(posted[posted.length - 1]).toEqual({ type: "zkas:frame-visible", visible: true });
    unmount();
  });
});

// Owner, 1.0.52 desktop, 15 Dec: no live view on the Mac, and no note either. The live page's
// `frame-ancestors *` does not cover the macOS app's tauri://localhost, so WebKit refused the page
// and still fired load: an empty box for good. The page now says it runs; a frame that loaded but
// never says so gets the note and the link.
describe("a frame that loaded but never runs", () => {
  const ready = (f: HTMLIFrameElement, origin = "https://explorer.zkas.info") =>
    window.dispatchEvent(new MessageEvent("message", { data: { type: "zkas:frame-ready" }, origin, source: f.contentWindow }));
  const box = () => document.querySelector(".explorer-live-box");

  it("refused (load fired, no word from the page): the note and the link, not an empty box", async () => {
    render(<LiveFrame title="Live" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const f = frame()!;
    await act(async () => {
      f.dispatchEvent(new Event("load"));
    });
    expect(note()).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_500);
    });
    expect(note()).not.toBeNull();
    expect(box()!.classList.contains("loaded")).toBe(false);
    expect(frame()).toBe(f);
  });

  it("running (the page says so): no note, shown", async () => {
    render(<LiveFrame title="Live" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const f = frame()!;
    await act(async () => {
      f.dispatchEvent(new Event("load"));
      ready(f);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_500);
    });
    expect(note()).toBeNull();
    expect(box()!.classList.contains("loaded")).toBe(true);
  });

  it("a ready message from another origin does not count", async () => {
    render(<LiveFrame title="Live" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const f = frame()!;
    await act(async () => {
      f.dispatchEvent(new Event("load"));
      ready(f, "https://evil.example");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_500);
    });
    expect(note()).not.toBeNull();
  });
});

describe("explore words", () => {
  it("ages go on to days, a moment already past reads as past, and a failed lookup is said plainly", async () => {
    vi.useRealTimers();
    const { __explorerText: x } = await import("../src/pages/Explorer");
    const { ExplorerError } = await import("../src/api/explorer");
    const now = Date.now();
    expect(x.ago(Math.floor(now / 1000) - 3 * 86_400)).toBe("3d ago");
    expect(x.ago(Math.floor(now / 1000) - 5 * 3_600)).toBe("5h ago");
    expect(x.until(Math.floor(now / 1000) - 600)).toBe("10 minutes ago");
    expect(x.until(Math.floor(now / 1000) + 4 * 86_400)).toBe("in 4 days");
    expect(x.lookupFailure(new ExplorerError("Not Found", 404))).toMatch(/nothing with this id/);
    expect(x.lookupFailure(new DOMException("The operation was aborted.", "AbortError"))).toMatch(/could not be reached/);
    expect(x.lookupFailure(new ExplorerError("Bad Gateway", 502))).not.toMatch(/Gateway/);
  });
});
