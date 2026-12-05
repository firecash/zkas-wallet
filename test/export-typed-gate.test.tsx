import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

// Exporting the encrypted backup and showing the viewing key hand the wallet (or
// its whole payment history) off the device. With an app lock set they now ask for
// the TYPED PIN/passphrase, the same as showing the recovery phrase; an app that is
// merely open (a fingerprint opens it) is not enough. Without a lock: unchanged.
const SEED = "22".repeat(32);
const PIN = "135790";

async function seedDevice(locked: boolean) {
  localStorage.setItem("device_seed_tok", SEED);
  localStorage.setItem("wallet_token", "tok");
  if (locked) {
    const m = await import("../src/applock");
    await m.enableLock(PIN, "pin"); // the session stays unlocked, as after opening the app
    expect(m.isUnlocked()).toBe(true);
  }
}

const backupForm = () => screen.queryByText("Backup passphrase");
// Every PIN check is a real PBKDF2 (600k) run, which takes seconds when the whole suite
// shares the CPU; the default 1 s wait timed out there and only there.
const SLOW = { timeout: 15_000 };

describe("typed PIN gate on exports", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });
  afterEach(cleanup);

  it("backup export: an unlocked app still asks for the typed PIN before the export form", async () => {
    await seedDevice(true);
    const { DeviceSeedBackup } = await import("../src/App");
    render(<DeviceSeedBackup />);
    await screen.findByText(/A backup file holds your whole wallet/, undefined, SLOW);
    expect(backupForm()).toBeNull();
    // No fingerprint shortcut is offered on this gate.
    expect(screen.queryByText(/fingerprint/i)).toBeNull();

    fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("Wrong PIN.", undefined, SLOW);
    expect(backupForm()).toBeNull();

    fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: PIN } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(backupForm()).not.toBeNull(), SLOW);
  });

  it("backup export with no app lock: the form shows straight away, as before", async () => {
    await seedDevice(false);
    const { DeviceSeedBackup } = await import("../src/App");
    render(<DeviceSeedBackup />);
    await waitFor(() => expect(backupForm()).not.toBeNull(), SLOW);
    expect(screen.queryByText(/A backup file holds your whole wallet/)).toBeNull();
  });

  it("viewing key: asks for the typed PIN before anything is shown", async () => {
    await seedDevice(true);
    const { WatchOnAnotherDevice } = await import("../src/App");
    render(<WatchOnAnotherDevice status={{ address: null } as never} />);
    fireEvent.click(screen.getByRole("button", { name: "Show view-only key" }));
    await screen.findByText(/The view-only key shows every payment/, undefined, SLOW);
    expect(screen.queryByRole("button", { name: "Show view-only key" })).toBeNull();
    fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: "999999" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("Wrong PIN.", undefined, SLOW);
    // Cancel returns to the button without revealing anything.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Show view-only key" })).toBeTruthy();
  });

  it("the gate is the throttled unlock(): during a wait it does not check, and says so", async () => {
    await seedDevice(true);
    localStorage.setItem("app_lock_v2_attempts", JSON.stringify({ failures: 5, at: Date.now() }));
    const { DeviceSeedBackup } = await import("../src/App");
    render(<DeviceSeedBackup />);
    await screen.findByText(/Try again in 0:(30|29)/, undefined, SLOW);
    fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: PIN } });
    expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
