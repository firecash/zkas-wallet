import { describe, it, expect, beforeEach, vi } from "vitest";

// The status the wallet opens on before the engine answers (App.tsx bootStatus).
//
// On a cold open the phone's own engine is not even listening for the first seconds, and after a
// pause it is behind the tip. Build 5 on the Android 15 emulator (8 Dec) opened on the cached
// "Ready" with Send enabled at 9 s, dropped to Send "waiting" at 15.8 s, and could pay at 24 s. So
// the cached balance and address open at once, but never as up to date or spend-ready: only the
// running engine knows that.
const mode = vi.hoisted(() => ({ embedded: false }));
vi.mock("../src/embedded", async (orig) => {
  const actual = await orig<typeof import("../src/embedded")>();
  return { ...actual, embeddedChosen: () => mode.embedded };
});

import { bootStatus } from "../src/App";

const TOKEN = "ab".repeat(16);
const cached = {
  has_wallet: true,
  address: "zkas:p1",
  synced: true,
  spend_ready: true,
  balance_fc: "12.5",
  balance_sompi: "1250000000",
  scanned_blocks: 11_665_000,
  chain_len: 11_665_200,
  note_count: 3,
  error: null,
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("wallet_token", TOKEN);
  localStorage.setItem(`status_cache_${TOKEN}`, JSON.stringify(cached));
  mode.embedded = false;
});

describe("the status a reopened wallet shows before the engine answers", () => {
  it("phone engine: the cached balance and address, never 'up to date' or spend-ready", () => {
    mode.embedded = true;
    const s = bootStatus();
    expect(s?.address).toBe("zkas:p1");
    expect(s?.balance_fc).toBe("12.5");
    expect(s?.note_count).toBe(3);
    expect(s?.synced).toBe(false);
    expect(s?.spend_ready).toBe(false);
  });

  it("a wallet service keeps the cached status as it was (its first answer comes at once)", () => {
    const s = bootStatus();
    expect(s?.synced).toBe(true);
    expect(s?.spend_ready).toBe(true);
  });

  it("nothing cached: nothing to show", () => {
    mode.embedded = true;
    localStorage.removeItem(`status_cache_${TOKEN}`);
    expect(bootStatus()).toBeNull();
  });
});
