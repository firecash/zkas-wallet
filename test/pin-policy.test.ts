import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// "Require PIN for payments and keys" (applock.ts + pinpolicy.ts): a fingerprint opens a
// VIEW-ONLY session that cannot open a seed, every protected action needs the typed PIN, the
// grace period and the small-payment allowance behave as stated, and with the setting off
// nothing changes.
const platform = { name: "android" };
const bioKey = {
  stored: "" as string,
  isAvailable: vi.fn(async () => ({ isAvailable: true })),
  has: vi.fn(async () => ({ stored: true })),
  store: vi.fn(async (o: { secret: string }) => {
    bioKey.stored = o.secret;
  }),
  unlock: vi.fn(async (_o: unknown): Promise<{ secret: string }> => ({ secret: bioKey.stored })),
  clear: vi.fn(async () => {
    bioKey.stored = "";
  }),
};
vi.mock("@capacitor/core", async (orig) => {
  const real = (await orig()) as typeof import("@capacitor/core");
  return {
    ...real,
    Capacitor: { ...real.Capacitor, isNativePlatform: () => true, getPlatform: () => platform.name },
    registerPlugin: (name: string) => (name === "BiometricKey" ? bioKey : real.registerPlugin(name)),
  };
});
vi.mock("capacitor-native-biometric", () => ({
  NativeBiometric: { getCredentials: vi.fn(async () => null), deleteCredentials: vi.fn(async () => {}), setCredentials: vi.fn(async () => {}) },
}));

const SEED = "44".repeat(32);
const SEED2 = "55".repeat(32);
const PIN = "246813";
const PHRASE = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const ZKAS = 100_000_000n;

// The signer is WebAssembly; the view-key derivation is injected (main.tsx passes the signer's).
const deriver = async (seed: string) => ({ fvk: `fvk-${seed.slice(0, 8)}`, address: `zkas:addr-${seed.slice(0, 6)}` });

async function load() {
  const applock = await import("../src/applock");
  const policy = await import("../src/pinpolicy");
  const deviceseed = await import("../src/lib/deviceseed");
  const sendjob = await import("../src/lib/sendjob");
  const bio = await import("../src/biometric");
  policy._resetPinPolicyForTests();
  policy.installPinPolicy(deriver);
  return { applock, policy, deviceseed, sendjob, bio };
}

/** A locked device with two wallets and a master phrase, unlocked by its PIN (as after the lock screen). */
async function lockedDevice() {
  localStorage.setItem("device_seed_tok", SEED);
  localStorage.setItem("device_seed_tok2", SEED2);
  localStorage.setItem("device_mnemonic", PHRASE);
  localStorage.setItem("wallet_token", "tok");
  const m = await load();
  await m.applock.enableLock(PIN, "pin");
  return m;
}

/** A prompt that types `pin` the way the PIN sheet does (TypedLockGate: unlock with a ticket). */
function typingPrompter(m: Awaited<ReturnType<typeof load>>, pin: string = PIN) {
  const asked: string[] = [];
  m.policy.installPinPrompter(async (action) => {
    asked.push(action);
    return m.applock.unlock(pin, { ticket: true });
  });
  return asked;
}

describe("Require PIN for payments and keys", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    platform.name = "android";
    bioKey.stored = "";
    for (const f of [bioKey.isAvailable, bioKey.has, bioKey.store, bioKey.unlock, bioKey.clear]) f.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("off (the default and every existing device): nothing changes", async () => {
    const m = await lockedDevice();
    expect(m.policy.pinPolicyOn()).toBe(false);
    expect(m.applock.seedsHeld()).toBe(true);
    // No prompt is ever asked for, and the seeds stay for the session as before.
    const asked = typingPrompter(m);
    const lease = await m.policy.protect("send", { amountSompi: ZKAS });
    lease.release();
    expect(asked).toEqual([]);
    expect(m.applock.unlockedDeviceSeed()).toBe(SEED);
    expect(m.applock.dropSeeds()).toBe(false);
    expect(m.applock.seedsHeld()).toBe(true);
    m.applock.lock();
    expect(await m.applock.unlock(PIN)).toBe(true);
    expect(m.applock.unlockedDeviceSeed()).toBe(SEED);
    expect(await m.deviceseed.resolveDeviceSeed()).toBe(SEED);
  });

  it("on: a typed unlock opens the wallet but keeps no seed once the PIN's action is over", async () => {
    const m = await lockedDevice();
    expect(await m.applock.enableViewPolicy(PIN, { graceMin: 0 })).toBeTruthy();
    expect(m.policy.pinPolicyOn()).toBe(true);
    // Turning it on dropped the seeds: grace 0, and the PIN was for the setting.
    expect(m.applock.seedsHeld()).toBe(false);
    expect(m.applock.isUnlocked()).toBe(true);
    m.applock.lock();
    expect(m.applock.isUnlocked()).toBe(false);
    // The lock screen's typed PIN opens the app; the seeds go straight after (grace 0).
    expect(await m.applock.unlock(PIN)).toBe(true);
    expect(m.applock.isUnlocked()).toBe(true);
    expect(m.applock.seedsHeld()).toBe(false);
    expect(m.applock.unlockedMnemonic()).toBeNull();
    expect(m.applock.sessionView("tok")).toEqual(await deriver(SEED));
    expect(m.applock.sessionView("tok2")).toEqual(await deriver(SEED2));
  });

  it("fingerprint: the Keystore holds the view key, never the PIN, and the session holds no seed", async () => {
    const m = await lockedDevice();
    expect(await m.bio.enableBiometricUnlock(PIN)).toBe(true);
    expect(bioKey.stored).toBe(PIN); // policy off: as before
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    // Turning the policy on moves the binding to the view key (the Settings screen does this).
    expect(await m.bio.enableBiometricUnlock(PIN)).toBe(true);
    expect(bioKey.stored).not.toBe(PIN);
    expect(bioKey.stored).not.toContain(PIN);
    expect(atob(bioKey.stored).length).toBe(32);
    expect(m.bio.biometricOpensViewOnly()).toBe(true);

    m.applock.lock();
    expect(await m.bio.unlockWithBiometric()).toBe(true);
    expect(m.applock.isUnlocked()).toBe(true);
    expect(m.applock.viewOnlySession()).toBe(true);
    expect(m.applock.seedsHeld()).toBe(false);
    expect(m.applock.unlockedDeviceSeed()).toBeNull();
    expect(m.applock.unlockedMnemonic()).toBeNull();
    expect(m.applock.allUnlockedSeeds()).toBeNull();
    // Viewing works from the view keys.
    expect(m.applock.sessionView()?.fvk).toBe((await deriver(SEED)).fvk);
    // The seed path fails closed, and does not go hunting for "orphaned" seeds.
    await expect(m.deviceseed.resolveDeviceSeed("zkas:whatever")).rejects.toThrow("PIN_REQUIRED");
    expect(localStorage.getItem("device_seed_tok")).toBeNull();
    // "Cannot spend" is not claimed for a sealed seed.
    expect(await m.deviceseed.deviceCanSign("zkas:whatever")).toBeNull();
    // The released key cannot open the lock record: it is not the PIN.
    m.applock.lock();
    expect(await m.applock.unlock(bioKey.stored)).toBe(false);
  });

  it("a binding still holding the PIN is cleared, not used, once the policy is on", async () => {
    const m = await lockedDevice();
    expect(await m.bio.enableBiometricUnlock(PIN)).toBe(true);
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    m.applock.lock();
    expect(await m.bio.unlockWithBiometric()).toBe(false);
    expect(m.applock.isUnlocked()).toBe(false);
    expect(m.bio.isBiometricConfigured()).toBe(false);
    expect(bioKey.clear).toHaveBeenCalled();
  });

  it("each protected action refuses without the typed PIN", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    m.policy.installPinPrompter(async () => false); // the PIN sheet dismissed
    for (const action of ["send", "batch", "consolidate", "sign", "vote", "reveal", "backup", "viewKey", "wallet", "settings"] as const) {
      const ran = vi.fn(async () => undefined);
      await expect(m.policy.withProtected(action, ran)).rejects.toBeInstanceOf(m.policy.PinCancelled);
      expect(ran).not.toHaveBeenCalled();
      expect(m.applock.seedsHeld()).toBe(false);
    }
    // A wrong PIN typed into the sheet opens nothing either.
    typingPrompter(m, "000000");
    await expect(m.policy.protect("send", { amountSompi: ZKAS })).rejects.toBeInstanceOf(m.policy.PinCancelled);
    expect(m.applock.seedsHeld()).toBe(false);
  });

  it("the typed PIN opens the seed for that one action, and it is dropped afterwards", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    const asked = typingPrompter(m);
    let during = "";
    await m.policy.withProtected("sign", async () => {
      during = await m.deviceseed.resolveDeviceSeed();
    });
    expect(asked).toEqual(["sign"]);
    expect(during).toBe(SEED);
    expect(m.applock.seedsHeld()).toBe(false);
    // The next action asks again (grace 0).
    await m.policy.withProtected("vote", async () => undefined);
    expect(asked).toEqual(["sign", "vote"]);
  });

  it("two screens asking at once see one prompt", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    let release!: (ok: boolean) => void;
    let prompts = 0;
    m.policy.installPinPrompter(() => {
      prompts++;
      return new Promise<boolean>((r) => {
        release = r;
      });
    });
    const a = m.policy.protect("send", { amountSompi: ZKAS });
    const b = m.policy.protect("send", { amountSompi: ZKAS });
    await Promise.resolve();
    expect(await m.applock.unlock(PIN, { ticket: true })).toBe(true);
    release(true);
    const [la, lb] = await Promise.all([a, b]);
    expect(prompts).toBe(1);
    la.release();
    lb.release();
    expect(m.applock.seedsHeld()).toBe(false);
  });

  it("an inline gate's PIN covers its own action once (no second prompt), then expires", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    const asked = typingPrompter(m);
    // The backup/view-key/reveal gates call unlock with a ticket, then protect().
    expect(await m.applock.unlock(PIN, { ticket: true })).toBe(true);
    const lease = await m.policy.protect("backup");
    expect(asked).toEqual([]);
    lease.release();
    expect(m.applock.seedsHeld()).toBe(false);
    // An unused ticket lapses on its own.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    expect(await m.applock.unlock(PIN, { ticket: true })).toBe(true);
    expect(m.applock.seedsHeld()).toBe(true);
    vi.advanceTimersByTime(m.policy.TICKET_MS + 100);
    expect(m.applock.seedsHeld()).toBe(false);
  });

  it("grace period: further actions within it need no PIN; after it they do", async () => {
    const m = await lockedDevice();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await m.applock.enableViewPolicy(PIN, { graceMin: 1 });
    // The PIN typed to change the setting starts a grace period too; let it pass.
    expect(m.applock.seedsHeld()).toBe(true);
    vi.advanceTimersByTime(61_000);
    expect(m.applock.seedsHeld()).toBe(false);
    const asked = typingPrompter(m);
    await m.policy.withProtected("send", async () => undefined);
    expect(asked).toEqual(["send"]);
    expect(m.applock.seedsHeld()).toBe(true); // within the minute
    vi.advanceTimersByTime(30_000);
    await m.policy.withProtected("sign", async () => undefined);
    expect(asked).toEqual(["send"]);
    vi.advanceTimersByTime(31_000);
    expect(m.applock.seedsHeld()).toBe(false); // the minute is over: dropped
    await m.policy.withProtected("vote", async () => undefined);
    expect(asked).toEqual(["send", "vote"]);
  });

  it("a payment in flight keeps what it needs through the PIN's end; the seeds go when it settles", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    typingPrompter(m);
    const lease = await m.policy.protect("send", { amountSompi: ZKAS });
    m.sendjob.beginSendJob({ token: "tok", to: "zkas:x", amountFc: 1 });
    lease.release(); // the Confirm screen closed while the payment runs
    expect(m.applock.seedsHeld()).toBe(true);
    expect(m.sendjob.currentSendJob()?.settled).toBe(false);
    m.sendjob.endSendJob(true);
    expect(m.applock.seedsHeld()).toBe(false);
    m.sendjob._resetSendJobForTests();
  });

  it("allowance arithmetic: strictly under X, at most Y in any 24 hours, ZKAS only", async () => {
    const m = await load();
    const p = { graceMin: 0, allowUnderSompi: (2n * ZKAS).toString(), allowDaySompi: (5n * ZKAS).toString() };
    const t0 = 1_800_000_000_000;
    const covers = (z: bigint, now: number) => m.policy.allowanceCovers(z, now, p);
    expect(covers(ZKAS, t0)).toBe(true);
    expect(covers(2n * ZKAS, t0)).toBe(false); // not under X
    expect(covers(0n, t0)).toBe(false);
    expect(m.policy.allowanceCovers(ZKAS, t0, { graceMin: 0 })).toBe(false); // off
    m.policy.recordAllowanceSpend(19n * ZKAS / 10n, t0);
    m.policy.recordAllowanceSpend(19n * ZKAS / 10n, t0 + 1000);
    expect(m.policy.spentInWindow(t0 + 2000)).toBe(38n * ZKAS / 10n);
    expect(covers(12n * ZKAS / 10n, t0 + 2000)).toBe(true); // 3.8 + 1.2 = 5.0: at most Y
    expect(covers(12n * ZKAS / 10n + 1n, t0 + 2000)).toBe(false);
    // 24 hours after the first, it no longer counts.
    const later = t0 + m.policy.ALLOWANCE_WINDOW_MS + 1;
    expect(m.policy.spentInWindow(later)).toBe(19n * ZKAS / 10n);
    expect(covers(19n * ZKAS / 10n, later)).toBe(true);
    // A clock set back does not buy allowance: entries "from the future" still count.
    expect(m.policy.spentInWindow(t0 - 3_600_000)).toBe(38n * ZKAS / 10n);
    // A log edited into garbage counts as nothing spent only for unreadable rows, never throws.
    localStorage.setItem("pin_allowance_log", "{nope");
    expect(m.policy.spentInWindow(t0)).toBe(0n);
  });

  it("allowance: a small payment in a fingerprint session skips the PIN; a large one or an exhausted day asks", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0, allowUnderSompi: (2n * ZKAS).toString(), allowDaySompi: (3n * ZKAS).toString() });
    expect(await m.bio.enableBiometricUnlock(PIN)).toBe(true);
    m.applock.lock();
    expect(await m.bio.unlockWithBiometric()).toBe(true);
    expect(m.applock.seedsHeld()).toBe(false);
    const asked = typingPrompter(m);
    // Small: no prompt, and the seed is there for exactly this payment, handed to the payment
    // alone (L8, fix round 5 Dec): it never enters the session, so while the Confirm screen is
    // open no other caller of resolveDeviceSeed (another screen, another wallet) can read it.
    let seed: string | null = "";
    let lease: import("../src/pinpolicy").Lease | null = null;
    await m.policy.withProtected("send", async (l) => {
      lease = l;
      expect(m.applock.seedsHeld()).toBe(false);
      expect(m.applock.allUnlockedSeeds()).toBeNull();
      await expect(m.deviceseed.resolveDeviceSeed()).rejects.toThrow("PIN_REQUIRED");
      seed = await l.spendSeed!();
    }, { amountSompi: ZKAS });
    expect(seed).toBe(SEED);
    expect(asked).toEqual([]);
    expect(m.applock.seedsHeld()).toBe(false);
    // Released: the lease opens nothing any more.
    expect(await lease!.spendSeed!()).toBeNull();
    expect(m.policy.spentInWindow()).toBe(ZKAS);
    // Not for other actions, whatever their size.
    await m.policy.withProtected("sign", async () => undefined);
    expect(asked).toEqual(["sign"]);
    // Over the per-payment limit: PIN.
    await m.policy.withProtected("send", async () => undefined, { amountSompi: 2n * ZKAS });
    expect(asked).toEqual(["sign", "send"]);
    // Within the limits: no PIN, counted (1 + 1.5 = 2.5 of 3).
    await m.policy.withProtected("send", async () => undefined, { amountSompi: 15n * ZKAS / 10n });
    expect(asked).toEqual(["sign", "send"]);
    expect(m.policy.spentInWindow()).toBe(25n * ZKAS / 10n);
    // Under X, but the day would pass Y (2.5 + 0.6 > 3): PIN, and a PIN payment is not counted.
    await m.policy.withProtected("send", async () => undefined, { amountSompi: 6n * ZKAS / 10n });
    expect(asked).toEqual(["sign", "send", "send"]);
    expect(m.policy.spentInWindow()).toBe(25n * ZKAS / 10n);
    // Exactly reaching Y is allowed.
    await m.policy.withProtected("send", async () => undefined, { amountSompi: 5n * ZKAS / 10n });
    expect(asked).toEqual(["sign", "send", "send"]);
    expect(m.policy.spentInWindow()).toBe(3n * ZKAS);
  });

  it("turning the allowance off deletes the key copy kept for it", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0, allowUnderSompi: "100", allowDaySompi: "1000" });
    expect(JSON.parse(localStorage.getItem("app_lock_view_v1")!).spend).toBeTruthy();
    expect(await m.applock.setViewPolicy(PIN, { graceMin: 0 })).toBe(true);
    expect(JSON.parse(localStorage.getItem("app_lock_view_v1")!).spend).toBeUndefined();
    expect(await m.applock.openSpendCopy()).toBe(false);
  });

  it("changing the setting needs the PIN; a wrong one changes nothing", async () => {
    const m = await lockedDevice();
    expect(await m.applock.enableViewPolicy("111111", { graceMin: 0 })).toBeNull();
    expect(m.policy.pinPolicyOn()).toBe(false);
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    expect(await m.applock.setViewPolicy("111111", { graceMin: 5, allowUnderSompi: "1", allowDaySompi: "1" })).toBe(false);
    expect(m.policy.currentPolicy()).toEqual({ graceMin: 0 });
    expect(await m.applock.disableViewPolicy("111111")).toBe(false);
    expect(m.policy.pinPolicyOn()).toBe(true);
    expect(await m.applock.viewKeyForBiometric("111111")).toBeNull();
    expect(await m.applock.setViewPolicy(PIN, { graceMin: 5 })).toBe(true);
    expect(m.policy.currentPolicy()).toEqual({ graceMin: 5 });
    // Turning it off with the PIN: back to the full session, as before.
    expect(await m.applock.disableViewPolicy(PIN)).toBe(true);
    expect(m.policy.pinPolicyOn()).toBe(false);
    expect(m.applock.unlockedDeviceSeed()).toBe(SEED);
  });

  it("wrong-PIN wait: the PIN sheet, the setting and the fingerprint all respect it", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    expect(await m.bio.enableBiometricUnlock(PIN)).toBe(true);
    for (let i = 0; i < 5; i++) expect(await m.applock.unlock("000000", { ticket: true })).toBe(false);
    expect(m.applock.lockWaitMs()).toBeGreaterThan(0);
    // The sheet's own unlock refuses during the wait, so protect() gets nothing.
    m.policy.installPinPrompter(async () => m.applock.unlock(PIN, { ticket: true }).catch(() => false));
    await expect(m.policy.protect("send", { amountSompi: ZKAS })).rejects.toBeInstanceOf(m.policy.PinCancelled);
    await expect(m.applock.setViewPolicy(PIN, { graceMin: 5 })).rejects.toBeInstanceOf(m.applock.LockThrottled);
    m.applock.lock();
    expect(await m.bio.unlockWithBiometric()).toBe(false);
    expect(bioKey.unlock).not.toHaveBeenCalled();
  });

  it("turning the app lock off with the policy on gives every key back in the clear (no key loss)", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    m.applock.lock();
    expect(await m.applock.disableLock(PIN)).toBe(true);
    expect(localStorage.getItem("device_seed_tok")).toBe(SEED);
    expect(localStorage.getItem("device_seed_tok2")).toBe(SEED2);
    expect(localStorage.getItem("device_mnemonic")).toBe(PHRASE);
    expect(localStorage.getItem("app_lock_v2")).toBeNull();
    expect(localStorage.getItem("app_lock_view_v1")).toBeNull();
  });

  it("removing a wallet removes its view entry; removing the lock removes the policy", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    expect(m.applock.sessionView("tok2")).not.toBeNull();
    m.applock.forgetWalletLock("tok2");
    expect(m.applock.sessionView("tok2")).toBeNull();
    expect(Object.keys(JSON.parse(localStorage.getItem("app_lock_view_v1")!).wallets)).toEqual(["tok"]);
    expect(await m.applock.disableLock(PIN)).toBe(true);
    expect(localStorage.getItem("app_lock_view_v1")).toBeNull();
    expect(m.policy.pinPolicyOn()).toBe(false);
  });

  it("a wallet created during a PIN action gets a view entry, so a fingerprint session shows it", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    typingPrompter(m);
    const NEW = "66".repeat(32);
    await m.policy.withProtected("wallet", async () => {
      expect(await m.applock.sealNewSeed("tok3", NEW)).toBe(true);
    });
    expect(m.applock.seedsHeld()).toBe(false);
    expect(m.applock.sessionView("tok3")).toEqual(await deriver(NEW));
    // And the PIN still opens it.
    m.applock.lock();
    expect(await m.applock.unlock(PIN, { ticket: true })).toBe(true);
    expect(m.applock.allUnlockedSeeds()?.tok3).toBe(NEW);
  });
});

/** Count PBKDF2 runs (the 600k stretch) made through WebCrypto from now on. */
function countPbkdf2(): { n: () => number } {
  let n = 0;
  const subtle = crypto.subtle;
  const bits = subtle.deriveBits.bind(subtle);
  const key = subtle.deriveKey.bind(subtle);
  vi.spyOn(subtle, "deriveBits").mockImplementation(((alg: { name?: string }, ...rest: unknown[]) => {
    if (alg?.name === "PBKDF2") n++;
    return (bits as (...a: unknown[]) => Promise<ArrayBuffer>)(alg, ...rest);
  }) as typeof subtle.deriveBits);
  vi.spyOn(subtle, "deriveKey").mockImplementation(((alg: { name?: string }, ...rest: unknown[]) => {
    if (alg?.name === "PBKDF2") n++;
    return (key as (...a: unknown[]) => Promise<CryptoKey>)(alg, ...rest);
  }) as typeof subtle.deriveKey);
  return { n: () => n };
}

describe("one PIN check per settings action (fix round 5 Dec)", () => {
  it("turning the policy on with fingerprint: the gate's check is the only PBKDF2", async () => {
    const m = await lockedDevice();
    expect(await m.bio.enableBiometricUnlock(PIN)).toBe(true);
    m.applock.lock();
    const c = countPbkdf2();
    // The gate (TypedLockGate) checks the typed PIN...
    expect(await m.applock.unlock(PIN, { ticket: true })).toBe(true);
    expect(c.n()).toBe(1);
    // ...and the setting's own steps reuse that check.
    const vk = await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    expect(vk).toBeTruthy();
    expect(await m.bio.enableBiometricUnlock(PIN, { viewKey: vk! })).toBe(true);
    expect(c.n(), "no second or third stretch").toBe(1);
    expect(bioKey.stored).toBe(vk);
    vi.restoreAllMocks();
  });

  it("saving and turning off: one PBKDF2 each", async () => {
    const m = await lockedDevice();
    await m.applock.enableViewPolicy(PIN, { graceMin: 0 });
    m.applock.lock();
    let c = countPbkdf2();
    expect(await m.applock.unlock(PIN, { ticket: true })).toBe(true);
    expect(await m.applock.setViewPolicy(PIN, { graceMin: 1 })).toBe(true);
    expect(c.n()).toBe(1);
    vi.restoreAllMocks();
    m.applock.lock();
    c = countPbkdf2();
    expect(await m.applock.unlock(PIN, { ticket: true })).toBe(true);
    expect(await m.applock.disableViewPolicy(PIN)).toBe(true);
    expect(c.n()).toBe(1);
    vi.restoreAllMocks();
  });

  it("the proof never passes another secret, and it ends with the lock", async () => {
    const m = await lockedDevice();
    m.applock.lock();
    expect(await m.applock.unlock(PIN)).toBe(true);
    expect(await m.applock.verifySecret("000000")).toBe(false);
    expect(m.applock.lockFailures()).toBe(1);
    m.applock.lock();
    const c = countPbkdf2();
    // Locked: no seeds held, so the full check runs (and still accepts the right PIN).
    expect(await m.applock.verifySecret(PIN)).toBe(true);
    expect(c.n()).toBeGreaterThanOrEqual(1);
    vi.restoreAllMocks();
  });
});

