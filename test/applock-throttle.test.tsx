import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

// Wrong-PIN throttle. The wait is enforced inside `unlock()`, so every screen that
// takes the PIN (lock screen, recovery phrase, export gates, turning the lock off,
// linking a fingerprint) gets it, whether or not it renders the countdown.
const SEED = "11".repeat(32);
const PIN = "135790";

async function lockedDevice() {
  localStorage.setItem("device_seed_tok", SEED);
  localStorage.setItem("wallet_token", "tok");
  const m = await import("../src/applock");
  await m.enableLock(PIN, "pin");
  m.lock();
  return m;
}

describe("wrong-PIN throttle", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("schedule: 4 free, then 30 s doubling per failure, capped at an hour", async () => {
    const { lockDelayMs } = await import("../src/applock");
    expect([0, 1, 2, 3, 4].map(lockDelayMs)).toEqual([0, 0, 0, 0, 0]);
    expect(lockDelayMs(5)).toBe(30_000);
    expect(lockDelayMs(6)).toBe(60_000);
    expect(lockDelayMs(7)).toBe(120_000);
    expect(lockDelayMs(11)).toBe(1_920_000);
    expect(lockDelayMs(12)).toBe(3_600_000);
    expect(lockDelayMs(500)).toBe(3_600_000);
  });

  it("the fifth wrong PIN starts a wait that unlock() itself refuses to skip, and it doubles", async () => {
    const m = await lockedDevice();
    for (let i = 0; i < 4; i++) expect(await m.unlock("000000")).toBe(false);
    expect(m.lockWaitMs()).toBe(0);
    expect(await m.unlock("000000")).toBe(false);
    expect(m.lockWaitMs()).toBe(30_000);
    // Even the RIGHT PIN is not checked during the wait.
    await expect(m.unlock(PIN)).rejects.toBeInstanceOf(m.LockThrottled);
    expect(m.isUnlocked()).toBe(false);
    vi.setSystemTime(Date.now() + 30_000);
    expect(m.lockWaitMs()).toBe(0);
    expect(await m.unlock("000000")).toBe(false);
    expect(m.lockWaitMs()).toBe(60_000);
  });

  it("survives a restart: the count is persisted next to the lock record", async () => {
    const m = await lockedDevice();
    for (let i = 0; i < 5; i++) await m.unlock("000000");
    vi.resetModules();
    const fresh = await import("../src/applock");
    expect(fresh.lockFailures()).toBe(5);
    expect(fresh.lockWaitMs()).toBe(30_000);
    await expect(fresh.unlock(PIN)).rejects.toBeInstanceOf(fresh.LockThrottled);
    // Not inside the sealed record (other tabs lock themselves when that changes).
    expect(localStorage.getItem("app_lock_v2_attempts")).not.toBeNull();
    expect(JSON.parse(localStorage.getItem("app_lock_v2")!).attempts).toBeUndefined();
  });

  it("an attempt is counted before the check runs, so killing the app mid-check gains nothing", async () => {
    const m = await lockedDevice();
    const pending = m.unlock("000000");
    // The PBKDF2 check is still running here.
    expect(m.lockFailures()).toBe(1);
    await pending;
    expect(m.lockFailures()).toBe(1);
  });

  it("the right PIN clears the count", async () => {
    const m = await lockedDevice();
    for (let i = 0; i < 3; i++) await m.unlock("000000");
    expect(m.lockFailures()).toBe(3);
    expect(await m.unlock(PIN)).toBe(true);
    expect(m.lockFailures()).toBe(0);
    expect(localStorage.getItem("app_lock_v2_attempts")).toBeNull();
  });

  it("no lock set: nothing is counted", async () => {
    const m = await import("../src/applock");
    expect(await m.unlock("whatever")).toBe(false);
    expect(m.lockFailures()).toBe(0);
  });

  it("turning the lock off, or setting a new one, starts clean", async () => {
    const m = await lockedDevice();
    for (let i = 0; i < 2; i++) await m.unlock("000000");
    expect(await m.disableLock(PIN)).toBe(true);
    expect(localStorage.getItem("app_lock_v2_attempts")).toBeNull();
    localStorage.setItem("app_lock_v2_attempts", JSON.stringify({ failures: 9, at: Date.now() }));
    await m.enableLock("246801", "pin");
    expect(m.lockFailures()).toBe(0);
  });

  it("a clock set backwards restarts the wait from now instead of skipping or stretching it", async () => {
    const m = await lockedDevice();
    for (let i = 0; i < 5; i++) await m.unlock("000000");
    vi.setSystemTime(Date.now() - 86_400_000);
    expect(m.lockWaitMs()).toBe(30_000);
    vi.setSystemTime(Date.now() + 30_000);
    expect(m.lockWaitMs()).toBe(0);
  });

  it("a counter edited into garbage is treated as a wait, not as a reset", async () => {
    const m = await lockedDevice();
    localStorage.setItem("app_lock_v2_attempts", "{not json");
    expect(m.lockWaitMs()).toBe(30_000);
    vi.setSystemTime(Date.now() + 30_000);
    expect(m.lockWaitMs()).toBe(0);
  });

  it("the lock screen shows the countdown and does not offer the Unlock button during it", async () => {
    await lockedDevice();
    localStorage.setItem("app_lock_v2_attempts", JSON.stringify({ failures: 6, at: Date.now() - 15_000 }));
    const { AppLockScreen } = await import("../src/AppLockScreen");
    render(<AppLockScreen onUnlocked={() => {}} />);
    expect(screen.getByText(/Try again in 0:45/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Unlock" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("formats waits as m:ss and h:mm:ss", async () => {
    const { formatWait } = await import("../src/LockWait");
    expect(formatWait(30_000)).toBe("0:30");
    expect(formatWait(29_001)).toBe("0:30");
    expect(formatWait(240_000)).toBe("4:00");
    expect(formatWait(3_600_000)).toBe("1:00:00");
  });
});
