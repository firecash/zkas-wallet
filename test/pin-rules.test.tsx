// rc34 audit P2-15, P2-16: PINs are at least 6 digits, but the lock screen's OK key was enabled
// at 4 (a short entry used up a free try), and a PIN was never checked to be digits only (one
// with a letter cannot be typed on the pad, which leaves only "Erase this device").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("wallet_token", "tok");
  localStorage.setItem("device_seed_tok", "22".repeat(32));
  vi.resetModules();
});
const realMatchMedia = window.matchMedia;
afterEach(() => {
  cleanup();
  window.matchMedia = realMatchMedia;
});

describe("PIN rules", () => {
  it("the pad's OK key stays off until 6 digits", async () => {
    const m = await import("../src/applock");
    await m.enableLock("135790", "pin");
    m.lock();
    // A phone: the PIN pad shows for a coarse pointer.
    window.matchMedia = ((q: string) => ({ matches: q.includes("coarse"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
    const { AppLockScreen } = await import("../src/AppLockScreen");
    render(<AppLockScreen onUnlocked={() => {}} />);
    const ok = await screen.findByRole("button", { name: "Unlock" }, { timeout: 10_000 });
    for (const d of ["1", "3", "5", "7"]) fireEvent.click(document.querySelector(`[data-key="${d}"]`)!);
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(document.querySelector('[data-key="9"]')!);
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(document.querySelector('[data-key="0"]')!);
    expect((ok as HTMLButtonElement).disabled).toBe(false);
  });

  it("a PIN with a letter in it is refused when the lock is set", async () => {
    const { AppLockSetting } = await import("../src/App");
    render(<AppLockSetting />);
    fireEvent.click(screen.getByRole("button", { name: "Set a PIN or passphrase" }));
    const [a, b] = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]'));
    fireEvent.change(a, { target: { value: "12345a" } });
    fireEvent.change(b, { target: { value: "12345a" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on app lock" }));
    await screen.findByText("Use at least 6 digits.");
    const { isLockEnabled } = await import("../src/applock");
    expect(isLockEnabled()).toBe(false);
  });
});
