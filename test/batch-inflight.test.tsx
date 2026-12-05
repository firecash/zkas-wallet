import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// Batch send survives the lock screen the way a payment from Send does (lib/sendjob): the page
// that comes back shows the batch still going and then its outcome, never a live button that
// would pay everyone again; a double tap starts one batch; the idle auto-lock waits for it.
let release: (() => void) | null = null;
let fail: ((e: Error) => void) | null = null;
const deviceSend = vi.fn(
  (..._a: unknown[]) =>
    new Promise<{ txid: string; txids: string[] }>((res, rej) => {
      release = () => res({ txid: "s", txids: ["s"] });
      fail = rej;
    }),
);
vi.mock("../src/webengine", async (orig) => {
  const actual = await orig<typeof import("../src/webengine")>();
  return { ...actual, browserModeChosen: () => false };
});
vi.mock("../src/lib/deviceseed", async (orig) => {
  const actual = await orig<typeof import("../src/lib/deviceseed")>();
  return { ...actual, resolveDeviceSeed: async () => "11".repeat(32) };
});
vi.mock("../src/noncustodial", async (orig) => {
  const actual = await orig<typeof import("../src/noncustodial")>();
  return { ...actual, sendNonCustodial: (...a: unknown[]) => deviceSend(...a) };
});

import "../src/i18n";
import { WalletTools } from "../src/pages/WalletTools";
import { _resetSendJobForTests, loadSendMarker, sendInProgress } from "../src/lib/sendjob";
import type { Status } from "../src/api";

const status = { has_wallet: true, synced: true, note_count: 6, address: "zkas:x", network: "mainnet" } as unknown as Status;
const ADDR = "zkas:py82h42m9qjff0knpcmllzq3c7qhurje5auh4tq2ceagf69wjpf23djwwmqr26zhsua8rrglrwdltsh";

const show = () => render(<MemoryRouter initialEntries={["/tools?tab=batch"]}><WalletTools status={status} /></MemoryRouter>);
const start = () => {
  fireEvent.change(document.querySelector("textarea")!, { target: { value: `${ADDR},1.5` } });
  fireEvent.click(screen.getByRole("button", { name: /Review & send/ }));
};

beforeEach(() => {
  _resetSendJobForTests();
  deviceSend.mockClear();
  release = null;
  fail = null;
  localStorage.clear();
});
afterEach(() => cleanup());

describe("batch send in flight", () => {
  it("a double tap starts one batch, and the job holds off the auto-lock while it runs", async () => {
    show();
    start();
    fireEvent.click(screen.getByRole("button", { name: /Building|Review & send/ }));
    await waitFor(() => expect(deviceSend).toHaveBeenCalledTimes(1));
    expect(sendInProgress()).toBe(true);
    // No single-payment marker: it would name one line as the whole batch.
    expect(loadSendMarker()).toBeNull();
    release!();
    await waitFor(() => expect(sendInProgress()).toBe(false));
    expect(deviceSend).toHaveBeenCalledTimes(1);
  });

  it("a screen remounted mid-batch (the lock screen came and went) shows it running, then its outcome", async () => {
    const first = show();
    start();
    await waitFor(() => expect(deviceSend).toHaveBeenCalledTimes(1));
    first.unmount(); // the lock screen replaces the tree
    show();
    expect(screen.getByText(/A batch payment is being sent/)).toBeInTheDocument();
    fireEvent.change(document.querySelector("textarea")!, { target: { value: `${ADDR},1.5` } });
    expect(screen.getByRole("button", { name: /Review & send/ })).toBeDisabled();
    release!();
    expect(await screen.findByText(/Paid 1/)).toBeInTheDocument();
    expect(screen.queryByText(/A batch payment is being sent/)).not.toBeInTheDocument();
    expect(deviceSend).toHaveBeenCalledTimes(1);
  });

  it("a failure that happened while the screen was away is shown when it comes back", async () => {
    const first = show();
    start();
    await waitFor(() => expect(deviceSend).toHaveBeenCalledTimes(1));
    first.unmount();
    fail!(new Error("not enough spendable coins yet"));
    await waitFor(() => expect(sendInProgress()).toBe(false));
    show();
    expect(await screen.findByText(/not enough spendable coins yet/)).toBeInTheDocument();
  });

  it("an earlier payment's unknown-outcome marker is left alone by a batch", async () => {
    localStorage.setItem("zkas_send_marker", JSON.stringify({ token: "t", to: ADDR, amountFc: 3, at: Date.now(), rid: "r-1" }));
    show();
    start();
    await waitFor(() => expect(deviceSend).toHaveBeenCalledTimes(1));
    const { noteSendRequestId } = await import("../src/lib/sendjob");
    noteSendRequestId("batch-line-rid");
    release!();
    await waitFor(() => expect(sendInProgress()).toBe(false));
    expect(loadSendMarker()?.rid).toBe("r-1");
  });
});
