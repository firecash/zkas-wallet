import { readFileSync } from "node:fs";
import { describe, it, expect, beforeEach, vi } from "vitest";

// Fingerprint unlock must not store the app-lock secret anywhere it can be read
// without a fingerprint. capacitor-native-biometric 4.2.2 did exactly that (its
// Keystore key has no setUserAuthenticationRequired, and its prompt is a separate
// JS call), so the secret now lives behind BiometricKeyPlugin.java, and the old copy
// is moved or deleted on the next unlock.
const platform = { name: "android" };
const bioKey = {
  isAvailable: vi.fn(async () => ({ isAvailable: true })),
  has: vi.fn(async () => ({ stored: true })),
  store: vi.fn(async (_o: { secret: string }) => {}),
  unlock: vi.fn(async (_o: unknown): Promise<{ secret: string }> => ({ secret: "" })),
  clear: vi.fn(async () => {}),
};
const legacy = {
  getCredentials: vi.fn(async (_o: unknown): Promise<{ password: string } | null> => null),
  deleteCredentials: vi.fn(async (_o: unknown) => {}),
  setCredentials: vi.fn(async (_o: unknown) => {}),
  verifyIdentity: vi.fn(async (_o: unknown) => {}),
  isAvailable: vi.fn(async () => ({ isAvailable: true })),
};
vi.mock("@capacitor/core", async (orig) => {
  const real = (await orig()) as typeof import("@capacitor/core");
  return {
    ...real,
    Capacitor: { ...real.Capacitor, isNativePlatform: () => true, getPlatform: () => platform.name },
    registerPlugin: (name: string) => (name === "BiometricKey" ? bioKey : real.registerPlugin(name)),
  };
});
vi.mock("capacitor-native-biometric", () => ({ NativeBiometric: legacy }));

const SEED = "33".repeat(32);
const PIN = "135790";

async function lockedDevice() {
  localStorage.setItem("device_seed_tok", SEED);
  localStorage.setItem("wallet_token", "tok");
  const applock = await import("../src/applock");
  await applock.enableLock(PIN, "pin");
  applock.lock();
  const bio = await import("../src/biometric");
  return { applock, bio };
}

describe("fingerprint unlock keeps the secret behind an authenticated key", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    platform.name = "android";
    for (const f of [...Object.values(bioKey), ...Object.values(legacy)]) f.mockClear();
    bioKey.isAvailable.mockImplementation(async () => ({ isAvailable: true }));
    bioKey.store.mockImplementation(async () => {});
    bioKey.unlock.mockImplementation(async () => ({ secret: "" }));
    legacy.getCredentials.mockImplementation(async () => null);
  });

  it("enabling stores the secret only through the auth-bound store, never the old one", async () => {
    const { bio } = await lockedDevice();
    expect(await bio.enableBiometricUnlock(PIN)).toBe(true);
    expect(bioKey.store).toHaveBeenCalledTimes(1);
    expect(bioKey.store.mock.calls[0][0].secret).toBe(PIN);
    expect(legacy.setCredentials).not.toHaveBeenCalled();
    expect(localStorage.getItem("biometric_unlock_enabled")).toBe("2");
  });

  it("a cancelled enrol prompt stores nothing and leaves fingerprint off", async () => {
    const { bio } = await lockedDevice();
    bioKey.store.mockImplementation(async () => {
      throw Object.assign(new Error("cancel"), { code: "13" });
    });
    expect(await bio.enableBiometricUnlock(PIN)).toBe(false);
    expect(bio.isBiometricConfigured()).toBe(false);
  });

  it("unlocks with the secret the Keystore released after a real prompt", async () => {
    const { applock, bio } = await lockedDevice();
    localStorage.setItem("biometric_unlock_enabled", "2");
    bioKey.unlock.mockImplementation(async () => ({ secret: PIN }));
    expect(await bio.unlockWithBiometric()).toBe(true);
    expect(applock.isUnlocked()).toBe(true);
    expect(legacy.getCredentials).not.toHaveBeenCalled();
  });

  it("a cancelled prompt keeps the binding; an invalidated key (new fingerprint enrolled) drops it", async () => {
    const { applock, bio } = await lockedDevice();
    localStorage.setItem("biometric_unlock_enabled", "2");
    bioKey.unlock.mockImplementation(async () => {
      throw Object.assign(new Error("Cancel"), { code: "13" });
    });
    expect(await bio.unlockWithBiometric()).toBe(false);
    expect(bio.isBiometricConfigured()).toBe(true);
    bioKey.unlock.mockImplementation(async () => {
      throw Object.assign(new Error("changed"), { code: "invalidated" });
    });
    expect(await bio.unlockWithBiometric()).toBe(false);
    expect(bio.isBiometricConfigured()).toBe(false);
    expect(applock.isUnlocked()).toBe(false);
  });

  it("old binding: the readable copy is used only after the authenticated prompt succeeds, then deleted", async () => {
    const { applock, bio } = await lockedDevice();
    localStorage.setItem("biometric_unlock_enabled", "1");
    legacy.getCredentials.mockImplementation(async () => ({ password: PIN }));
    // Prompt cancelled: not unlocked, nothing moved, nothing deleted yet.
    bioKey.store.mockImplementationOnce(async () => {
      throw Object.assign(new Error("Cancel"), { code: "13" });
    });
    expect(await bio.unlockWithBiometric()).toBe(false);
    expect(applock.isUnlocked()).toBe(false);
    expect(legacy.deleteCredentials).not.toHaveBeenCalled();
    // Prompt succeeds: unlocked, moved to the authenticated store, old copy gone.
    expect(await bio.unlockWithBiometric()).toBe(true);
    expect(applock.isUnlocked()).toBe(true);
    expect(bioKey.store.mock.calls.at(-1)![0].secret).toBe(PIN);
    expect(legacy.deleteCredentials).toHaveBeenCalled();
    expect(localStorage.getItem("biometric_unlock_enabled")).toBe("2");
    // The old plugin's own prompt is no longer the gate.
    expect(legacy.verifyIdentity).not.toHaveBeenCalled();
  });

  it("old binding holding a stale secret: dropped, not trusted", async () => {
    const { applock, bio } = await lockedDevice();
    localStorage.setItem("biometric_unlock_enabled", "1");
    legacy.getCredentials.mockImplementation(async () => ({ password: "999999" }));
    expect(await bio.unlockWithBiometric()).toBe(false);
    expect(applock.isUnlocked()).toBe(false);
    expect(bio.isBiometricConfigured()).toBe(false);
    expect(bioKey.clear).toHaveBeenCalled();
    expect(legacy.deleteCredentials).toHaveBeenCalled();
  });

  it("a typed PIN deletes the old readable copy (the lock screen then offers to re-link)", async () => {
    const { bio } = await lockedDevice();
    localStorage.setItem("biometric_unlock_enabled", "1");
    expect(await bio.dropLegacyBiometric()).toBe(true);
    expect(legacy.deleteCredentials).toHaveBeenCalled();
    expect(bio.isBiometricConfigured()).toBe(false);
    expect(await bio.dropLegacyBiometric()).toBe(false);
    const screen = readFileSync("src/AppLockScreen.tsx", "utf8");
    const at = screen.indexOf("if (await unlock(secret))");
    expect(screen.indexOf("dropLegacyBiometric()", at)).toBeGreaterThan(at);
  });

  it("no prompt during a wrong-PIN wait", async () => {
    const { bio } = await lockedDevice();
    localStorage.setItem("biometric_unlock_enabled", "2");
    localStorage.setItem("app_lock_v2_attempts", JSON.stringify({ failures: 5, at: Date.now() }));
    expect(await bio.unlockWithBiometric()).toBe(false);
    expect(bioKey.unlock).not.toHaveBeenCalled();
  });

  it("iOS has no authenticated store here, so fingerprint/face unlock is not offered", async () => {
    platform.name = "ios";
    const bio = await import("../src/biometric");
    expect(await bio.isBiometricAvailable()).toBe(false);
  });

  it("a cancelled RE-link keeps the working binding (the native store swaps keys only on success)", async () => {
    const { bio } = await lockedDevice();
    expect(await bio.enableBiometricUnlock(PIN)).toBe(true);
    bioKey.store.mockImplementation(async () => {
      throw Object.assign(new Error("cancel"), { code: "13" });
    });
    expect(await bio.enableBiometricUnlock(PIN)).toBe(false);
    expect(bio.isBiometricConfigured()).toBe(true);
    expect(bioKey.clear).not.toHaveBeenCalled();
  });

  it("native: re-link under a second alias, swapped in one commit after the prompt; a cancel deletes only the new key", () => {
    const java = readFileSync("android/app/src/main/java/com/firecash/wallet/BiometricKeyPlugin.java", "utf8");
    const store = java.slice(java.indexOf("public void store("), java.indexOf("public void unlock("));
    // Nothing deletes the live key before the prompt.
    const beforePrompt = store.slice(0, store.indexOf("prompt(call"));
    expect(beforePrompt).not.toMatch(/deleteKey\(oldAlias\)|deleteKey\(\)|clearAll\(\)/);
    expect(beforePrompt).toContain("createKey(newAlias)");
    expect(store).toMatch(/putString\("alias", newAlias\)[\s\S]*\.commit\(\)[\s\S]*deleteKey\(oldAlias\)/);
    expect(store).toMatch(/new Runnable\(\)[\s\S]*deleteKey\(newAlias\)/);
  });

  it("native: a ciphertext that fails its tag is an invalidated binding; strong biometrics only", () => {
    const java = readFileSync("android/app/src/main/java/com/firecash/wallet/BiometricKeyPlugin.java", "utf8");
    const unlock = java.slice(java.indexOf("public void unlock("), java.indexOf("public void clear("));
    expect(unlock).toMatch(/catch \(AEADBadTagException e\) \{[\s\S]*clearAll\(\);[\s\S]*"invalidated"/);
    expect(java).toContain("canAuthenticate(STRONG)");
    expect(java).toContain(".setAllowedAuthenticators(STRONG)");
    expect(java).toContain("BiometricManager.Authenticators.BIOMETRIC_STRONG");
    expect(java).not.toMatch(/canAuthenticate\(\)/);
    expect(readFileSync("android/app/build.gradle", "utf8")).toContain('"androidx.biometric:biometric:1.1.0"');
  });

  it("native: the key needs a fingerprint and is used only through the prompt's CryptoObject", () => {
    const java = readFileSync("android/app/src/main/java/com/firecash/wallet/BiometricKeyPlugin.java", "utf8");
    expect(java).toContain(".setUserAuthenticationRequired(true)");
    expect(java).toContain("new BiometricPrompt.CryptoObject(cipher)");
    expect(java).toContain("result.getCryptoObject()");
    expect(java).not.toMatch(/setUserAuthenticationValidityDurationSeconds/);
    expect(readFileSync("android/app/src/main/java/com/firecash/wallet/MainActivity.java", "utf8")).toContain("registerPlugin(BiometricKeyPlugin.class)");
    expect(readFileSync("src/biometric.ts", "utf8")).not.toContain("setCredentials(");
  });
});
