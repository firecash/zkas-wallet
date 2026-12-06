import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import "../src/i18n";
import { Sheet, WORKSPACE_HOST_ID } from "../src/components/Sheet";

// The one sheet (Send, Receive, a payment's details, the PIN prompt): every way of closing
// goes through one guarded path, and the sheet stays mounted for its 220 ms exit.
function Host({ canClose, onClosed }: { canClose?: () => boolean; onClosed?: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(true)}>open</button>
      <Sheet
        open={open}
        label="Test sheet"
        canClose={canClose}
        onClose={() => {
          onClosed?.();
          setOpen(false);
        }}
      >
        <input aria-label="field" />
        <p>sheet body</p>
      </Sheet>
    </>
  );
}

describe("Sheet", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.classList.remove("reduced-effects");
  });

  it("is a modal dialog with a scrim, and locks the page scroll while open", () => {
    render(<Host />);
    const dialog = screen.getByRole("dialog", { name: "Test sheet" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.querySelector(".sheet-scrim")).not.toBeNull();
    expect(document.documentElement.classList.contains("sheet-open")).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("the close button, the scrim, Escape and Android Back all close it, after a 220 ms exit", () => {
    const ways: Array<() => void> = [
      () => fireEvent.click(screen.getByRole("button", { name: "Close" })),
      () => fireEvent.click(document.querySelector(".sheet-scrim")!),
      () => fireEvent.keyDown(window, { key: "Escape" }),
      () => window.dispatchEvent(new Event("zkas:back", { cancelable: true })),
    ];
    for (const close of ways) {
      const closed = vi.fn();
      render(<Host onClosed={closed} />);
      act(() => close());
      // Leaving: still mounted, marked closing, not yet reported closed.
      expect(document.querySelector(".action-sheet-wrap.closing")).not.toBeNull();
      expect(closed).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(219));
      expect(screen.queryByText("sheet body")).not.toBeNull();
      act(() => void vi.advanceTimersByTime(2));
      expect(closed).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("sheet body")).toBeNull();
      expect(document.documentElement.classList.contains("sheet-open")).toBe(false);
      cleanup();
    }
  });

  it("refuses every close while a payment is being sent", () => {
    const closed = vi.fn();
    let busy = true;
    render(<Host canClose={() => !busy} onClosed={closed} />);
    act(() => void fireEvent.click(screen.getByRole("button", { name: "Close" })));
    act(() => void fireEvent.click(document.querySelector(".sheet-scrim")!));
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    act(() => void window.dispatchEvent(new Event("zkas:back", { cancelable: true })));
    act(() => void vi.advanceTimersByTime(1000));
    expect(closed).not.toHaveBeenCalled();
    expect(document.querySelector(".action-sheet-wrap.closing")).toBeNull();
    expect(screen.getByText("sheet body")).toBeTruthy();
    busy = false;
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    act(() => void vi.advanceTimersByTime(221));
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("closes at once when motion is reduced", () => {
    document.body.classList.add("reduced-effects");
    const closed = vi.fn();
    render(<Host onClosed={closed} />);
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("sheet body")).toBeNull();
  });

  it("keeps Tab inside the sheet", () => {
    render(<Host />);
    const dialog = screen.getByRole("dialog");
    const items = dialog.querySelectorAll<HTMLElement>("button, input");
    // jsdom lays nothing out, so every control reads as hidden; the trap still holds the focus in.
    (items[items.length - 1] as HTMLElement).focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("on a desktop-width wallet home it renders in the workspace column, with no scrim", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("min-width: 1100px"), media: q, addEventListener() {}, removeEventListener() {} }));
    const host = document.createElement("div");
    host.id = WORKSPACE_HOST_ID;
    document.body.appendChild(host);
    // jsdom has no layout: say the host is laid out.
    Object.defineProperty(host, "offsetParent", { configurable: true, get: () => document.body });
    render(<Host />);
    expect(host.querySelector(".action-sheet.is-panel")).not.toBeNull();
    expect(document.querySelector(".sheet-scrim")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.documentElement.classList.contains("sheet-open")).toBe(false);
    // Its way back names the list it replaced.
    expect(screen.getByRole("button", { name: "History" })).toBeTruthy();
    host.remove();
  });
});
