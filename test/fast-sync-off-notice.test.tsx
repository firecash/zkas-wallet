// Owner ledger (restore audit): the wallet never said when fast sync was off, so a slow restore
// looked random. While it catches up, the home notice now says so.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const ADDRESS = "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll";
const st = vi.hoisted(() => ({ cf: null as unknown }));
vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      status: vi.fn(async () => ({
        has_wallet: true, address: ADDRESS, network: "mainnet", node_connected: true, daa_score: 100000, synced: false, warming: false,
        scanned_blocks: 2000, chain_len: 100000, balance_sompi: "0", balance_fc: "0", spendable_fc: "0", maturing_fc: "0", note_count: 0,
        updated_unix: Math.floor(Date.now() / 1000), error: null, ...(st.cf ? { chain_files: st.cf } : {}),
      })),
      history: vi.fn(async () => ({ recoverableHistory: true, total: 0, rows: [], pendingOutgoing: [] })),
      balance: vi.fn(async () => ({})),
      watch: vi.fn(async () => ({ address: ADDRESS })),
    },
    chainTx: vi.fn(async () => null),
  };
});
vi.mock("../src/signer", async (orig) => ({ ...(await orig<typeof import("../src/signer")>()), fvkHex: async () => "00".repeat(96), ensureSigner: async () => {} }));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("wallet_token", "testtoken");
  localStorage.setItem("device_seed_testtoken", "ab".repeat(32));
});
afterEach(cleanup);

async function mount() {
  const { default: App } = await import("../src/App");
  const { ToastHost } = await import("../src/toast");
  render(<ToastHost><App /></ToastHost>);
}

describe("fast sync off while catching up", () => {
  it("says so when the chain files failed a check", async () => {
    st.cf = { source: "https://files", disabled: true, pages_served: 0, segments_loaded: 0, downloaded_mb: 0, refetched_segments: 0 };
    await mount();
    await screen.findByText(/Fast sync is off for now/, {}, { timeout: 10_000 });
  });

  it("says nothing while the files are in use", async () => {
    st.cf = { source: "https://files", disabled: false, pages_served: 10, segments_loaded: 2, downloaded_mb: 5, refetched_segments: 0 };
    await mount();
    await screen.findAllByText(/catching up|Opening|Catching/i, {}, { timeout: 10_000 });
    await new Promise((r) => setTimeout(r, 1500));
    expect(screen.queryByText(/Fast sync is off/)).toBeNull();
  });
});
