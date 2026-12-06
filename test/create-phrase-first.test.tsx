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

/** Read the words, pass the two-word check, and press Done. */
async function passQuiz(revealFirst = true) {
  if (revealFirst) await userEvent.click(screen.getByRole("button", { name: /Tap to reveal/i }));
  await userEvent.click(screen.getByRole("button", { name: /I wrote them down/i }));
  await screen.findByText(/Check two words/i);
  const labels = Array.from(document.querySelectorAll("label")).filter((l) => /^Word #\d+/.test(l.textContent ?? ""));
  expect(labels).toHaveLength(2);
  for (const l of labels) {
    const n = Number((l.textContent ?? "").match(/\d+/)![0]);
    const choices = l.nextElementSibling!;
    const btn = Array.from(choices.querySelectorAll("button")).find((b) => b.textContent === WORDS[n - 1])!;
    fireEvent.click(btn);
  }
  await userEvent.click(screen.getByRole("button", { name: /^Done$/i }));
}

/** A Safari tab on an iPhone (storage may be erased after 7 days unused). */
function asSafariTab(on: boolean) {
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    get: () => (on ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1" : "Mozilla/5.0 (X11; Linux x86_64) jsdom"),
  });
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

// B3 (A2 3.3, owner decision): one tap creates and opens the wallet; the backup is a notice that
// cannot be dismissed and is REQUIRED before Receive first shows the address. A Safari tab on an
// iPhone keeps the phrase screen first (7-day erase risk).
describe("create: one tap, the backup owed before the first Receive", () => {
  it("opens the wallet once the registration lands, with no phrase screen; the backup is pending", async () => {
    asSafariTab(false);
    await mountApp();
    const create = await screen.findByRole("button", { name: /Create a wallet/i }, { timeout: 8000 });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    expect(watch).toHaveBeenCalledTimes(1);
    // Born at the tip a poll read moments ago; the key is on the device before the registration.
    expect(watch.mock.calls[0][1]).toBe(TIP);
    expect(Object.keys(localStorage).some((k) => k.startsWith("device_seed_"))).toBe(true);
    // No phrase screen.
    expect(screen.queryByRole("button", { name: /Tap to reveal/i })).toBeNull();
    // Pending from before the registration answers (a page closed meanwhile still owes it).
    expect(Object.keys(localStorage).filter((k) => k.startsWith("backup_pending"))).toHaveLength(1);
    resolveWatch!({ address: ADDRESS });
    // The wallet: a notice that cannot be dismissed.
    const notice = await screen.findByText("Back up your recovery phrase", undefined, { timeout: 8000 });
    const box = notice.closest(".home-notice")!;
    expect(box.querySelector(".topnotice-x")).toBeNull();
  });

  it("Receive asks for the backup instead of showing the address until it is done", async () => {
    asSafariTab(false);
    await mountApp();
    const create = await screen.findByRole("button", { name: /Create a wallet/i }, { timeout: 8000 });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    resolveWatch!({ address: ADDRESS });
    await userEvent.click(await screen.findByRole("button", { name: "Receive ZKAS" }, { timeout: 8000 }));
    expect(await screen.findByText("Back up your recovery phrase first")).toBeInTheDocument();
    expect(document.querySelector(".receive .addr-groups")).toBeNull();
    // Back up from there: the words at once (opened on purpose), two to check.
    await userEvent.click(screen.getByRole("button", { name: /^Back up$/ }));
    await screen.findByText(/I wrote them down/i, undefined, { timeout: 8000 });
    await passQuiz(false);
    await waitFor(() => expect(Object.keys(localStorage).filter((k) => k.startsWith("backup_pending"))).toEqual([]));
    await waitFor(() => expect(document.querySelector(".receive .addr-groups")?.textContent).toBe(ADDRESS), { timeout: 8000 });
  });

  it("a failed registration rolls everything back and says so on the welcome screen", async () => {
    asSafariTab(false);
    await mountApp();
    const create = await screen.findByRole("button", { name: /Create a wallet/i }, { timeout: 8000 });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    rejectWatch!(new Error("service refused"));
    expect(await screen.findByText(/service refused/i, undefined, { timeout: 8000 })).toBeInTheDocument();
    expect(Object.keys(localStorage).filter((k) => k.startsWith("device_seed_"))).toEqual([]);
    expect(localStorage.getItem("device_mnemonic")).toBeNull();
    expect(Object.keys(localStorage).filter((k) => k.startsWith("backup_pending"))).toEqual([]);
    expect(screen.getByRole("button", { name: /Create a wallet/i })).toBeInTheDocument();
  });
});

describe("create in a Safari tab on an iPhone: the phrase first, the registration behind it", () => {
  it("shows the phrase while the registration is still in flight, and opens once it lands", async () => {
    asSafariTab(true);
    await mountApp();
    const create = await screen.findByRole("button", { name: /Create a wallet/i }, { timeout: 8000 });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    expect(await screen.findByRole("button", { name: /Tap to reveal/i })).toBeInTheDocument();
    expect(watch).toHaveBeenCalledTimes(1);
    await passQuiz();
    expect(await screen.findByRole("button", { name: /Finishing setting up your wallet/i })).toBeDisabled();
    resolveWatch!({ address: ADDRESS });
    await waitFor(() => expect(screen.queryByText(/Check two words/i)).not.toBeInTheDocument(), { timeout: 8000 });
    expect(await screen.findByText(/Ready to receive/i, undefined, { timeout: 8000 })).toBeInTheDocument();
    asSafariTab(false);
  });

  it("a failed registration rolls everything back; Start again returns to the welcome screen", async () => {
    asSafariTab(true);
    await mountApp();
    const create = await screen.findByRole("button", { name: /Create a wallet/i }, { timeout: 8000 });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    await screen.findByRole("button", { name: /Tap to reveal/i });
    rejectWatch!(new Error("service refused"));
    expect(await screen.findByText(/Your wallet could not be set up/i)).toBeInTheDocument();
    expect(Object.keys(localStorage).filter((k) => k.startsWith("device_seed_"))).toEqual([]);
    expect(Object.keys(localStorage).filter((k) => k.startsWith("backup_pending"))).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: /Start again/i }));
    expect(await screen.findByRole("button", { name: /Create a wallet/i }, { timeout: 8000 })).toBeInTheDocument();
    asSafariTab(false);
  });
});
