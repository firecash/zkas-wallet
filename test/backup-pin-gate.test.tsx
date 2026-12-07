// P1-2 (rc34 audit): "Back up your recovery phrase" (home notice, Receive, Settings) showed the
// 12 words without the typed PIN when an app lock is on and "Require PIN for payments and
// keys" is off, so anyone holding the fingerprint-opened phone could read them. The owner's
// rule: fingerprint opens, PIN pays; secrets are always behind the PIN.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ADDRESS = "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll";
const SEED = "22".repeat(32);
const PIN = "135790";

vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  const st = {
    has_wallet: true, address: ADDRESS, network: "mainnet", node_connected: true, daa_score: 1000, synced: true, warming: false,
    scanned_blocks: 1000, chain_len: 1000, balance_sompi: "0", balance_fc: "0", spendable_fc: "0", maturing_fc: "0", note_count: 0,
    updated_unix: Math.floor(Date.now() / 1000), error: null,
  };
  return {
    ...actual,
    api: {
      status: vi.fn(async () => st),
      history: vi.fn(async () => ({ recoverableHistory: true, total: 0, rows: [], pendingOutgoing: [] })),
      balance: vi.fn(async () => ({})),
      watch: vi.fn(async () => ({ address: ADDRESS })),
    },
    chainTx: vi.fn(async () => null),
  };
});
vi.mock("../src/signer", () => ({
  fvkHex: async () => "00".repeat(96),
  addressFromSeed: async () => ADDRESS,
  ensureSigner: async () => {},
}));
vi.mock("../src/lib/deviceseed", async (orig) => ({
  ...(await orig<typeof import("../src/lib/deviceseed")>()),
  resolveDeviceSeed: async () => SEED,
}));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("wallet_token", "tok");
  localStorage.setItem("device_seed_tok", SEED);
});
afterEach(cleanup);

const SLOW = { timeout: 15_000 };

describe("backup reminder behind the typed PIN", () => {
  it("with an app lock on, asks for the typed PIN before the words", async () => {
    const lock = await import("../src/applock");
    await lock.enableLock(PIN, "pin");
    const { markBackupPending } = await import("../src/lib/deviceseed");
    markBackupPending("tok", ADDRESS);
    const { default: App } = await import("../src/App");
    const { ToastHost } = await import("../src/toast");
    render(<ToastHost><App /></ToastHost>);
    await screen.findAllByText(/Private balance|Back up/i, undefined, SLOW);
    act(() => void window.dispatchEvent(new Event("zkas:backup-now")));
    await new Promise((r) => setTimeout(r, 300));
    // The secret is nowhere on screen until the PIN is typed.
    expect(document.body.textContent).not.toContain(SEED);
    await screen.findByText("Your app lock PIN", undefined, SLOW);
    const field = document.querySelector<HTMLInputElement>('.backup-sheet input[type="password"]')!;
    fireEvent.change(field, { target: { value: PIN } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.queryByText("Your app lock PIN")).toBeNull(), SLOW);
    await waitFor(() => expect(document.body.textContent).toContain(SEED), SLOW);
  });
});
