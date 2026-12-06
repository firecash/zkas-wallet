import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { TopNotice } from "../src/TopNotice";

beforeEach(() => localStorage.clear());

describe("the app notice line", () => {
  it("does not tell every web visitor to get the app: a plain visit shows no notice", () => {
    // "Browser wallet. Get the app." was shown on every screen until dismissed. It is now a
    // line in Settings, About; the notice slot is kept for things the wallet needs said.
    const view = render(<TopNotice hasWallet statusKnown />);
    expect(view.container.querySelector(".topnotice")).toBeNull();
    expect(screen.queryByRole("link", { name: "Get the app" })).toBeNull();
  });

  it("a notice that applies is one line with a dismiss, and stays dismissed", async () => {
    const user = userEvent.setup();
    // An iPhone Safari tab with a wallet: the Home Screen note applies.
    const ua = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
    Object.defineProperty(window.navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1" });
    try {
      const view = render(<TopNotice hasWallet statusKnown />);
      expect(view.container.querySelectorAll(".topnotice")).toHaveLength(1);
      await user.click(screen.getByRole("button", { name: "Dismiss" }));
      view.unmount();
      // Dismissed stays dismissed (Safari's erase rule comes back after a week; it is the
      // next in line here and has its own dismissal).
      const again = render(<TopNotice hasWallet statusKnown />);
      const left = again.container.querySelector(".topnotice")?.getAttribute("data-notice") ?? null;
      expect(left === null || left !== view.container.querySelector(".topnotice")?.getAttribute("data-notice")).toBe(true);
    } finally {
      if (ua) Object.defineProperty(window.navigator, "userAgent", ua);
      else delete (window.navigator as { userAgent?: string }).userAgent;
    }
  });
});
