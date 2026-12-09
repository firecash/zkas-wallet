import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import "../src/i18n";
import i18n from "../src/i18n";
import { HistoryRow } from "../src/HistoryList";

// Layout audit, 9 Dec: a payment the chain had confirmed read "sent · confirmed" on the balance card
// while its History row still said "Confirming" (for its whole first hour).
const fmt = {
  confBadge: () => "sending…",
  fmtClock: () => "12:00",
  localTxToRow: () => ({}) as never,
} as never;
const lookups = { label: () => "", contactName: () => "", name: () => "" } as never;

function row(confs?: number) {
  const tx = { txid: "a".repeat(64), to: "zkas:pq", amountFc: 1, feeFc: 0.01, spentFc: 1.01, preFc: 5, ts: Date.now(), pending: true, confs };
  return render(<HistoryRow item={{ t: "device", tx } as never} price={null} fresh={false} lookups={lookups} fmt={fmt} t={i18n.t.bind(i18n)} voteAddress={undefined} onOpen={() => undefined} />);
}

describe("a sent payment's History row", () => {
  it("says confirmed as soon as the chain has it", () => {
    row(1);
    expect(screen.getByText(/confirmed/)).toBeInTheDocument();
    expect(screen.queryByText(/Confirming/)).toBeNull();
  });

  it("before that, it says it is on its way", () => {
    row(undefined);
    expect(screen.getByText(/sending…/)).toBeInTheDocument();
  });
});
