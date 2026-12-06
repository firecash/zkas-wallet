// The app is locked (or the sheet torn down) while a payment is being sent. main.tsx replaces
// the whole tree with the lock screen, so App and Send unmount while the payment's promise keeps
// running. The screen that comes back after unlocking used to restore the draft as an editable
// form with a fresh double-tap guard: one more Confirm paid twice. These drive the real App
// through that: send, unmount mid-payment, mount again.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Status } from "../src/api";

const ADDRESS = "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll";
const OTHER = "zkas:pxqyg2wne2q87knpg2z046azzvr6rfrlues72te646kx2ws0vmskk4q8ntweayy6ps6c9vg97fphz7y";

function status(): Status {
  return {
    has_wallet: true, address: ADDRESS, network: "mainnet", node_connected: true, daa_score: 1000,
    synced: true, warming: false, scanned_blocks: 1000, chain_len: 1000, balance_sompi: "500000000",
    balance_fc: "5.00000000", spendable_fc: "5.00000000", maturing_fc: "0", note_count: 1,
    updated_unix: Math.floor(Date.now() / 1000), error: null,
  };
}

const { send, requestStatus } = vi.hoisted(() => ({ send: vi.fn(), requestStatus: vi.fn() }));

vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      status: vi.fn(async () => status()),
      history: vi.fn(async () => ({ recoverableHistory: true, total: 0, rows: [], pendingOutgoing: [] })),
      balance: vi.fn(async () => ({})),
      rescan: vi.fn(async () => ({ rescanning: true })),
      watch: vi.fn(async () => ({ address: ADDRESS })),
      send: vi.fn(), prepare: vi.fn(), submit: vi.fn(), sign: vi.fn(), verify: vi.fn(),
      requestStatus,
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
vi.mock("../src/lib/deviceseed", async (orig) => ({
  ...(await orig<typeof import("../src/lib/deviceseed")>()),
  resolveDeviceSeed: async () => "ab".repeat(32),
}));
vi.mock("../src/noncustodial", async (orig) => {
  const actual = await orig<typeof import("../src/noncustodial")>();
  return {
    ...actual,
    sendNonCustodial: (...a: unknown[]) => send(...a),
    prepareAhead: () => ({ key: "", startedAt: 0, finishedAt: null, promise: new Promise(() => {}), rid: "x", retry: false }),
  };
});

async function mountApp() {
  const { default: App } = await import("../src/App");
  const { ToastHost } = await import("../src/toast");
  return render(<ToastHost><App /></ToastHost>);
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

async function startPayment() {
  const user = userEvent.setup();
  const view = await mountApp();
  await user.click(await screen.findByRole("button", { name: "Send ZKAS" }));
  await user.type(await screen.findByPlaceholderText("zkas:…"), OTHER);
  await user.type(screen.getByPlaceholderText("0.00"), "1,5");
  await user.click(screen.getByRole("button", { name: "Review" }));
  await user.click(await screen.findByRole("button", { name: "Send 1.5 ZKAS" }));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  return view;
}

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("wallet_token", "testtoken");
  send.mockReset();
  requestStatus.mockReset();
  const { _resetSendJobForTests } = await import("../src/lib/sendjob");
  _resetSendJobForTests();
});

describe("a payment in flight survives the Send screen being torn down", () => {
  it("locked mid-send: the screen that comes back shows the payment, then records its result", async () => {
    const d = deferred<unknown>();
    send.mockImplementation((_seed: string, _net: string, _to: string, _amt: number, _fee: unknown, onStage?: (s: string) => void) => {
      onStage?.("proving");
      return d.promise;
    });
    const first = await startPayment();
    expect(send.mock.calls[0][3]).toBe(1.5); // "1,5" read as 1.5
    first.unmount(); // the lock screen replaces the tree

    const user = userEvent.setup();
    await mountApp();
    await user.click(await screen.findByRole("button", { name: "Send ZKAS" }));
    expect(await screen.findByText("A payment is still being sent")).toBeInTheDocument();
    // No editable form, so nothing to send twice.
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    expect(screen.queryByPlaceholderText("0.00")).toBeNull();

    await act(async () => {
      d.resolve({ txid: "c".repeat(64), amount_sompi: 150000000, fee_sompi: 3000000, parts: [{ txid: "c".repeat(64), amount_sompi: 150000000, fee_sompi: 3000000 }] });
      await d.promise;
    });
    // Recorded by the App that is mounted now (the one that started it is gone).
    await waitFor(() => expect(JSON.stringify({ ...localStorage })).toContain("c".repeat(64)));
    await waitFor(() => expect(screen.queryByText("A payment is still being sent")).toBeNull());
    // The marker is gone: the outcome is known.
    expect(localStorage.getItem("zkas_send_marker")).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    // The paid recipient and amount are not written back as the next payment's draft.
    const { loadSendDraft } = await import("../src/lib/senddraft");
    expect(loadSendDraft("testtoken")).toBeNull();
  });

  it("a definite failure while away comes back as the form with its error, and no marker", async () => {
    const d = deferred<unknown>();
    send.mockImplementation(() => d.promise);
    const first = await startPayment();
    first.unmount();
    const user = userEvent.setup();
    await mountApp();
    await user.click(await screen.findByRole("button", { name: "Send ZKAS" }));
    expect(await screen.findByText("A payment is still being sent")).toBeInTheDocument();
    await act(async () => {
      d.reject(new Error("insufficient matured funds"));
      await d.promise.catch(() => undefined);
    });
    // Not sent, said plainly, with the reason; nothing went out and the draft is kept.
    expect(await screen.findByText("Not sent")).toBeInTheDocument();
    expect(screen.getByText("Your coins are unchanged.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const amount = await screen.findByPlaceholderText("0.00");
    expect(amount).toHaveValue("1,5");
    expect(localStorage.getItem("zkas_send_marker")).toBeNull();
  });

  it("an unknown outcome leaves a marker; the next visit asks walletd instead of offering the form", async () => {
    const { SubmitUnknownError } = await import("../src/noncustodial");
    const d = deferred<unknown>();
    send.mockImplementation(() => {
      // What the real sendNonCustodial does first: the id goes on the marker before /prepare.
      void import("../src/lib/sendjob").then((m) => m.noteSendRequestId("rid-1"));
      return d.promise;
    });
    const first = await startPayment();
    first.unmount();
    await act(async () => {
      d.reject(new SubmitUnknownError("not known"));
      await d.promise.catch(() => undefined);
    });
    expect(JSON.parse(localStorage.getItem("zkas_send_marker")!).rid).toBe("rid-1");

    requestStatus.mockResolvedValue({ request_id: "rid-1", state: "sent", transactions: [{ txid: "d".repeat(64), state: "pending" }] });
    const user = userEvent.setup();
    await mountApp();
    await user.click(await screen.findByRole("button", { name: "Send ZKAS" }));
    expect(await screen.findByText("Payment sent")).toBeInTheDocument();
    expect(requestStatus).toHaveBeenCalledWith("rid-1");
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(localStorage.getItem("zkas_send_marker")).toBeNull();
    expect(await screen.findByPlaceholderText("0.00")).toHaveValue("");
  });
});

describe("a recipient of another network", () => {
  it("is refused on the Send form with a plain reason", async () => {
    const user = userEvent.setup();
    await mountApp();
    await user.click(await screen.findByRole("button", { name: "Send ZKAS" }));
    await user.type(await screen.findByPlaceholderText("zkas:…"), OTHER.replace("zkas:", "zkastest:"));
    await user.type(screen.getByPlaceholderText("0.00"), "1");
    expect(await screen.findByText("This is a testnet address. This wallet is on mainnet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
  });

  it("a payment link's amount is filled in and reads back as the same value", async () => {
    const user = userEvent.setup();
    const { queuePaymentLink } = await import("../src/paymentlinks");
    await mountApp();
    expect(queuePaymentLink(`${OTHER}?amount=1.234`)).toBe(true);
    const amount = await screen.findByPlaceholderText("0.00");
    await waitFor(() => expect(amount).toHaveValue("1.234"));
    expect(screen.queryByText("Check the amount")).toBeNull();
    expect(screen.getByRole("button", { name: "Review" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(/1\.234 ZKAS/)).toBeInTheDocument();
  });
});
