import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The request id of a payment is kept BEFORE /prepare, so a payment whose screen was torn down
// mid-send (app lock, reload, killed app) cannot be built a second time under a fresh id.
const { prepare, submit, fvkHex, verifyAndSignPayment } = vi.hoisted(() => ({
  prepare: vi.fn(),
  submit: vi.fn(),
  fvkHex: vi.fn(async () => "00".repeat(96)),
  verifyAndSignPayment: vi.fn(async () => [{ index: 0, sig: "sig" }]),
}));
vi.mock("../src/api", () => ({ api: { prepare, submit } }));
vi.mock("../src/signer", () => ({ fvkHex, verifyAndSignPayment }));

import { prepareKey, sendNonCustodial } from "../src/noncustodial";
import {
  _resetSendJobForTests, attachSentRecorder, beginSendJob, deliverSent, endSendJob, freshSendMarker, loadSendMarker, sendInProgress,
} from "../src/lib/sendjob";

const SEED = "ab".repeat(32);
const prep = (session: string) => ({
  session, bundle_hex: "aa", disclosure: {}, spend_auth: [{ index: 0 }],
  amount_sompi_exact: "500000000", fee_sompi_exact: "3000000", remaining_sompi_exact: "0",
});
const intent = prepareKey("zkas:dest", 500000000n, undefined, undefined, false);
const stored = () => JSON.parse(localStorage.getItem("zkas_unknown_submits") || "{}") as Record<string, { rid: string }>;

beforeEach(() => {
  localStorage.clear();
  prepare.mockReset();
  submit.mockReset();
  _resetSendJobForTests();
});

describe("the request id is kept before /prepare", () => {
  it("is on disk when /prepare is asked, under the payment's intent", async () => {
    let seenAtPrepare: string | undefined;
    prepare.mockImplementation(async (...a: unknown[]) => {
      seenAtPrepare = stored()[intent]?.rid;
      expect(seenAtPrepare).toBe(a[6]);
      return prep("s1");
    });
    submit.mockResolvedValue({ txid: "t", amount_sompi: 500000000, fee_sompi: 3000000 });
    await sendNonCustodial(SEED, "mainnet", "zkas:dest", 5);
    expect(typeof seenAtPrepare).toBe("string");
  });

  it("a resend while the first is still being proven carries the SAME id (walletd answers 'already sent')", async () => {
    let releaseFirst!: (v: unknown) => void;
    prepare.mockImplementationOnce(() => new Promise((r) => { releaseFirst = r; }));
    submit.mockResolvedValueOnce({ txid: "tx-1", amount_sompi: 500000000, fee_sompi: 3000000 });
    const first = sendNonCustodial(SEED, "mainnet", "zkas:dest", 5);
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    const firstId = prepare.mock.calls[0][6];

    // The remounted screen's resend (what the "still being sent" screen now prevents, and what
    // walletd still catches if it happens): same id, so the answer is the original transaction.
    prepare.mockRejectedValueOnce(
      Object.assign(new Error("already sent"), {
        httpStatus: 409,
        alreadySent: { txid: "tx-1", amount_sompi: 500000000, fee_sompi: 3000000, amount_sompi_exact: "500000000", fee_sompi_exact: "3000000" },
      }),
    );
    const second = sendNonCustodial(SEED, "mainnet", "zkas:dest", 5);
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    expect(prepare.mock.calls[1][6]).toBe(firstId);
    releaseFirst(prep("s1"));
    expect((await first).txid).toBe("tx-1");
    expect((await second).txid).toBe("tx-1");
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("success forgets it: the next identical payment is a new payment", async () => {
    prepare.mockResolvedValue(prep("s"));
    submit.mockResolvedValue({ txid: "t", amount_sompi: 500000000, fee_sompi: 3000000 });
    await sendNonCustodial(SEED, "mainnet", "zkas:dest", 5);
    expect(stored()[intent]).toBeUndefined();
  });

  it("a definite failure forgets it", async () => {
    prepare.mockRejectedValueOnce(new Error("insufficient matured funds"));
    await expect(sendNonCustodial(SEED, "mainnet", "zkas:dest", 5)).rejects.toThrow();
    expect(stored()[intent]).toBeUndefined();
    // And a walletd refusal of the broadcast itself is definite too.
    prepare.mockResolvedValueOnce(prep("s1"));
    submit.mockRejectedValueOnce(Object.assign(new Error("rejected transaction"), { httpStatus: 400 }));
    await expect(sendNonCustodial(SEED, "mainnet", "zkas:dest", 5)).rejects.toThrow();
    expect(stored()[intent]).toBeUndefined();
  });

  it("a definite failure of a RETRY keeps the id: the earlier attempt's fate is still unknown", async () => {
    prepare.mockResolvedValueOnce(prep("s1"));
    submit.mockRejectedValueOnce(Object.assign(new Error("timed out"), { timedOut: true }));
    await expect(sendNonCustodial(SEED, "mainnet", "zkas:dest", 5)).rejects.toThrow();
    const id = stored()[intent].rid;
    prepare.mockRejectedValueOnce(new Error("insufficient matured funds"));
    await expect(sendNonCustodial(SEED, "mainnet", "zkas:dest", 5)).rejects.toThrow();
    expect(stored()[intent].rid).toBe(id);
  });
});

describe("the in-flight job and its marker", () => {
  it("marks a payment in flight until it settles; a definite end clears the marker", () => {
    beginSendJob({ token: "t1", to: "zkas:dest", amountFc: 5 });
    expect(sendInProgress()).toBe(true);
    expect(freshSendMarker("t1")).toMatchObject({ to: "zkas:dest", amountFc: 5 });
    expect(freshSendMarker("other")).toBeNull();
    endSendJob(true);
    expect(sendInProgress()).toBe(false);
    expect(loadSendMarker()).toBeNull();
  });

  it("an unknown end keeps the marker, with the request id sendNonCustodial gave it", async () => {
    beginSendJob({ token: "t1", to: "zkas:dest", amountFc: 5 });
    prepare.mockResolvedValueOnce(prep("s1"));
    submit.mockRejectedValueOnce(Object.assign(new Error("unreachable"), { unreachable: true }));
    await expect(sendNonCustodial(SEED, "mainnet", "zkas:dest", 5)).rejects.toThrow();
    endSendJob(false, "not known");
    expect(loadSendMarker()?.rid).toBe(prepare.mock.calls[0][6]);
  });

  it("a result with no screen to take it waits for the next recorder", () => {
    deliverSent([{ txid: "a" }]);
    const got: unknown[] = [];
    attachSentRecorder((rows) => got.push(...rows));
    expect(got).toEqual([{ txid: "a" }]);
    deliverSent([{ txid: "b" }]);
    expect(got).toEqual([{ txid: "a" }, { txid: "b" }]);
  });
});

describe("the idle auto-lock waits for a payment in flight", () => {
  afterEach(async () => {
    vi.useRealTimers();
    const { lock } = await import("../src/applock");
    lock();
    localStorage.clear();
  });

  it("does not lock an open app mid-send, and resumes counting after it", async () => {
    const { enableLock, installAutoLock, isUnlocked, setLockAfterSetting } = await import("../src/applock");
    const { setMasterMnemonic } = await import("../src/accounts");
    setMasterMnemonic("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about");
    await enableLock("pw", "passphrase");
    setLockAfterSetting(30);
    vi.useFakeTimers();
    let locked = 0;
    installAutoLock(() => locked++);
    beginSendJob({ token: "t1", to: "zkas:dest", amountFc: 5 });
    vi.advanceTimersByTime(120_000);
    expect(isUnlocked()).toBe(true);
    expect(locked).toBe(0);
    endSendJob(true);
    vi.advanceTimersByTime(31_000);
    expect(isUnlocked()).toBe(false);
    expect(locked).toBe(1);
  });
});
