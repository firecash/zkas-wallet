import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { Activity } from "react";
import { render, cleanup, act } from "@testing-library/react";
import "../src/i18n";
import { LiveFrame } from "../src/pages/Explorer";

// Owner, 9 Dec (rc35 desktop): Explore said "Live view unavailable". Explore is kept in a hidden
// <Activity> while another tab is shown, and its live frame is kept loaded (paused), not reloaded.
// Shown again, React runs the screen's effects again, and one of them marked the frame "not loaded":
// the frame, already loaded, never fires load again, so it stayed invisible and the note came 6 s
// later, until a fresh frame 20 s on.

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const frame = () => document.querySelector("iframe.explorer-live-frame") as HTMLIFrameElement | null;
const box = () => document.querySelector(".explorer-live-box");
const note = () => document.querySelector(".explorer-live-down");

function Screen({ shown }: { shown: boolean }) {
  return (
    <Activity mode={shown ? "visible" : "hidden"}>
      <LiveFrame title="Live" />
    </Activity>
  );
}

describe("the kept live frame", () => {
  it("is still shown, loaded, when Explore is shown again after another tab", async () => {
    const view = render(<Screen shown />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const f = frame();
    expect(f).not.toBeNull();
    await act(async () => {
      f!.dispatchEvent(new Event("load"));
      // The live page announces itself once it runs (15 Dec); a frame that never does gets the note.
      window.dispatchEvent(new MessageEvent("message", { data: { type: "zkas:frame-ready" }, origin: "https://explorer.zkas.info", source: f!.contentWindow }));
    });
    expect(box()!.classList.contains("loaded")).toBe(true);

    view.rerender(<Screen shown={false} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    view.rerender(<Screen shown />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });
    expect(frame()).toBe(f); // the same frame, not reloaded
    expect(box()!.classList.contains("loaded")).toBe(true);
    expect(note()).toBeNull();
  });
});
