// rc34 audit P1-13: the "payment may have gone out" screen never asked again by itself (Back is
// off while it waits), and a payment it then found sent was not recorded on this device.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const answers = vi.hoisted(() => ({ list: [] as Array<unknown>, calls: 0 }));
vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      requestStatus: vi.fn(async () => {
        answers.calls++;
        return answers.list.shift() ?? { state: "in_progress" };
      }),
    },
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const TO = "zkas:pxqyg2wne2q87knpg2z046azzvr6rfrlues72te646kx2ws0vmskk4q8ntweayy6ps6c9vg97fphz7y";

describe("payment may have gone out", () => {
  it("asks again every few seconds and records the payment once it is sent", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    answers.calls = 0;
    answers.list = [
      { request_id: "r1", state: "in_progress" },
      { request_id: "r1", state: "in_progress" },
      { request_id: "r1", state: "sent", amount_sompi_exact: "150000000", fee_sompi_exact: "10000", transactions: [{ txid: "aa".repeat(32), state: "accepted" }] },
    ];
    const { SendStillGoing, STILL_GOING_RECHECK_MS } = await import("../src/App");
    const onRecord = vi.fn();
    render(<SendStillGoing marker={{ token: "t", to: TO, amountFc: 1.5, at: Date.now(), rid: "r1" }} onDone={() => {}} onHistory={() => {}} onRecord={onRecord} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(answers.calls).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(STILL_GOING_RECHECK_MS + 10); });
    expect(answers.calls).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(STILL_GOING_RECHECK_MS + 10); });
    expect(answers.calls).toBe(3);
    expect(onRecord).toHaveBeenCalledTimes(1);
    const [rows] = onRecord.mock.calls[0];
    expect(rows).toEqual([expect.objectContaining({ txid: "aa".repeat(32), to: TO, amountFc: 1.5, feeFc: 0.0001 })]);
    // Settled: no more asking.
    await act(async () => { await vi.advanceTimersByTimeAsync(STILL_GOING_RECHECK_MS * 3); });
    expect(answers.calls).toBe(3);
    expect(screen.getByRole("button", { name: /Done|OK/i })).toBeTruthy();
  });

  it("an old payment found sent is not recorded again (the scan has it)", async () => {
    answers.calls = 0;
    answers.list = [{ request_id: "r2", state: "sent", transactions: [{ txid: "bb".repeat(32), state: "accepted" }] }];
    const { SendStillGoing } = await import("../src/App");
    const onRecord = vi.fn();
    render(<SendStillGoing marker={{ token: "t", to: TO, amountFc: 1, at: Date.now() - 20 * 60_000, rid: "r2" }} onDone={() => {}} onHistory={() => {}} onRecord={onRecord} />);
    await screen.findByRole("button", { name: /Done|OK/i });
    expect(onRecord).not.toHaveBeenCalled();
  });
});
