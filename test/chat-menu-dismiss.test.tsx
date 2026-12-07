import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, cleanup, act } from "@testing-library/react";
import { MessageMenu, menuTouchInside } from "../src/ChatSheets";
import type { ChatMessage } from "../src/chatclient";

// Telegram's message menu: the FIRST touch anywhere outside it closes it (no arming delay for
// closing), the click that touch produces is eaten by the dimmed layer instead of pressing what
// is underneath, and the reaction bar and command card keep working.
const msg = {
  id: "m1",
  pubkey: "b".repeat(64),
  created_at: 1,
  kind: 1,
  tags: [],
  content: "hello",
  sig: "",
  mine: false,
  person: { pubkey: "b".repeat(64), name: "Bob", hue: 10, fingerprint: "1234", muted: false },
} as unknown as ChatMessage;

function setup(extra: Partial<Parameters<typeof MessageMenu>[0]> = {}) {
  const h = { onClose: vi.fn(), onReact: vi.fn(), onReply: vi.fn(), onCopy: vi.fn() };
  const noop = () => {};
  render(
    <MessageMenu
      message={msg}
      anchor={{ top: 300, bottom: 340, left: 50, right: 200, mine: false, first: true }}
      preview={<div className="chat-bubble">hello</div>}
      onClose={h.onClose}
      onReply={h.onReply}
      onReact={h.onReact}
      onDm={noop}
      onTip={noop}
      onProfile={noop}
      onMute={noop}
      onReport={noop}
      onCopy={h.onCopy}
      onRetry={noop}
      {...extra}
    />,
  );
  const scrim = document.querySelector(".chat-menu-scrim") as HTMLElement;
  return { h, scrim };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("chat message menu: closing", () => {
  it("knows the menu from the rest", () => {
    const { scrim } = setup();
    expect(menuTouchInside(scrim)).toBe(false);
    expect(menuTouchInside(document.querySelector(".chat-menu-lift"))).toBe(false);
    expect(menuTouchInside(document.querySelector(".chat-menu-stack"))).toBe(false);
    expect(menuTouchInside(document.querySelector(".chat-reaction-pick"))).toBe(true);
    expect(menuTouchInside(document.querySelector(".chat-menu-row"))).toBe(true);
  });

  it("a touch outside closes at once, before any arming delay, and its click is eaten", () => {
    vi.useFakeTimers();
    const { h, scrim } = setup();
    const under = vi.fn();
    document.body.addEventListener("click", under);
    fireEvent.pointerDown(scrim, { clientX: 10, clientY: 10, pointerType: "touch" });
    expect(scrim.classList.contains("closing")).toBe(true);
    fireEvent.pointerUp(scrim, { clientX: 10, clientY: 10, pointerType: "touch" });
    fireEvent.click(scrim);
    expect(h.onClose).toHaveBeenCalledTimes(1);
    expect(under).not.toHaveBeenCalled();
    document.body.removeEventListener("click", under);
  });

  it("the empty space inside the stack's box and the lifted message are outside", () => {
    const { h } = setup();
    const stack = document.querySelector(".chat-menu-stack") as HTMLElement;
    fireEvent.pointerDown(stack, { pointerType: "touch" });
    fireEvent.click(stack);
    expect(h.onClose).toHaveBeenCalledTimes(1);
    cleanup();
    const again = setup();
    const lift = document.querySelector(".chat-menu-lift") as HTMLElement;
    fireEvent.pointerDown(lift, { pointerType: "touch" });
    fireEvent.click(lift);
    expect(again.h.onClose).toHaveBeenCalledTimes(1);
  });

  it("a drag on the dimmed layer (a scroll) closes without waiting for a click", () => {
    vi.useFakeTimers();
    const { h, scrim } = setup();
    fireEvent.pointerDown(scrim, { clientX: 100, clientY: 100, pointerType: "touch" });
    fireEvent.pointerUp(scrim, { clientX: 100, clientY: 300, pointerType: "touch" });
    act(() => { vi.advanceTimersByTime(5); });
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });

  it("a tap whose click never comes still closes", () => {
    vi.useFakeTimers();
    const { h, scrim } = setup();
    fireEvent.pointerDown(scrim, { clientX: 100, clientY: 100, pointerType: "touch" });
    fireEvent.pointerUp(scrim, { clientX: 100, clientY: 100, pointerType: "touch" });
    act(() => { vi.advanceTimersByTime(450); });
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });

  it("a touch on the reaction bar does not close, and the reaction runs once armed", () => {
    vi.useFakeTimers();
    const { h } = setup();
    act(() => { vi.advanceTimersByTime(400); });
    const pick = document.querySelectorAll(".chat-reaction-pick")[1] as HTMLElement;
    fireEvent.pointerDown(pick, { pointerType: "touch" });
    fireEvent.click(pick);
    expect(h.onClose).not.toHaveBeenCalled();
    expect(h.onReact).toHaveBeenCalledWith("🔥");
  });

  it("a command row ignores the release of the press that opened the menu", () => {
    vi.useFakeTimers();
    const { h } = setup();
    const reply = document.querySelector(".chat-menu-row") as HTMLElement;
    fireEvent.click(reply);
    expect(h.onReply).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(400); });
    fireEvent.click(reply);
    expect(h.onReply).toHaveBeenCalledTimes(1);
  });

  it("marks the reaction already mine", () => {
    setup({ chosen: ["+"] });
    const first = document.querySelector(".chat-reaction-pick") as HTMLElement;
    expect(first.classList.contains("chosen")).toBe(true);
    expect(first.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("chat message menu: long press", () => {
  it("the platform's long-press context menu, arriving after the hold opened the menu, does not close it", () => {
    const { h, scrim } = setup();
    // Android: the hold (420 ms) opened the menu, then ~500 ms the long press lands here.
    fireEvent.contextMenu(scrim);
    expect(h.onClose).not.toHaveBeenCalled();
  });

  it("a right-click that starts on the dimmed layer still closes it", () => {
    const { h, scrim } = setup();
    fireEvent.pointerDown(scrim, { button: 2, pointerType: "mouse", clientX: 5, clientY: 5 });
    fireEvent.contextMenu(scrim);
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });
});

describe("chat message menu: the press that opened it", () => {
  it("its click, landing on the dimmed layer after the hold opened the menu, neither closes nor runs a row", () => {
    vi.useFakeTimers();
    const { h, scrim } = setup();
    // released at ~450 ms: the menu is open, Android has not called it a long press yet, so the
    // platform sends a click to whatever is under the finger now
    act(() => { vi.advanceTimersByTime(500); });
    fireEvent.click(scrim, { detail: 1 });
    expect(h.onClose).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector(".chat-menu-row") as HTMLElement, { detail: 1 });
    expect(h.onReply).not.toHaveBeenCalled();
    // a real tap afterwards still works
    fireEvent.pointerDown(scrim, { pointerType: "touch", clientX: 3, clientY: 3 });
    fireEvent.click(scrim, { detail: 1 });
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });
});
