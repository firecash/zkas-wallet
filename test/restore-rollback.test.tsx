// rc34 audit P1-3 and P1-4.
// P1-3: a failed restore with an app lock on removed only the plain `device_seed_<token>`; the
//       sealed copy stayed in the lock record, and Create then said "this device already holds
//       a key".
// P1-4: Recover wallet stored the key before checking it, accepted a height past the chain tip,
//       and showed a blank error for the signer's bare-string throw.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const signer = vi.hoisted(() => ({ bad: false }));
const watch = vi.hoisted(() => ({ fail: false, calls: 0 }));
vi.mock("../src/signer", async (orig) => ({
  ...(await orig<typeof import("../src/signer")>()),
  fvkHex: async () => {
    if (signer.bad) throw "invalid mnemonic checksum"; // the signer throws a bare string
    return "ab".repeat(96);
  },
}));
vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      watch: vi.fn(async () => {
        watch.calls++;
        if (watch.fail) throw new Error("timed out");
        return { address: "zkas:x" };
      }),
    },
  };
});

const PHRASE = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const TOK = "0123456789abcdef0123456789abcdef";

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem("wallet_token", TOK);
  signer.bad = false; watch.fail = false; watch.calls = 0;
});
afterEach(cleanup);

describe("a failed restore leaves no key behind (P1-3)", () => {
  it("with a lock on, the sealed copy goes too", async () => {
    const lock = await import("../src/applock");
    localStorage.setItem("device_seed_other0123456789abcdef01", "33".repeat(32));
    localStorage.setItem("wallet_token", "other0123456789abcdef01");
    await lock.enableLock("135790", "pin");
    localStorage.setItem("wallet_token", TOK);
    expect(await lock.sealNewSeed(TOK, "22".repeat(32))).toBe(true);
    const before = JSON.parse(localStorage.getItem("app_lock_v2")!);
    expect(before.wallets[TOK]).toBeTruthy();
    const { rollbackStoredKey } = await import("../src/App");
    rollbackStoredKey(TOK);
    const after = JSON.parse(localStorage.getItem("app_lock_v2")!);
    expect(after.wallets[TOK]).toBeUndefined();
    // The other wallet's sealed key and the lock itself stay.
    expect(after.wallets["other0123456789abcdef01"]).toBeTruthy();
    expect(localStorage.getItem(`device_seed_${TOK}`)).toBeNull();
  });

  it("import and backup-file restore both roll back through it", () => {
    const src = readFileSync("src/App.tsx", "utf8");
    for (const name of ["doImport", "doRestoreFile"]) {
      const i = src.indexOf(`const ${name} = async`);
      expect(src.slice(i, i + 2600)).toContain("rollbackStoredKey(activeToken())");
    }
  });
});

describe("Recover wallet (P1-4)", () => {
  async function mount() {
    const { RecoverWallet } = await import("../src/App");
    render(<RecoverWallet onRecovered={() => {}} onStartOver={() => {}} />);
  }
  const type = (text: string) => fireEvent.change(document.querySelector("textarea")!, { target: { value: text } });

  it("a phrase the signer refuses says why and stores nothing", async () => {
    signer.bad = true;
    await mount();
    type(PHRASE);
    fireEvent.click(screen.getByRole("button", { name: /Reconnect/i }));
    await waitFor(() => expect(document.querySelector(".msg.err")?.textContent?.trim()).toBeTruthy());
    expect(localStorage.getItem(`device_seed_${TOK}`)).toBeNull();
    expect(watch.calls).toBe(0);
  });

  it("a height past the chain tip is refused before anything is stored", async () => {
    const { saveStatusCache } = await import("../src/api");
    saveStatusCache({ has_wallet: true, address: "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll", daa_score: 1000 } as never);
    await mount();
    type(PHRASE);
    fireEvent.change(document.querySelector('input[inputmode="numeric"]')!, { target: { value: "500000" } });
    fireEvent.click(screen.getByRole("button", { name: /Reconnect/i }));
    await screen.findByText(/ahead of the network/);
    expect(localStorage.getItem(`device_seed_${TOK}`)).toBeNull();
    expect(watch.calls).toBe(0);
  });

  it("a registration that fails, with no address to check against, takes the stored key back", async () => {
    watch.fail = true;
    await mount();
    type(PHRASE);
    fireEvent.click(screen.getByRole("button", { name: /Reconnect/i }));
    await waitFor(() => expect(document.querySelector(".msg.err")?.textContent).toContain("timed out"));
    expect(localStorage.getItem(`device_seed_${TOK}`)).toBeNull();
  });
});
