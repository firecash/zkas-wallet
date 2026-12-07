// P1-6 (rc34 audit): "Erase this device" (PIN forgotten) says every wallet's data is erased,
// and left the chat database, the phone engine's wallet files, the desktop engine's wallet
// files and the browser engine's saved scan behind.
import { beforeEach, describe, expect, it, vi } from "vitest";

const done = vi.hoisted(() => ({ forgot: [] as string[], engineWiped: 0, desktop: false, dbs: [] as string[] }));
vi.mock("../src/desktop", async (orig) => ({
  ...(await orig<typeof import("../src/desktop")>()),
  isDesktop: () => done.desktop,
  forgetWallet: async (t: string) => { done.forgot.push(t); return {}; },
}));
vi.mock("../src/embedded", async (orig) => ({
  ...(await orig<typeof import("../src/embedded")>()),
  wipeEmbedded: async () => { done.engineWiped++; },
}));
vi.mock("../src/biometric", async (orig) => ({ ...(await orig<typeof import("../src/biometric")>()), disableBiometricUnlock: async () => undefined }));
vi.mock("../src/bgsync", async (orig) => ({ ...(await orig<typeof import("../src/bgsync")>()), bgSyncForget: async () => undefined }));

import { eraseWalletFiles, WALLET_DATABASES } from "../src/erasedevice";

const A = "a".repeat(32);
const B = "b".repeat(32);

beforeEach(() => {
  localStorage.clear();
  done.forgot = []; done.engineWiped = 0; done.desktop = false; done.dbs = [];
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    deleteDatabase: (name: string) => {
      done.dbs.push(name);
      const req: { onsuccess?: () => void } = {};
      setTimeout(() => req.onsuccess?.(), 0);
      return req;
    },
  };
  localStorage.setItem("wallet_token", A);
  localStorage.setItem("wallets_v1", JSON.stringify([{ token: A, label: "A" }, { token: B, label: "B" }]));
  localStorage.setItem(`device_seed_${A}`, "11".repeat(32));
  localStorage.setItem(`device_seed_${B}`, "22".repeat(32));
  localStorage.setItem("app_lock_v2", "{}");
  localStorage.setItem("zkas_chat_consent_v1", "1");
  localStorage.setItem("zkas_chat_pubkey_v1", "ab");
  localStorage.setItem("zkas_chat_lastseen_v1:global", "5");
  localStorage.setItem("zkas_chat_firstnames_v1", "{}");
  localStorage.setItem("zkas_lang", "de");
});

describe("Erase this device", () => {
  it("clears the chat data, both browser databases and the phone engine's files", async () => {
    await eraseWalletFiles();
    expect(Object.keys({ ...localStorage }).filter((k) => k.startsWith("zkas_chat_"))).toEqual([]);
    expect(done.dbs.sort()).toEqual([...WALLET_DATABASES].sort());
    expect(done.dbs).toContain("zkas-chat");
    expect(done.engineWiped).toBe(1);
    // App preferences are not a wallet's data.
    expect(localStorage.getItem("zkas_lang")).toBe("de");
  });

  it("desktop: deletes every wallet's files in the desktop engine", async () => {
    done.desktop = true;
    await eraseWalletFiles();
    expect(new Set(done.forgot)).toEqual(new Set([A, B]));
  });
});

describe("the lock screen's erase button", () => {
  it("runs the file and chat erase before the reload", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/AppLockScreen.tsx", "utf8");
    const erase = src.indexOf("await eraseWalletFiles()");
    expect(erase).toBeGreaterThan(0);
    expect(erase).toBeLessThan(src.indexOf("location.reload()", erase));
  });
});
