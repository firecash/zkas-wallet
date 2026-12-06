import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

// The shared PIN sheet of "Require PIN for payments and keys": a protected action in a view-only
// session shows it over the screen that asked (the screen stays mounted), with the typed field
// only, and the action continues once the PIN opens the seal.
const SEED = "77".repeat(32);
const PIN = "975310";
const SLOW = { timeout: 15_000 };

describe("PIN sheet", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });
  afterEach(cleanup);

  it("asks over the screen, refuses a wrong PIN, and lets the action through on the right one", async () => {
    localStorage.setItem("device_seed_tok", SEED);
    localStorage.setItem("wallet_token", "tok");
    const applock = await import("../src/applock");
    const policy = await import("../src/pinpolicy");
    policy._resetPinPolicyForTests();
    policy.installPinPolicy(async (s) => ({ fvk: `fvk-${s.slice(0, 4)}`, address: "zkas:a" }));
    await applock.enableLock(PIN, "pin");
    await applock.enableViewPolicy(PIN, { graceMin: 0 });
    expect(applock.seedsHeld()).toBe(false);
    await import("../src/i18n"); // the fresh react-i18next instance needs the catalogue (resetModules)
    const { PinPromptHost } = await import("../src/PinPrompt");
    render(
      <>
        <div>Send form stays here</div>
        <PinPromptHost />
      </>,
    );
    let lease: Awaited<ReturnType<typeof policy.protect>> | null = null;
    let done = false;
    void policy.protect("send", { amountSompi: 100_000_000n }).then((l) => {
      lease = l;
      done = true;
    });
    await screen.findByText("Type your PIN to send");
    // A4 F32: the fingerprint sentence shows only where a fingerprint is enrolled (none here).
    expect(screen.queryByText("Fingerprint opens your wallet. Moving money or revealing keys needs your PIN.")).toBeNull();
    expect(screen.getByText("Send form stays here")).toBeTruthy();
    expect(screen.queryByText(/use fingerprint/i)).toBeNull();

    const field = () => document.querySelector('.pin-prompt input[type="password"]') as HTMLInputElement;
    fireEvent.change(field(), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("Wrong PIN.", undefined, SLOW);
    expect(done).toBe(false);
    expect(applock.seedsHeld()).toBe(false);

    fireEvent.change(field(), { target: { value: PIN } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(done).toBe(true), SLOW);
    // The sheet stays mounted for its 220 ms exit, then is gone.
    await waitFor(() => expect(screen.queryByText("Type your PIN to send")).toBeNull());
    expect(applock.unlockedDeviceSeed()).toBe(SEED);
    lease!.release();
    expect(applock.seedsHeld()).toBe(false);
  });

  it("Cancel ends the action without the seed", async () => {
    localStorage.setItem("device_seed_tok", SEED);
    localStorage.setItem("wallet_token", "tok");
    const applock = await import("../src/applock");
    const policy = await import("../src/pinpolicy");
    policy._resetPinPolicyForTests();
    policy.installPinPolicy(async (s) => ({ fvk: `fvk-${s.slice(0, 4)}`, address: "zkas:a" }));
    await applock.enableLock(PIN, "pin");
    await applock.enableViewPolicy(PIN, { graceMin: 0 });
    await import("../src/i18n"); // the fresh react-i18next instance needs the catalogue (resetModules)
    const { PinPromptHost } = await import("../src/PinPrompt");
    render(<PinPromptHost />);
    let outcome = "";
    void policy.protect("vote").then(
      () => (outcome = "ran"),
      (e) => (outcome = e instanceof policy.PinCancelled ? "cancelled" : "other"),
    );
    await screen.findByText("Type your PIN to vote");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(outcome).toBe("cancelled"));
    expect(applock.seedsHeld()).toBe(false);
  });
});
