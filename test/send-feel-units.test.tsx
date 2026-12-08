// The pure parts of the send feel: the phase of a sent payment, the change countdown, the
// return check, the revert, the arrival attribution of coins that came back, the honest
// diagnostics labels and the collapsed transport noise in the log view.
import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import "../src/i18n";
import { ACCEPT_GUESS_SECS, CHANGE_MATURITY_BLUE, RETURN_CHECK_AFTER_MS, requestSaysReturned, sentPhase, settlingEtaSecs, settlingFc, wantsReturnCheck } from "../src/sendstate";
import { loadTxs, markReturned, pendingTotal, recordSend, applyChainStatus } from "../src/localtx";
import { arrivalAmount, ownActivityExplainsRise, SETTLING_WINDOW_MS } from "../src/arrivals";
import { collapseTransportNoise, isTransportNoise } from "../src/diag/parts";
import type { Status } from "../src/api";

const TX = "d".repeat(64);
const NOW = 1_800_000_000_000;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("wallet_token", "t1");
});

describe("a sent payment's phase", () => {
  it("confirming until the chain answers, confirmed after, returned when the coins came back", () => {
    expect(sentPhase({})).toBe("confirming");
    expect(sentPhase({ confs: 0 })).toBe("confirming");
    expect(sentPhase({ confs: 3 })).toBe("confirmed");
    expect(sentPhase({ confs: 3, returned: true })).toBe("returned");
  });
});

describe("optimistic balance and its revert", () => {
  it("a recorded send subtracts at once; marking it returned gives it back and keeps the row", () => {
    recordSend({ txid: TX, to: "x", amountFc: 1.5, feeFc: 0.03, spentFc: 1.53, preFc: 5, ts: NOW });
    expect(pendingTotal(loadTxs())).toBeCloseTo(1.53);
    const after = markReturned(new Set([TX]), NOW + 1000);
    expect(pendingTotal(after)).toBe(0);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ returned: true, pending: false, returnedAt: NOW + 1000 });
    // Marking twice does not move the moment it was learned.
    expect(markReturned(new Set([TX]), NOW + 9000)[0].returnedAt).toBe(NOW + 1000);
  });

  it("the coins coming back are not announced as money received", () => {
    // Sent 70 minutes ago, never seen on chain (lookups unanswered), reclaimed now.
    const sent = NOW - 70 * 60_000;
    const rows = [{ ts: sent, pending: false, confTries: 50 }];
    expect(arrivalAmount(3.47, 5, true, rows, NOW)).toBeNull();
    // Once known as returned, the window runs from that moment.
    expect(ownActivityExplainsRise([{ ts: NOW - 5 * 3600_000, pending: false, returnedAt: NOW - 60_000 }], NOW)).toBe(true);
    expect(ownActivityExplainsRise([{ ts: NOW - 5 * 3600_000, pending: false, returnedAt: NOW - SETTLING_WINDOW_MS - 1 }], NOW)).toBe(false);
    // A confirmed payment keeps the ordinary 20-minute window.
    expect(ownActivityExplainsRise([{ ts: NOW - 30 * 60_000, pending: false, confs: 40 }], NOW)).toBe(false);
  });
});

describe("the return check", () => {
  it("asks only about a payment with a request id, never confirmed, after a few minutes, within a day", () => {
    const tx = { rid: "r", ts: NOW - RETURN_CHECK_AFTER_MS, confs: undefined, returned: undefined };
    expect(wantsReturnCheck(tx, NOW)).toBe(true);
    expect(wantsReturnCheck({ ...tx, ts: NOW - 60_000 }, NOW)).toBe(false);
    expect(wantsReturnCheck({ ...tx, confs: 1 }, NOW)).toBe(false);
    expect(wantsReturnCheck({ ...tx, rid: undefined }, NOW)).toBe(false);
    expect(wantsReturnCheck({ ...tx, returned: true }, NOW)).toBe(false);
    expect(wantsReturnCheck({ ...tx, ts: NOW - 25 * 3600_000 }, NOW)).toBe(false);
  });

  it("reads walletd's answer: only an explicit `returned` for this transaction", () => {
    expect(requestSaysReturned({ state: "sent", transactions: [{ txid: TX, state: "returned" }] }, TX)).toBe(true);
    // Ambiguous: after an engine restart a payment that went through reads this way too.
    expect(requestSaysReturned({ state: "sent", transactions: [{ txid: TX, state: "returned_or_settled" }] }, TX)).toBe(false);
    expect(requestSaysReturned({ state: "sent", transactions: [{ txid: TX, state: "pending" }] }, TX)).toBe(false);
    expect(requestSaysReturned({ state: "sent", transactions: [{ txid: TX, state: "landed" }] }, TX)).toBe(false);
    expect(requestSaysReturned({ state: "in_progress" }, TX)).toBe(false);
    expect(requestSaysReturned({ state: "sent", transactions: [{ txid: "e".repeat(64), state: "returned" }] }, TX)).toBe(false);
    expect(requestSaysReturned(null, TX)).toBe(false);
  });
});

describe("change countdown", () => {
  const settlingStatus = { maturing_fc: "0", pending_change_fc: "3.47" };
  it("nothing settling: no countdown", () => {
    expect(settlingEtaSecs({ maturing_fc: "0", pending_change_fc: "0" }, [{ ts: NOW }], NOW)).toBeNull();
    expect(settlingFc({ maturing_fc: "1.5", pending_change_fc: "2" })).toBeCloseTo(3.5);
  });
  it("the engine's figure wins", () => {
    expect(settlingEtaSecs({ ...settlingStatus, next_spendable_eta_secs: 90 }, [{ ts: NOW }], NOW)).toBe(90);
    expect(settlingEtaSecs({ ...settlingStatus, maturing_eta_secs: 40 }, [], NOW)).toBe(40);
  });
  it("estimated from the broadcast before the chain answers, from the depth after", () => {
    // Just sent: acceptance guess + the 630 blue score.
    expect(settlingEtaSecs(settlingStatus, [{ ts: NOW }], NOW)).toBe(ACCEPT_GUESS_SECS + CHANGE_MATURITY_BLUE);
    // Two minutes later.
    expect(settlingEtaSecs(settlingStatus, [{ ts: NOW - 120_000 }], NOW)).toBe(ACCEPT_GUESS_SECS + CHANGE_MATURITY_BLUE - 120);
    // The chain said 100 deep 10 s ago: 630 - 110 left.
    expect(settlingEtaSecs(settlingStatus, [{ ts: NOW - 200_000, confs: 100, confAt: NOW - 10_000 }], NOW)).toBe(CHANGE_MATURITY_BLUE - 110);
    // Past the estimate but still settling: never a countdown stuck at zero.
    expect(settlingEtaSecs(settlingStatus, [{ ts: NOW - 700_000 }], NOW)).toBe(30);
    // No send of ours recent enough to explain it: unknown.
    expect(settlingEtaSecs(settlingStatus, [{ ts: NOW - 3 * 3600_000 }], NOW)).toBeNull();
    // A returned payment sends no change back.
    expect(settlingEtaSecs(settlingStatus, [{ ts: NOW, returned: true }], NOW)).toBeNull();
  });
  it("a confirmation learned on the row moves the estimate", () => {
    recordSend({ txid: TX, to: "x", amountFc: 1, feeFc: 0.03, spentFc: 1.03, preFc: 5, ts: Date.now() - 60_000 });
    const before = settlingEtaSecs(settlingStatus, loadTxs())!;
    applyChainStatus(TX, 300);
    const after = settlingEtaSecs(settlingStatus, loadTxs())!;
    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThanOrEqual(CHANGE_MATURITY_BLUE - 301);
  });
});

function status(over: Partial<Status> = {}): Status {
  return {
    has_wallet: true, address: "zkas:x", network: "mainnet", node_connected: true, daa_score: 1000, synced: true,
    scanned_blocks: 1000, chain_len: 1000, balance_sompi: "500000000", balance_fc: "5.00000000",
    note_count: 0, updated_unix: 1, error: null, ...over,
  };
}

describe("diagnostics say what the engine holds, honestly", () => {
  it("a phone wallet: viewing key in the engine, spending key in the app; no '0 notes' beside a balance", async () => {
    const { diagRows } = await import("../src/App");
    localStorage.setItem("zkas_device_seed_t1", "x"); // irrelevant to the label; isWatchOnly reads the view key
    const rows = diagRows(status({ watch_only: true, note_count: 0 }));
    const map = new Map(rows);
    expect(map.get("engine holds")).toBe("viewing key only (the spending key stays in this app)");
    expect(rows.some(([k]) => k === "watch only")).toBe(false);
    expect(map.has("notes")).toBe(false);
  });
  it("a real note count is still shown, and an empty wallet's 0 too", async () => {
    const { diagRows } = await import("../src/App");
    expect(new Map(diagRows(status({ note_count: 4 }))).get("notes")).toBe("4");
    expect(new Map(diagRows(status({ note_count: 0, balance_fc: "0" }))).get("notes")).toBe("0");
  });
});

describe("the log view collapses transport noise", () => {
  const log = [
    "12:00:01 1733 [INFO zkas_walletd] submit: parked 1 spent note(s) for tx abc",
    "1733 [DEBUG] h2::codec::framed_write: send frame=Data",
    "1733 [DEBUG] h2::codec::framed_read: received frame=Headers",
    "12:00:02 1734 [TRACE hyper::proto::h1::conn] flushed 120 bytes",
    "1734 [WARN] h2::proto::connection: connection error: broken pipe",
    "1735 [DEBUG] tonic::transport::channel: reconnecting",
    "1736 [DEBUG] zkas_walletd::sync: page 12 scanned",
  ].join("\n");
  it("each run becomes one marker; warnings and the engine's own lines stay", () => {
    expect(isTransportNoise("1733 [DEBUG] h2::codec::framed_write: send frame=Data")).toBe(true);
    expect(isTransportNoise("1734 [WARN] h2::proto::connection: connection error")).toBe(false);
    expect(isTransportNoise("1736 [DEBUG] zkas_walletd::sync: page 12 scanned")).toBe(false);
    const out = collapseTransportNoise(log, (n) => `[${n} hidden]`);
    expect(out.hidden).toBe(4);
    expect(out.text.split("\n")).toEqual([
      "12:00:01 1733 [INFO zkas_walletd] submit: parked 1 spent note(s) for tx abc",
      "[3 hidden]",
      "1734 [WARN] h2::proto::connection: connection error: broken pipe",
      "[1 hidden]",
      "1736 [DEBUG] zkas_walletd::sync: page 12 scanned",
    ]);
  });
  it("the view shows the collapsed text with a 'show all' switch", async () => {
    const { DebugLogsEngineSection } = await import("../src/App");
    render(<DebugLogsEngineSection on toggle={async () => {}} show={async () => {}} shown text={log} />);
    const pre = screen.getByTestId("engine-log");
    expect(pre.textContent).not.toContain("framed_write");
    expect(pre.textContent).toContain("3 network transport lines hidden");
    expect(pre.textContent).toContain("submit: parked");
    fireEvent.click(screen.getByLabelText(/Show all lines \(4 transport lines hidden\)/));
    expect(screen.getByTestId("engine-log").textContent).toContain("framed_write");
  });
});
