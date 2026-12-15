import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { Services } from "../src/pages/Services";

function mount(path = "/services") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/services" element={<Services />} /></Routes>
    </MemoryRouter>,
  );
}

describe("services directory", () => {
  it("opens on Get, like services.zkas.info, with a heading and one line", () => {
    mount();
    expect(screen.getByRole("heading", { level: 1, name: "Services" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Get/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Buy ZKAS, or earn it with a Kaspa miner.")).toBeInTheDocument();
    const cards = screen.getAllByRole("article");
    expect(cards.map((c) => within(c).getByRole("heading").textContent)).toEqual(["Buy ZKAS", "Mine ZKAS with Kaspa"]);
    // The exchanges and the pools are the site's rows, each a link out (XT.com since 15 Dec).
    for (const pool of ["NonKYC", "XT.com", "ZKas Pool", "K1Pool", "KekPool", "ZKAS Stream", "RK-Stratum", "Earnings calculator"]) {
      expect(screen.getByRole("link", { name: new RegExp(pool) })).toHaveAttribute("target", "_blank");
    }
  });

  // Owner, 9 Dec: RK-Stratum above K1Pool. The 15 Dec sync from services.zkas.info (XT.com) put
  // K1Pool back on top because the live list was never changed; both now carry the order.
  it("lists RK-Stratum above K1Pool among the pools", () => {
    mount();
    const mine = screen.getAllByRole("article").find((c) => within(c).getByRole("heading").textContent === "Mine ZKAS with Kaspa")!;
    const names = within(mine).getAllByRole("link").map((a) => a.textContent ?? "");
    const rk = names.findIndex((n) => n.includes("RK-Stratum"));
    const k1 = names.findIndex((n) => n.includes("K1Pool"));
    expect(rk).toBeGreaterThanOrEqual(0);
    expect(k1).toBeGreaterThan(rk);
  });

  it("has the site's five categories and switches in place", async () => {
    const user = userEvent.setup();
    mount();
    expect(screen.getAllByRole("tab").map((t) => t.textContent?.replace(/\d+$/, ""))).toEqual(["Get", "Store", "Use", "Websites", "Build"]);
    await user.click(screen.getByRole("tab", { name: /Websites/ }));
    expect(screen.getAllByRole("article")).toHaveLength(6);
    await user.click(screen.getByRole("tab", { name: /Build/ }));
    expect(screen.getAllByRole("article")).toHaveLength(7);
  });

  it("leaves out the card for the wallet the user is already in", () => {
    mount("/services?filter=store");
    expect(screen.getByRole("tab", { name: /Store/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("heading", { name: "ZKas Wallet" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Paper wallet" })).toBeInTheDocument();
  });

  it("ends with the site's Get listed link", () => {
    mount();
    expect(screen.getByRole("link", { name: /Get listed/ })).toHaveAttribute("href", "https://discord.gg/jysMS4XNFT");
  });

  it("never links to the old download folder", async () => {
    const user = userEvent.setup();
    const view = mount();
    for (const tab of screen.getAllByRole("tab")) {
      await user.click(tab);
      for (const a of view.container.querySelectorAll("a")) expect(a.getAttribute("href")).not.toMatch(/downloads\/wallet/);
    }
  });
});
