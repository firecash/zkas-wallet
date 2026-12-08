// "Send seemed slow; give the effect of coins arriving fast" (owner, 5 Dec). Driven through the
// real App: the moment the service answers the submit, the payment is Sent (Done view, a
// "confirming" line that turns into "confirmed", the balance down, the sound once); a payment the
// network never took is taken back clearly; money arriving sounds and notifies at first sight,
// not again when it settles; the change from a payment says when it can be spent.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Status } from "../src/api";

const ADDRESS = "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll";
const OTHER = "zkas:pxqyg2wne2q87knpg2z046azzvr6rfrlues72te646kx2ws0vmskk4q8ntweayy6ps6c9vg97fphz7y";
const TX = "c".repeat(64);

let current: Status;
function base(over: Partial<Status> = {}): Status {
  return {
    has_wallet: true, address: ADDRESS, network: "mainnet", node_connected: true, daa_score: 1000,
    synced: true, warming: false, scanned_blocks: 1000, chain_len: 1000, balance_sompi: "500000000",
    balance_fc: "5.00000000", spendable_fc: "5.00000000", maturing_fc: "0", note_count: 1,
    updated_unix: Math.floor(Date.now() / 1000), error: null, ...over,
  };
}

const { send, requestStatus, chainTx, played, notified } = vi.hoisted(() => ({
  send: vi.fn(),
  requestStatus: vi.fn(),
  chainTx: vi.fn(),
  played: [] as string[],
  notified: [] as string[],
}));

vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      status: vi.fn(async () => current),
      history: vi.fn(async () => ({ recoverableHistory: true, total: 0, rows: [], pendingOutgoing: [] })),
      balance: vi.fn(async () => ({})),
      rescan: vi.fn(async () => ({ rescanning: true })),
      watch: vi.fn(async () => ({ address: ADDRESS })),
      warm: vi.fn(async () => ({})),
      send: vi.fn(), prepare: vi.fn(), submit: vi.fn(), sign: vi.fn(), verify: vi.fn(),
      requestStatus,
    },
    chainTx,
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
vi.mock("../src/sounds", async (orig) => ({
  ...(await orig<typeof import("../src/sounds")>()),
  playSound: (k: string) => played.push(k),
}));
vi.mock("../src/toast", async (orig) => ({
  ...(await orig<typeof import("../src/toast")>()),
  notifyOs: (title: string) => notified.push(title),
}));
// Two "came back" answers in a row are what turns a payment into a returned one; in the app they
// are a minute apart, here they are as fast as the confirmation lookups.
vi.mock("../src/sendstate", async (orig) => ({ ...(await orig<typeof import("../src/sendstate")>()), RETURN_CHECK_EVERY_MS: 0 }));

async function mountApp() {
  const { default: App } = await import("../src/App");
  const { ToastHost } = await import("../src/toast");
  return render(<ToastHost><App /></ToastHost>);
}

function heroText(): string {
  return document.querySelector(".card.balance .amt")?.textContent ?? "";
}

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("wallet_token", "testtoken");
  current = base();
  send.mockReset();
  requestStatus.mockReset();
  chainTx.mockReset();
  chainTx.mockResolvedValue(null);
  played.length = 0;
  notified.length = 0;
  const { _resetSendJobForTests } = await import("../src/lib/sendjob");
  _resetSendJobForTests();
});

describe("a payment is Sent the moment the service took it", () => {
  it("Done at once: confirming then confirmed, the balance down by amount + fee, the sound once", async () => {
    send.mockResolvedValue({ txid: TX, amount_sompi: 150000000, fee_sompi: 3000000, txids: [TX], parts: [{ txid: TX, amount_sompi: 150000000, fee_sompi: 3000000 }], rid: "rid-1" });
    const user = userEvent.setup();
    await mountApp();
    await waitFor(() => expect(heroText()).toContain("5"));
    await user.click(await screen.findByRole("button", { name: "Send ZKAS" }));
    await user.type(await screen.findByPlaceholderText("zkas:…"), OTHER);
    await user.type(screen.getByPlaceholderText("0.00"), "1.5");
    await user.click(screen.getByRole("button", { name: "Review" }));
    await user.click(await screen.findByRole("button", { name: "Send 1.5 ZKAS" }));

    // No wait for the chain: the Done view and its "confirming" line come with the submit's answer.
    expect(await screen.findByText("Confirming on the network…")).toBeInTheDocument();
    expect(played.filter((k) => k === "sent")).toHaveLength(1);
    // The record carries the request id the service can be asked about later.
    const { loadTxs } = await import("../src/localtx");
    expect(loadTxs()[0]).toMatchObject({ txid: TX, pending: true, rid: "rid-1" });
    // The balance is down by what left (1.5 + 0.03) before the engine reports anything.
    await waitFor(() => expect(heroText()).toContain("3.47"), { timeout: 5000 });

    // The engine now reports the same spend as its own pending_out: counted once, not twice.
    current = base({ pending_out_fc: "1.53000000", pending_out_sompi: "153000000" });
    await new Promise((r) => setTimeout(r, 1500));
    expect(heroText()).toContain("3.47");

    // The chain answers: the line turns to Confirmed, with no second sound.
    chainTx.mockResolvedValue({ confirmations: 2 });
    expect(await screen.findByText("Confirmed", {}, { timeout: 8000 })).toBeInTheDocument();
    expect(played.filter((k) => k === "sent")).toHaveLength(1);
  }, 20_000);
});

describe("a payment the network never took is taken back clearly", () => {
  it("the row says so, the balance stops counting it, and the user is told", async () => {
    const { recordSend, loadTxs } = await import("../src/localtx");
    // Sent four minutes ago, never seen on chain; the service has since given the coins back.
    recordSend({ txid: TX, to: OTHER, amountFc: 1.5, feeFc: 0.03, spentFc: 1.53, preFc: 5, ts: Date.now() - 4 * 60_000, rid: "rid-2" });
    requestStatus.mockResolvedValue({ request_id: "rid-2", state: "sent", transactions: [{ txid: TX, state: "returned" }] });
    await mountApp();
    // While it is still in doubt, the balance carries the optimistic subtraction.
    await waitFor(() => expect(heroText()).toContain("3.47"), { timeout: 5000 });
    // Two agreeing answers, then: told, reverted, and the row says what happened.
    expect(await screen.findByText("Payment did not go through", {}, { timeout: 15_000 })).toBeInTheDocument();
    expect(requestStatus).toHaveBeenCalledWith("rid-2");
    expect(loadTxs()[0]).toMatchObject({ returned: true, pending: false });
    await waitFor(() => expect(heroText()).toMatch(/^5(\.00)? ZKAS/), { timeout: 5000 });
    expect(await screen.findByText(/did not go through · coins back/)).toBeInTheDocument();
  }, 25_000);

  it("an ambiguous answer never takes a payment back (after an engine restart a settled one reads the same)", async () => {
    const { recordSend, loadTxs } = await import("../src/localtx");
    recordSend({ txid: TX, to: OTHER, amountFc: 1.5, feeFc: 0.03, spentFc: 1.53, preFc: 5, ts: Date.now() - 4 * 60_000, rid: "rid-4" });
    requestStatus.mockResolvedValue({ request_id: "rid-4", state: "sent", transactions: [{ txid: TX, state: "returned_or_settled" }] });
    await mountApp();
    // Two agreeing answers is what made the old rule take it back: wait for both, then some.
    await waitFor(() => expect(requestStatus.mock.calls.filter((c) => c[0] === "rid-4").length).toBeGreaterThanOrEqual(2), { timeout: 20_000 });
    await new Promise((r) => setTimeout(r, 3000));
    expect(screen.queryByText("Payment did not go through")).toBeNull();
    expect(loadTxs()[0].returned).toBeFalsy();
    expect(heroText()).toContain("3.47");
  }, 35_000);

  it("a payment the chain has confirmed is never asked about", async () => {
    const { recordSend, applyChainStatus } = await import("../src/localtx");
    recordSend({ txid: TX, to: OTHER, amountFc: 1.5, feeFc: 0.03, spentFc: 1.53, preFc: 5, ts: Date.now() - 4 * 60_000, rid: "rid-3" });
    applyChainStatus(TX, 120);
    chainTx.mockResolvedValue({ confirmations: 240 });
    requestStatus.mockResolvedValue({ request_id: "rid-3", state: "sent", transactions: [{ txid: TX, state: "returned_or_settled" }] });
    await mountApp();
    await new Promise((r) => setTimeout(r, 3000));
    expect(requestStatus).not.toHaveBeenCalled();
    expect(screen.queryByText("Payment did not go through")).toBeNull();
  }, 10_000);
});

describe("money arriving: announced at first sight, once", () => {
  it("sound and notification when pending_in rises; nothing again when it settles", async () => {
    await mountApp();
    await waitFor(() => expect(heroText()).toContain("5"));
    // Baseline poll seen; now a payment of 2 shows up in the preview.
    await new Promise((r) => setTimeout(r, 1200));
    current = base({ pending_in_fc: "2.00000000", pending_in_sompi: "200000000" });
    expect((await screen.findAllByText("2 ZKAS arriving", {}, { timeout: 5000 })).length).toBeGreaterThan(0);
    await waitFor(() => expect(played.filter((k) => k === "received")).toHaveLength(1));
    expect(notified).toEqual(["ZKAS arriving"]);
    // It settles: the final balance rises by the same 2. No second sound, notification or toast.
    current = base({ balance_fc: "7.00000000", balance_sompi: "700000000", spendable_fc: "5.00000000", maturing_fc: "2.00000000" });
    await waitFor(() => expect(heroText()).toMatch(/^7/), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 2500));
    expect(played.filter((k) => k === "received")).toHaveLength(1);
    expect(notified).toEqual(["ZKAS arriving"]);
    expect(screen.queryByText(/Received 2 ZKAS/)).toBeNull();
  }, 20_000);
});

describe("change that is not spendable yet says when it will be", () => {
  it("the home line and the Send form name the wait and what is sendable now", async () => {
    const { recordSend, applyPendingCleared } = await import("../src/localtx");
    // A payment a minute ago; the service already parked its coin, so the record is no longer
    // subtracted and the whole remaining balance is change on its way back.
    recordSend({ txid: TX, to: OTHER, amountFc: 1.5, feeFc: 0.03, spentFc: 1.53, preFc: 5, ts: Date.now() - 60_000 });
    applyPendingCleared(new Set([TX]));
    current = base({ balance_fc: "0.00000000", balance_sompi: "0", spendable_fc: "0", maturing_fc: "0", pending_change_fc: "3.47000000", pending_change_sompi: "347000000" });
    const user = userEvent.setup();
    await mountApp();
    expect(await screen.findByText(/Change returning: 3\.47 ZKAS · spendable in about (9|10) minutes/, {}, { timeout: 5000 })).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Send ZKAS" }));
    expect(await screen.findByText(/3\.47 ZKAS is still settling · sendable in about (9|10) minutes/)).toBeInTheDocument();
  }, 15_000);

  it("the engine's own figure wins over the estimate", async () => {
    current = base({ balance_fc: "1.00000000", spendable_fc: "0", maturing_fc: "0", pending_change_fc: "1.00000000", next_spendable_eta_secs: 125 });
    const { settlingEtaSecs } = await import("../src/sendstate");
    expect(settlingEtaSecs(current, [])).toBe(125);
  });
});

// Owner, 8 Dec: tapping Paste with an empty clipboard, or one holding something else, said "This
// browser won't share the clipboard" in the Android app. Text that is not an address also landed
// in the recipient field and emptied the amount.
describe("Paste on Send", () => {
  it("text that is nothing like an address leaves the form as it was and says so", async () => {
    const user = userEvent.setup(); // installs its own clipboard: write into that one
    await navigator.clipboard.writeText("hello there");
    await mountApp();
    await waitFor(() => expect(heroText()).toContain("5"));
    await user.click(await screen.findByRole("button", { name: "Send ZKAS" }));
    await user.type(screen.getByPlaceholderText("0.00"), "1.5");
    await user.click(screen.getByRole("button", { name: "Paste" }));
    expect(await screen.findByText("The clipboard doesn't hold a ZKAS address")).toBeInTheDocument();
    expect(screen.queryByText("This browser won't share the clipboard")).toBeNull();
    expect((screen.getByPlaceholderText("zkas:…") as HTMLInputElement).value).toBe("");
    expect((screen.getByPlaceholderText("0.00") as HTMLInputElement).value).toBe("1.5");
  }, 20_000);

  it("an address is pasted in", async () => {
    const user = userEvent.setup();
    await navigator.clipboard.writeText(` ${OTHER}\n`);
    await mountApp();
    await waitFor(() => expect(heroText()).toContain("5"));
    await user.click(await screen.findByRole("button", { name: "Send ZKAS" }));
    await user.click(screen.getByRole("button", { name: "Paste" }));
    // A valid address folds into the recipient block, which shows it.
    await waitFor(() => expect(screen.queryByPlaceholderText("zkas:…")).toBeNull());
    expect(document.body.textContent).not.toContain("The clipboard doesn't hold");
  }, 20_000);
});
