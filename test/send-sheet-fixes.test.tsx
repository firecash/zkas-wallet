// rc34 audit P1-9, P1-10, P1-11.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Status } from "../src/api";

const ADDRESS = "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll";
const OTHER = "zkas:pxqyg2wne2q87knpg2z046azzvr6rfrlues72te646kx2ws0vmskk4q8ntweayy6ps6c9vg97fphz7y";
const pin = vi.hoisted(() => ({ calls: 0, release: () => {} }));

function status(): Status {
  return {
    has_wallet: true, address: ADDRESS, network: "mainnet", node_connected: true, daa_score: 1000, synced: true, warming: false,
    scanned_blocks: 1000, chain_len: 1000, balance_sompi: "500000000", balance_fc: "5.00000000", spendable_fc: "5.00000000",
    spendable_sompi: "500000000", spend_ready: true, maturing_fc: "0", note_count: 1, updated_unix: Math.floor(Date.now() / 1000), error: null,
  } as Status;
}

vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      status: vi.fn(async () => status()),
      history: vi.fn(async () => ({ recoverableHistory: true, total: 0, rows: [], pendingOutgoing: [] })),
      balance: vi.fn(async () => ({})),
      watch: vi.fn(async () => ({ address: ADDRESS })),
      prepare: vi.fn(() => new Promise(() => {})),
    },
    chainTx: vi.fn(async () => null),
  };
});
vi.mock("../src/signer", async (orig) => ({
  ...(await orig<typeof import("../src/signer")>()),
  fvkHex: async () => "00".repeat(96),
  ensureSigner: async () => {},
  validateAddress: async () => true,
}));
vi.mock("../src/pinpolicy", async (orig) => {
  const actual = await orig<typeof import("../src/pinpolicy")>();
  return {
    ...actual,
    pinWillBeAsked: () => false,
    // The small-payment allowance answers asynchronously.
    protect: vi.fn(() => {
      pin.calls++;
      return new Promise((resolve) => {
        pin.release = () => resolve({ release: () => {}, allowanceSompi: null });
      });
    }),
  };
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("wallet_token", "testtoken");
  pin.calls = 0;
});
afterEach(cleanup);

async function mountApp(props: Record<string, unknown> = {}) {
  const { default: App } = await import("../src/App");
  const { ToastHost } = await import("../src/toast");
  return render(<ToastHost><App {...props} /></ToastHost>);
}

describe("payment link while Send is open (P1-9)", () => {
  it("fills the open Send screen with the new link at once", async () => {
    localStorage.setItem("device_seed_testtoken", "ab".repeat(32));
    const { queuePaymentLink } = await import("../src/paymentlinks");
    await mountApp();
    await screen.findByText(/Private balance/, {}, { timeout: 8000 });
    queuePaymentLink(`${OTHER}?amount=1.5`);
    act(() => void window.dispatchEvent(new Event("zkas-payment-link")));
    await waitFor(() => expect((document.querySelector('input[inputmode="decimal"]') as HTMLInputElement | null)?.value).toBe("1.5"));
    queuePaymentLink(`${OTHER}?amount=2.75`);
    act(() => void window.dispatchEvent(new Event("zkas-payment-link")));
    await waitFor(() => expect((document.querySelector('input[inputmode="decimal"]') as HTMLInputElement).value).toBe("2.75"));
  });
});

describe("view-only wallet and Send (P1-10)", () => {
  it("opens no empty Send sheet and says it cannot send", async () => {
    localStorage.setItem("watch_fvk_testtoken", "ab".repeat(96));
    await mountApp({ routeTab: "send" });
    await screen.findByText(/view-only wallet: it cannot send/, {}, { timeout: 8000 });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe("Review's Send button (P1-11)", () => {
  async function toReview(offline = false) {
    localStorage.setItem("device_seed_testtoken", "ab".repeat(32));
    const { Send } = await import("../src/App");
    const props = { status: status(), onSent: () => {}, onLeave: () => {}, prefillTo: `${OTHER}?amount=1`, outflow: 0 };
    const r = render(<Send {...props} offline={false} />);
    const review = await screen.findByRole("button", { name: "Review" }, { timeout: 8000 });
    await waitFor(() => expect((review as HTMLButtonElement).disabled).toBe(false), { timeout: 8000 });
    fireEvent.click(review);
    const send = await screen.findByRole("button", { name: /Send 1 ZKAS/ }, { timeout: 8000 });
    if (offline) r.rerender(<Send {...props} offline />);
    return send as HTMLButtonElement;
  }

  it("a double tap asks for one approval", async () => {
    const send = await toReview();
    fireEvent.click(send);
    fireEvent.click(send);
    await new Promise((r) => setTimeout(r, 20));
    expect(pin.calls).toBe(1);
  });

  it("is off while the connection is down, and says why", async () => {
    const send = await toReview(true);
    await waitFor(() => expect(send.disabled).toBe(true));
    expect(screen.getByText("Sending needs a connection.")).toBeTruthy();
  });
});
