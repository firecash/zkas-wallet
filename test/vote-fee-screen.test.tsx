import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@testing-library/react";

// What the poll card says when a vote cannot be posted now, and when it can: before, a wallet
// whose coins were all voting was let prove its vote (minutes on a phone) and then told it "was
// not sent ... try again in a few minutes", which never helped; a wallet whose coins had just
// moved (a payment's change) was told it "held no coins when this poll was set up".

const standingFx = vi.fn();
const planFx = vi.fn();
vi.mock("../src/vote", async (orig) => ({
  ...(await orig<typeof import("../src/vote")>()),
  standing: (...a: unknown[]) => standingFx(...a),
  planVote: (...a: unknown[]) => planFx(...a),
  ballotOutcomes: async () => new Map(),
}));
vi.mock("../src/webengine", async (orig) => ({ ...(await orig<typeof import("../src/webengine")>()), browserModeChosen: () => false }));
vi.mock("../src/pinpolicy", async (orig) => ({ ...(await orig<typeof import("../src/pinpolicy")>()), protect: async () => ({ release: () => undefined }) }));

import i18n, { applyLanguage } from "../src/i18n";
import { YourVote } from "../src/pages/Vote";
import type { Poll, Standing } from "../src/vote";
import type { Status } from "../src/api";

const poll = {
  id: "p1",
  poll_hex: "00",
  tip_daa: 100,
  ready: true,
  open: true,
  closed: false,
  final: false,
  totals_sompi: ["0", "0"],
  ballots_counted: 0,
  relay: false,
  info: { id: "p1", title: "Is ZKas cool?", choices: ["yes", "no"], close_daa: 1e12, open_daa: 0, snapshot_daa: 10, hold: "unspent", any_anchor: true, revote: true, never_closes: true } as unknown as Poll["info"],
} as unknown as Poll;
const status = { address: "zkas:me", synced: true, spendable_fc: "150", balance_fc: "150", next_spendable_eta_secs: 600 } as unknown as Status;
const base: Standing = {
  heldSompi: 15_000_000_000n,
  coins: 3,
  cast: [],
  unsettled: [],
  freeSompi: 15_000_000_000n,
  freeBallots: 1,
  spentSinceSnapshot: false,
  oddLeftOutSompi: 0n,
  exposes: false,
  laterSompi: 0n,
  laterReadySecs: null,
  anchorLater: true,
  fee: { kind: "setAside", position: 6, sompi: 5_000_000_000n },
};

beforeEach(() => {
  standingFx.mockReset();
  planFx.mockReset();
});
afterEach(async () => {
  cleanup();
  await applyLanguage("en");
});

describe("the poll card", () => {
  it("names the coin that pays the fee and stays out of the vote", async () => {
    standingFx.mockResolvedValue(base);
    planFx.mockResolvedValue({ pollId: "p1", choice: 0, groups: [{ positions: [1, 2], weight_sompi: "10000000000" }], weightSompi: 10_000_000_000n, remaining: 0, feeCoin: { position: 6, sompi: 5_000_000_000n } });
    const { container, findByText } = render(<YourVote poll={poll} status={status} onVoted={() => undefined} />);
    fireEvent.click(await findByText("yes"));
    fireEvent.click(await findByText(/Vote “yes”/));
    await findByText(/Confirm/);
    expect(container.textContent).toContain("One coin (50 ZKAS) pays the network fee for posting");
    // The plan was asked for knowing that this wallet posts its own ballot.
    expect(planFx.mock.calls[0][6]).toBe(true);
  });

  it("says why nothing can pay and when it can, and offers no vote that would fail at the end", async () => {
    standingFx.mockResolvedValue({ ...base, fee: { kind: "noFeeCoin" } });
    const { container, findByText } = render(<YourVote poll={poll} status={status} onVoted={() => undefined} />);
    fireEvent.click(await findByText("yes"));
    await waitFor(() => expect(container.textContent).toMatch(/Your newest coin settles at about/));
    const button = [...container.querySelectorAll("button")].find((b) => /Vote “yes”/.test(b.textContent ?? ""))!;
    expect(button.disabled).toBe(true);
  });

  it("says coins that just moved can vote soon, instead of 'held no coins'", async () => {
    standingFx.mockResolvedValue({ ...base, heldSompi: 0n, coins: 0, freeSompi: 0n, freeBallots: 0, laterSompi: 14_990_000_000n, laterReadySecs: 1200, fee: { kind: "noFeeCoin" } });
    const { container } = render(<YourVote poll={poll} status={status} onVoted={() => undefined} />);
    await waitFor(() => expect(container.textContent).toMatch(/149\.9 ZKAS of yours is too new to vote in this poll yet/));
    expect(container.textContent).not.toMatch(/held no coins/);
  });

  it("says it in the reader's language", async () => {
    await applyLanguage("ru");
    standingFx.mockResolvedValue({ ...base, heldSompi: 0n, coins: 0, freeSompi: 0n, freeBallots: 0, laterSompi: 14_990_000_000n, laterReadySecs: null, fee: { kind: "noFeeCoin" } });
    const { container } = render(<YourVote poll={poll} status={status} onVoted={() => undefined} />);
    await waitFor(() => expect(container.textContent).toMatch(/слишком новые/));
  });

  it("shows that it is checking while the plan is read, and takes no second tap", async () => {
    standingFx.mockResolvedValue(base);
    let finish: (v: unknown) => void = () => undefined;
    planFx.mockImplementation(() => new Promise((r) => (finish = r)));
    const { container, findByText } = render(<YourVote poll={poll} status={status} onVoted={() => undefined} />);
    fireEvent.click(await findByText("yes"));
    const button = await findByText(/Vote “yes”/);
    fireEvent.click(button);
    await findByText(/Checking which of your coins can vote/);
    fireEvent.click(container.querySelector("button[aria-busy='true']")!);
    expect(planFx).toHaveBeenCalledTimes(1);
    finish({ pollId: "p1", choice: 0, groups: [], weightSompi: 0n, remaining: 0, feeBlocked: true });
    await waitFor(() => expect(container.textContent).toMatch(/Your newest coin settles at about/));
  });
});
