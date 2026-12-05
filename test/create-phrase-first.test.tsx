// Creating a wallet shows the recovery phrase at once; the registration runs behind it.
//
// Measured 5 Dec: the phrase appeared only after /watch returned (0.8-3.1 s) and after a fresh
// /status for the birthday. Now the phrase is on screen as soon as it exists; "Confirm & open
// wallet" waits for the registration, and a failed registration rolls the creation back exactly
// as before and says so instead of opening a wallet that does not exist.

import { describe, expect, it, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Status } from "../src/api";

const ADDRESS = "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll";
const WORDS = "abandon ability able about above absent absorb abstract absurd abuse access accident".split(" ");
const PHRASE = WORDS.join(" ");
const TIP = 4_321_000;

let hasWallet = false;
function status(): Status {
  return {
    has_wallet: hasWallet,
    address: hasWallet ? ADDRESS : null,
    network: "mainnet",
    node_connected: true,
    daa_score: TIP,
    synced: hasWallet,
    spend_ready: false,
    warming: false,
    scanned_blocks: hasWallet ? TIP : 0,
    chain_len: TIP,
    birthday: hasWallet ? TIP : undefined,
    balance_sompi: "0",
    balance_fc: "0.00000000",
    spendable_fc: "0",
    maturing_fc: "0",
    note_count: 0,
    updated_unix: Math.floor(Date.now() / 1000),
    error: null,
  } as Status;
}

let resolveWatch: ((v: { address: string }) => void) | null = null;
let rejectWatch: ((e: Error) => void) | null = null;
const watch = vi.fn(
  (_fvk: string, _birthday?: number) =>
    new Promise<{ address: string }>((res, rej) => {
      resolveWatch = (v) => {
        hasWallet = true;
        res(v);
      };
      rejectWatch = rej;
    }),
);
const statusCalls = vi.fn();

vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      status: vi.fn(async () => {
        statusCalls();
        return status();
      }),
      history: vi.fn(async () => ({ recoverableHistory: true, total: 0, rows: [], pendingOutgoing: [] })),
      balance: vi.fn(async () => ({})),
      rescan: vi.fn(async () => ({ rescanning: true })),
      watch: (fvk: string, b?: number) => watch(fvk, b),
      prepare: vi.fn(),
      submit: vi.fn(),
    },
    chainTx: vi.fn(async () => null),
  };
});

vi.mock("../src/signer", () => ({
  ensureSigner: async () => {},
  fvkHex: async () => "00".repeat(96),
  knownAddressOfFvk: () => null,
  generateMnemonicWallet: async () => ({ mnemonic: PHRASE, address: ADDRESS }),
  generateWallet: async () => ({ seedHex: "ab".repeat(32), address: ADDRESS }),
  accountSeedHex: async () => "ab".repeat(32),
  accountAddress: async () => ADDRESS,
  addressFromSeed: async () => ADDRESS,
  isValidMnemonic: async () => true,
  looksLikeHexSeed: (s: string) => /^[0-9a-fA-F]{64}$/.test(s.trim()),
  signLocal: async () => ({ address: ADDRESS, signatureHex: "00" }),
  verifyLocal: async () => true,
}));

async function mountApp() {
  const { default: App } = await import("../src/App");
  const { ToastHost } = await import("../src/toast");
  return render(<ToastHost><App /></ToastHost>);
}

/** Read the words, pass the quiz, and press "Confirm & open wallet". */
async function passQuiz() {
  await userEvent.click(screen.getByRole("button", { name: /Tap to reveal/i }));
  await userEvent.click(screen.getByRole("button", { name: /I've written it down/i }));
  await screen.findByText(/Check your backup/i);
  const labels = Array.from(document.querySelectorAll("label")).filter((l) => /^Word #\d+/.test(l.textContent ?? ""));
  for (const l of labels) {
    const n = Number((l.textContent ?? "").match(/\d+/)![0]);
    const choices = l.nextElementSibling!;
    const btn = Array.from(choices.querySelectorAll("button")).find((b) => b.textContent === WORDS[n - 1])!;
    fireEvent.click(btn);
  }
  await userEvent.click(screen.getByRole("button", { name: /Confirm & open wallet/i }));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  hasWallet = false;
  watch.mockClear();
  statusCalls.mockClear();
  resolveWatch = null;
  rejectWatch = null;
  vi.useRealTimers();
});

describe("create: the phrase first, the registration behind it", () => {
  it("shows the phrase while the registration is still in flight, and opens once it lands", async () => {
    await mountApp();
    const create = await screen.findByRole("button", { name: /Create new wallet/i }, { timeout: 8000 });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    // The phrase is up although /watch has not answered.
    expect(await screen.findByRole("button", { name: /Tap to reveal/i })).toBeInTheDocument();
    expect(watch).toHaveBeenCalledTimes(1);
    expect(resolveWatch).not.toBeNull();
    // Born at the tip a poll read moments ago.
    expect(watch.mock.calls[0][1]).toBe(TIP);
    // The seed is on the device before the registration (the order that keeps a registered
    // wallet from ever lacking its key).
    expect(Object.keys(localStorage).some((k) => k.startsWith("device_seed_"))).toBe(true);

    await passQuiz();
    // Still registering: the button says so and the backup screen stays.
    expect(await screen.findByRole("button", { name: /Finishing setting up your wallet/i })).toBeDisabled();
    expect(screen.getByText(/Check your backup/i)).toBeInTheDocument();

    resolveWatch!({ address: ADDRESS });
    await waitFor(() => expect(screen.queryByText(/Check your backup/i)).not.toBeInTheDocument(), { timeout: 8000 });
    // A new wallet with nothing in it: ready to receive, not "Finishing up".
    expect(await screen.findByText(/Ready to receive/i, undefined, { timeout: 8000 })).toBeInTheDocument();
  });

  it("opens at once when the registration finished while the phrase was being written down", async () => {
    await mountApp();
    const create = await screen.findByRole("button", { name: /Create new wallet/i }, { timeout: 8000 });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    await screen.findByRole("button", { name: /Tap to reveal/i });
    resolveWatch!({ address: ADDRESS });
    await passQuiz();
    await waitFor(() => expect(screen.queryByText(/Check your backup/i)).not.toBeInTheDocument(), { timeout: 8000 });
  });

  it("a failed registration rolls everything back and says so; Start again returns to the welcome screen", async () => {
    await mountApp();
    const create = await screen.findByRole("button", { name: /Create new wallet/i }, { timeout: 8000 });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    await screen.findByRole("button", { name: /Tap to reveal/i });
    rejectWatch!(new Error("service refused"));
    expect(await screen.findByText(/Your wallet could not be set up/i)).toBeInTheDocument();
    // Rolled back: no key, no phrase, no backup reminder left on the device.
    expect(Object.keys(localStorage).filter((k) => k.startsWith("device_seed_"))).toEqual([]);
    expect(localStorage.getItem("device_mnemonic")).toBeNull();
    expect(Object.keys(localStorage).filter((k) => k.startsWith("backup_pending"))).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: /Start again/i }));
    expect(await screen.findByRole("button", { name: /Create new wallet/i }, { timeout: 8000 })).toBeInTheDocument();
  });
});
