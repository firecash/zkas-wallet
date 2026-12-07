// rc34 audit P1-1 and the owner ledger's delete route:
//  - Remove wallet erased a phrase that was never backed up, with no PIN;
//  - with an app lock on, removing the key now takes the typed PIN;
//  - a wallet on the wallet service (hosted or an own server) is deleted there too
//    (POST /api/wallet/delete with its viewing key), and a failure there does not stop the
//    removal on this device but is said.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ADDRESS = "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll";
const SEED = "22".repeat(32);
const FVK = "ab".repeat(96);
const TOKEN = "0123456789abcdef0123456789abcdef";
const del = vi.hoisted(() => ({ calls: [] as Array<[string, string | undefined]>, fail: false }));

vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      deleteWallet: vi.fn(async (fvk: string, tok?: string) => {
        del.calls.push([fvk, tok]);
        if (del.fail) throw Object.assign(new Error("Service Unavailable"), { httpStatus: 503 });
      }),
    },
  };
});
vi.mock("../src/signer", async (orig) => ({ ...(await orig<typeof import("../src/signer")>()), fvkHex: async () => FVK }));

const reload = vi.fn();
const realLocation = window.location;
beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  del.calls = []; del.fail = false;
  reload.mockClear();
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
  localStorage.setItem("wallet_token", TOKEN);
  localStorage.setItem(`device_seed_${TOKEN}`, SEED);
  localStorage.setItem("wallets_v1", JSON.stringify([{ token: TOKEN, label: "Wallet 1", address: ADDRESS }]));
});
afterEach(() => {
  cleanup();
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

async function openRemove() {
  const { SwitchWallet } = await import("../src/App");
  render(<SwitchWallet />);
  fireEvent.click(screen.getByRole("button", { name: "Remove this wallet" }));
}

describe("Remove wallet", () => {
  it("refuses while the recovery phrase was never backed up", async () => {
    const { markBackupPending } = await import("../src/lib/deviceseed");
    markBackupPending(TOKEN, ADDRESS);
    await openRemove();
    await screen.findByText(/never backed up/);
    expect(screen.queryByRole("button", { name: "Remove wallet" })).toBeNull();
    expect(localStorage.getItem(`device_seed_${TOKEN}`)).toBe(SEED);
  });

  it("hosted: deletes the wallet on the service with its viewing key, then on this device", async () => {
    await openRemove();
    fireEvent.click(await screen.findByRole("button", { name: "Remove wallet" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(del.calls).toEqual([[FVK, TOKEN]]);
    expect(localStorage.getItem(`device_seed_${TOKEN}`)).toBeNull();
    expect(localStorage.getItem("zkas_remove_service_failed")).toBeNull();
  });

  it("a service that cannot delete does not stop the removal here, and it is said after the reload", async () => {
    del.fail = true;
    await openRemove();
    fireEvent.click(await screen.findByRole("button", { name: "Remove wallet" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(localStorage.getItem(`device_seed_${TOKEN}`)).toBeNull();
    expect(localStorage.getItem("zkas_remove_service_failed")).toBeTruthy();
  });

  it("the phone engine's own wallet is not sent to any service", async () => {
    localStorage.setItem("wallet_service_embedded", "1");
    const { SwitchWallet } = await import("../src/App");
    const g = globalThis as { Capacitor?: unknown };
    const prev = g.Capacitor;
    g.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android" };
    try {
      render(<SwitchWallet />);
      fireEvent.click(screen.getByRole("button", { name: "Remove this wallet" }));
      fireEvent.click(await screen.findByRole("button", { name: "Remove wallet" }));
      await waitFor(() => expect(reload).toHaveBeenCalled());
    } finally {
      g.Capacitor = prev;
    }
    expect(del.calls).toEqual([]);
  });


  it("with an app lock on, asks for the typed PIN before anything is removed", async () => {
    const lock = await import("../src/applock");
    await lock.enableLock("135790", "pin");
    await openRemove();
    fireEvent.click(await screen.findByRole("button", { name: "Remove wallet" }));
    await screen.findByText(/Removing a wallet erases its key/);
    expect(del.calls).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
    const field = document.querySelector<HTMLInputElement>('input[type="password"]')!;
    fireEvent.change(field, { target: { value: "135790" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(reload).toHaveBeenCalled(), { timeout: 15_000 });
    expect(del.calls).toEqual([[FVK, TOKEN]]);
  });
});
