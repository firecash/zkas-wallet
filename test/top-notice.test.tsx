import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { TopNotice } from "../src/TopNotice";

beforeEach(() => localStorage.clear());

describe("the notice line above the balance", () => {
  it("is one calm line with a dismiss, pointing at the wallet page", async () => {
    const user = userEvent.setup();
    const view = render(<TopNotice hasWallet statusKnown />);
    expect(view.container.querySelectorAll(".topnotice")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Get the app" })).toHaveAttribute("href", "https://zkas.info/wallet");
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(view.container.querySelector(".topnotice")).toBeNull();
    view.unmount();
    // Dismissed stays dismissed.
    const again = render(<TopNotice hasWallet statusKnown />);
    expect(again.container.querySelector(".topnotice")).toBeNull();
  });
});
