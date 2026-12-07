// P1-5 (rc34 audit): backing out of the Android share sheet was reported as "Backup written".
// The form now stays open and says nothing was saved.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../src/exportfile", async (orig) => ({
  ...(await orig<typeof import("../src/exportfile")>()),
  exportFile: vi.fn(async () => "cancelled"),
}));
vi.mock("../src/backup", async (orig) => ({ ...(await orig<typeof import("../src/backup")>()), makeBackup: async () => "{}" }));

afterEach(cleanup);

describe("backup export and a closed share sheet", () => {
  it("keeps the form open and does not say the backup was written", async () => {
    localStorage.clear();
    localStorage.setItem("wallet_token", "tok");
    localStorage.setItem("device_seed_tok", "22".repeat(32));
    const { DeviceSeedBackup } = await import("../src/App");
    render(<DeviceSeedBackup />);
    await screen.findByText("Backup passphrase", undefined, { timeout: 10_000 });
    const [pass, confirm] = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]'));
    fireEvent.change(pass, { target: { value: "correct horse" } });
    fireEvent.change(confirm, { target: { value: "correct horse" } });
    fireEvent.click(screen.getByRole("button", { name: /Create backup file|Copy encrypted backup/ }));
    await screen.findByText(/Nothing was saved/);
    expect(screen.queryByText(/written|copied/i)).toBeNull();
    expect(screen.getByText("Backup passphrase")).toBeTruthy();
  });
});
