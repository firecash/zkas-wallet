import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import i18n from "../src/i18n";
import { Totals } from "../src/pages/Vote";
import type { Poll } from "../src/vote";

// An open public poll listed every answer twice: once in the totals, once as the buttons to vote
// with. With the buttons on the card (`inVote`), the totals leave the answers out and keep what
// is said about the count as a whole.
const poll = {
  id: "p1",
  poll_hex: "00",
  tip_daa: 100,
  ready: true,
  open: true,
  closed: false,
  final: false,
  totals_sompi: ["7500000000000", "2500000000000"],
  ballots_counted: 3,
  relay: true,
  supply_sompi: "100000000000000",
  info: { id: "p1", title: "Keep it?", choices: ["Yes", "No"], close_daa: 1000, open_daa: 0, sealed: false } as unknown as Poll["info"],
} as unknown as Poll;

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

describe("vote totals", () => {
  it("list the answers when there is nothing to vote with on the card", () => {
    const { container } = render(<Totals poll={poll} />);
    expect(container.querySelectorAll(".vote-total")).toHaveLength(2);
    expect(container.textContent).toContain("75,000 ZKAS · 75.0%");
  });
  it("leave them to the answer buttons when those are on the card", () => {
    const { container } = render(<Totals poll={poll} inVote />);
    expect(container.querySelectorAll(".vote-total")).toHaveLength(0);
    expect(container.textContent).toMatch(/3 votes counted/);
    expect(container.textContent).toMatch(/Turnout: 10.00% of all coins/);
  });
  it("write the percentage the way the language does", async () => {
    await i18n.changeLanguage("tr");
    const { container } = render(<Totals poll={poll} />);
    expect(container.textContent).toContain("%75,0");
    cleanup();
    await i18n.changeLanguage("de");
    const de = render(<Totals poll={poll} />);
    expect(de.container.textContent).toMatch(/75,0\s%/);
  });
});
