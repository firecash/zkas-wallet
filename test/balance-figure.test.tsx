// The balance card prints two decimals. Owner, 9 Dec and again 15 Dec, on "5,187.10978491 ZKAS"
// and "3,549.76786369 ZKAS": the eight-decimal figure read as a fault. The figure is CUT to two
// places, never rounded up, so the card cannot show more than the wallet holds; a balance under
// 0.01 keeps every decimal (two places would print it as zero); a tap on the figure shows the
// exact amount and a second tap the short one again.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Status } from "../src/api";
import { balanceDecimals } from "../src/lib/utils";
import { formatAmount } from "../src/i18n";

const ADDRESS = "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll";

let current: Partial<Status> = {};
function status(over: Partial<Status> = {}): Status {
  return {
    has_wallet: true, address: ADDRESS, network: "mainnet", node_connected: true, daa_score: 1000,
    synced: true, warming: false, scanned_blocks: 1000, chain_len: 1000, balance_sompi: "500000000",
    balance_fc: "5.00000000", spendable_fc: "5.00000000", maturing_fc: "0", note_count: 1,
    updated_unix: Math.floor(Date.now() / 1000), error: null, ...over,
  };
}

vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      status: vi.fn(async () => status(current)),
      history: vi.fn(async () => ({ recoverableHistory: true, total: 0, rows: [], pendingOutgoing: [] })),
      balance: vi.fn(async () => ({})),
      rescan: vi.fn(async () => ({ rescanning: true })),
      watch: vi.fn(async () => ({ address: ADDRESS })),
      warm: vi.fn(async () => ({})),
      send: vi.fn(), prepare: vi.fn(), submit: vi.fn(), sign: vi.fn(), verify: vi.fn(),
    },
    chainTx: vi.fn(async () => null),
  };
});
vi.mock("../src/signer", () => ({
  fvkHex: async () => "00".repeat(96),
  generateWallet: async () => ({ seedHex: "ab".repeat(32), address: ADDRESS }),
  signLocal: async () => ({ address: ADDRESS, signature: "sig" }),
  verifyLocal: async () => ({ valid: true, reason: null }),
  ensureSigner: async () => {},
}));

async function mountApp() {
  const { default: App } = await import("../src/App");
  const { ToastHost } = await import("../src/toast");
  return render(<ToastHost><App /></ToastHost>);
}

const amt = () => document.querySelector(".card.balance .amt");
const heroText = () => amt()?.textContent ?? "";

beforeEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("wallet_token", "testtoken");
  current = {};
});

describe("how many decimals the balance card prints", () => {
  it("two for a long fraction, every one on request", () => {
    expect(balanceDecimals(3549.76786369)).toBe(2);
    expect(balanceDecimals(3549.76786369, true)).toBe(8);
    expect(balanceDecimals(5187.10978491)).toBe(2);
  });

  it("no more than the balance has", () => {
    expect(balanceDecimals(0)).toBe(0);
    expect(balanceDecimals(5)).toBe(0);
    expect(balanceDecimals(3549.7)).toBe(1);
    expect(balanceDecimals(3549.77)).toBe(2);
  });

  it("every decimal when two places would print money as zero", () => {
    expect(balanceDecimals(0.00012345)).toBe(8);
    expect(balanceDecimals(0.009)).toBe(3);
    expect(balanceDecimals(0.01)).toBe(2);
    expect(balanceDecimals(0.019)).toBe(2);
  });

  it("the figure is cut, never rounded up", () => {
    expect(formatAmount((3549.76786369).toFixed(8), 2)).toBe("3,549.76");
    expect(formatAmount((3549.999).toFixed(8), 2)).toBe("3,549.99");
    expect(formatAmount((0.019).toFixed(8), 2)).toBe("0.01");
    // A float a hair under its two-decimal value is that value, not one cent less.
    expect(formatAmount((0.1 + 0.2).toFixed(8), 1)).toBe("0.3");
    expect(formatAmount((3549.7699999999995).toFixed(8), 2)).toBe("3,549.77");
  });
});

describe("the balance card", () => {
  it("prints 3,549.76 for 3549.76786369, and the exact amount after a tap", async () => {
    current = { balance_sompi: "354976786369", balance_fc: "3549.76786369", spendable_fc: "3549.76786369" };
    await mountApp();
    await waitFor(() => expect(heroText()).toBe("3,549.76 ZKAS"), { timeout: 6000 });
    const fig = amt()!;
    expect(fig.getAttribute("role")).toBe("button");
    expect(fig.getAttribute("aria-pressed")).toBe("false");
    expect(fig.getAttribute("title")).toBe("3,549.76786369 ZKAS");

    await userEvent.click(fig);
    await waitFor(() => expect(heroText()).toBe("3,549.76786369 ZKAS"));
    expect(amt()!.getAttribute("aria-pressed")).toBe("true");

    await userEvent.click(amt()!);
    await waitFor(() => expect(heroText()).toBe("3,549.76 ZKAS"));
  }, 15_000);

  it("is not a button when there is nothing more to show", async () => {
    current = { balance_sompi: "354950000000", balance_fc: "3549.50000000", spendable_fc: "3549.50000000" };
    await mountApp();
    await waitFor(() => expect(heroText()).toBe("3,549.5 ZKAS"), { timeout: 6000 });
    expect(amt()!.getAttribute("role")).toBeNull();
    expect(amt()!.getAttribute("tabindex")).toBeNull();
  }, 15_000);

  it("keeps every decimal of a balance under 0.01", async () => {
    current = { balance_sompi: "12345", balance_fc: "0.00012345", spendable_fc: "0.00012345" };
    await mountApp();
    await waitFor(() => expect(heroText()).toBe("0.00012345 ZKAS"), { timeout: 6000 });
    expect(amt()!.getAttribute("role")).toBeNull();
  }, 15_000);
});
