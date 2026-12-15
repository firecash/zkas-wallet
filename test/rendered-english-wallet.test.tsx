import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Status } from "../src/api";
import { applyLanguage } from "../src/i18n";
import { englishOnScreen, keptWords } from "./helpers/english-on-screen";

// Every wallet screen (Home with its history, Send, Receive, the signature and tools tabs, each
// Settings page), Vote and Chat, rendered in Russian and Arabic and read back off the DOM for
// English: words built in code, units glued to numbers, and the words a server sends (the
// daemon's `error`, a poll's server message) never reach the screen untranslated. User content
// (memos, contact names, poll titles) is written in the test's own language, so anything English
// on screen came from the app.

const ADDRESS = "zkas:p8a4neush78c56rcqraed3esy280ar2xatee3zucz39hyyxgjz80ph6mfj0430v4r3ek6qgj8dkk0ll";
const OTHER = "zkas:pxqyg2wne2q87knpg2z046azzvr6rfrlues72te646kx2ws0vmskk4q8ntweayy6ps6c9vg97fphz7y";

let current: Status;
function base(over: Partial<Status> = {}): Status {
  return {
    has_wallet: true, address: ADDRESS, network: "mainnet", node_connected: true,
    daa_score: 1000, synced: true, warming: false, scanned_blocks: 1000, chain_len: 1000,
    balance_sompi: "500000000", balance_fc: "5.00000000", spendable_fc: "5.00000000",
    maturing_fc: "0", note_count: 1, updated_unix: 1, error: null, ...over,
  };
}

const now = Date.now();
const historyRows = [
  { kind: "received" as const, txid: "a1".repeat(32), daaScore: 900, timestamp: now - 60_000, amountSompi: 200000000, amountZkas: 2, feeSompi: 0, recipient: ADDRESS, memo: "аренда" },
  { kind: "sent" as const, txid: "b2".repeat(32), daaScore: 950, timestamp: now - 3 * 86_400_000, amountSompi: 100000000, amountZkas: 1, feeSompi: 3000000, recipient: OTHER, memo: null },
];

vi.mock("../src/api", async (orig) => {
  const actual = await orig<typeof import("../src/api")>();
  return {
    ...actual,
    api: {
      status: vi.fn(async () => current),
      history: vi.fn(async () => ({ recoverableHistory: true, total: historyRows.length, rows: historyRows, pendingOutgoing: [] })),
      rescan: vi.fn(async () => ({ rescanning: true })),
      watch: vi.fn(async () => ({ address: ADDRESS })),
      create: vi.fn(async () => ({ address: ADDRESS, seed_hex: "ab".repeat(32), network: "mainnet", warning: "" })),
      reveal: vi.fn(async () => ({ address: ADDRESS, seed_hex: "ab".repeat(32), network: "mainnet" })),
      send: vi.fn(), prepare: vi.fn(), submit: vi.fn(), sign: vi.fn(), verify: vi.fn(), balance: vi.fn(),
      voteWeight: vi.fn(async (pollHex: string) => ({ poll_id: pollHex.repeat(32), weight_sompi: "500000000", notes: 2, ballots: 1, groups: [{ positions: [1, 2], weight_sompi: "500000000" }] })),
      voteRollWeight: vi.fn(async () => ({ roll_id: "77".repeat(32), weight_sompi: "500000000", notes: 2, ballots: 1, groups: [{ positions: [1, 2], weight_sompi: "500000000" }] })),
    },
    chainTx: vi.fn(async () => null),
  };
});
// Polls in every state a list shows: open, about to open, closed and counting, final, sealed,
// never closing, with a quorum, from a roll. Their titles and answers are user content (Greek
// here); everything else on the card is the app's.
const POLL_INFO: Record<string, Record<string, unknown>> = {
  "01": { title: "Ψηφοφορία α", choices: ["Ναι", "Όχι"], open_daa: 0, close_daa: 2000, hold: "close", quorum_sompi: "100000000000" },
  "02": { title: "Ψηφοφορία β", choices: ["Ναι", "Όχι", "Ίσως"], open_daa: 1500, close_daa: 3000, sealed: true, reveal_until: 3500 },
  "03": { title: "Ψηφοφορία γ", choices: ["Ναι", "Όχι"], open_daa: 0, close_daa: 900, revote: true, any_anchor: true },
  "04": { title: "Ψηφοφορία δ", choices: ["Ναι", "Όχι"], open_daa: 0, close_daa: 500, hold: 5000 },
  "05": { title: "Ψηφοφορία ε", choices: ["Ναι", "Όχι"], open_daa: 0, close_daa: 0, never_closes: true, hold: "unspent" },
};
const pollId = (k: string) => k.repeat(32);
vi.mock("../src/signer", () => ({
  fvkHex: async () => "00".repeat(96),
  generateWallet: async () => ({ seedHex: "ab".repeat(32), address: ADDRESS }),
  signLocal: async () => ({ address: ADDRESS, signature: "sig" }),
  verifyLocal: async () => ({ valid: true, reason: null }),
  ensureSigner: async () => {},
  pollInfo: async (hex: string) => ({
    id: pollId(hex), text_hash: "00", snapshot_block: "00", snapshot_daa: 10, min_weight_sompi: "0", mainnet: true, ...POLL_INFO[hex],
  }),
  rollInfo: async () => ({ id: "77".repeat(32), title: "Κατάλογος", snapshot_daa: 10, register_open: 0, register_close: 2000, lock_until: 4000, has_lock: true, freeze_daa: 1900, delegation: true, mainnet: true }),
}));

/// What the vote service answers: its list, or its own English error.
let voteAnswer: "list" | "empty" | "down" = "list";
const listed = () => [
  { id: pollId("01"), poll_hex: "01", tip_daa: 1000, ready: true, open: true, closed: false, final: false, totals_sompi: ["750000000000", "250000000000"], ballots_counted: 3, relay: true, current: true, supply_sompi: "10000000000000", has_text: true },
  { id: pollId("02"), poll_hex: "02", tip_daa: 1000, ready: true, open: false, closed: false, final: false, totals_sompi: ["0", "0", "0"], ballots_counted: 0, relay: true, ballots_sealed: 2, sealed_sompi: "300000000" },
  { id: pollId("03"), poll_hex: "03", tip_daa: 1000, ready: true, open: false, closed: true, final: false, totals_sompi: ["100000000", "0"], ballots_counted: 1, relay: false, current: false },
  { id: pollId("04"), poll_hex: "04", tip_daa: 1000, ready: true, open: false, closed: true, final: true, totals_sompi: ["0", "200000000"], ballots_counted: 1, relay: false, supply_sompi: "10000000000000" },
  { id: pollId("05"), poll_hex: "05", tip_daa: 1000, ready: false, open: true, closed: false, final: false, totals_sompi: ["0", "0"], ballots_counted: 0, relay: true },
];
function voteFetch(url: string): Promise<Response> {
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  if (voteAnswer === "down") return json({ error: "service temporarily unavailable: node is syncing", code: "busy" }, 503);
  if (url.endsWith("/polls")) return json(voteAnswer === "empty" ? [] : listed());
  if (url.endsWith("/rolls")) return json(voteAnswer === "empty" ? [] : [{ id: "77".repeat(32), roll_hex: "77", tip_daa: 1000, registered_sompi: "500000000", registrations: 2 }]);
  return json({ error: "not found" }, 404);
}

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
};

async function mountApp(tab: string | null, page?: string) {
  const { default: App } = await import("../src/App");
  const { ToastHost } = await import("../src/toast");
  const view = render(
    <MemoryRouter>
      <ToastHost>
        {page !== undefined ? <App routeTab="settings" routeSticky routePage={page || null} /> : <App routeTab={tab} />}
      </ToastHost>
    </MemoryRouter>,
  );
  await settle();
  // The screen drew in the language under test (a blank or English-only screen proves nothing).
  const native = (document.body.textContent ?? "").match(/[\u0400-\u04ff\u0600-\u06ff]/g)?.length ?? 0;
  expect(native, `${tab ?? page ?? "home"} drew no translated text`).toBeGreaterThan(20);
  return view;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("wallet_token", "t1");
  current = base();
  voteAnswer = "list";
  vi.stubGlobal("fetch", vi.fn((u: string | URL) => (String(u).includes("/vote") ? voteFetch(String(u)) : Promise.reject(new TypeError("Failed to fetch")))));
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await applyLanguage("en");
});

async function mountVote() {
  const { Vote } = await import("../src/pages/Vote");
  const { ToastHost } = await import("../src/toast");
  const view = render(<MemoryRouter><ToastHost><Vote /></ToastHost></MemoryRouter>);
  await settle();
  await settle();
  return view;
}

const TABS = [null, "send", "receive", "signatures", "tools"];
// The list, then every page (the list holds what the Security and Wallets pages did, 15 Dec).
const SETTINGS = ["", "lock", "phrase", "backupfile", "viewkey", "walletlist", "contacts", "move", "advanced", "lockafter", "keephistory",
  "tools", "sign", "combine", "rescan", "runs", "fastsync", "node", "token", "look", "about", "logs"];

describe.each(["ru", "ar"])("the wallet says nothing in English (%s)", (lang) => {
  beforeEach(async () => {
    await applyLanguage(lang);
  });

  it("each tab", async () => {
    const found: string[] = [];
    for (const tab of TABS) {
      const view = await mountApp(tab);
      for (const f of englishOnScreen(document.body, keptWords(lang))) found.push(`${tab ?? "home"}: ${f}`);
      view.unmount();
    }
    expect(found).toEqual([]);
  });

  it("each Settings page", async () => {
    const found: string[] = [];
    for (const page of SETTINGS) {
      const view = await mountApp(null, page);
      for (const f of englishOnScreen(document.body, keptWords(lang))) found.push(`settings/${page}: ${f}`);
      view.unmount();
    }
    expect(found).toEqual([]);
  });

  it("home while syncing, warming up, and with the daemon's own error text", async () => {
    const found: string[] = [];
    const states: Partial<Status>[] = [
      { synced: false, scanned_blocks: 400, chain_len: 1000 },
      { warming: true, synced: false },
      { node_connected: false, error: "node unreachable: connection refused (os error 111)" },
      { error: "wallet scan failed: checkpoint rejected by node" },
      { maturing_fc: "1.50000000", spendable_fc: "3.50000000" },
    ];
    for (const s of states) {
      current = base(s);
      const view = await mountApp(null);
      for (const f of englishOnScreen(document.body, keptWords(lang))) found.push(`${JSON.stringify(s)}: ${f}`);
      view.unmount();
    }
    expect(found).toEqual([]);
  });

  it("Vote: every kind of poll, an empty list, and the service's own error", async () => {
    const found: string[] = [];
    for (const answer of ["list", "empty", "down"] as const) {
      voteAnswer = answer;
      const view = await mountVote();
      if (answer === "list") expect(document.body.textContent).toContain("Ψηφοφορία α");
      for (const f of englishOnScreen(document.body, keptWords(lang))) found.push(`vote/${answer}: ${f}`);
      view.unmount();
    }
    expect(found).toEqual([]);
  });

  it("Settings › logs with every row the status can carry", async () => {
    const found: string[] = [];
    const states: Partial<Status>[] = [
      { warming: true, synced: false, warming_pct: 42.5, warming_eta_secs: 4000, warming_done_leaves: 100, warming_total_leaves: 1000, loading: true, spend_ready: false },
      { missing_history: true, history_from_daa: 500, watch_only: true, network: "testnet" },
      { chain_files: { source: "https://chain.zkas.info", disabled: false, pages_served: 12, segments_loaded: 3, downloaded_mb: 4.5, refetched_segments: 1 }, error: "rpc error: code = Unavailable desc = transport is closing" },
      { chain_files: { source: "https://chain.zkas.info", disabled: true, pages_served: 0, segments_loaded: 0, downloaded_mb: 0, refetched_segments: 0 } },
    ];
    for (const st of states) {
      current = base(st);
      const view = await mountApp(null, "logs");
      for (const f of englishOnScreen(document.body, keptWords(lang))) found.push(`${JSON.stringify(st).slice(0, 60)}: ${f}`);
      view.unmount();
    }
    expect(found).toEqual([]);
  });

  it("a payment's details sheet", async () => {
    const view = await mountApp(null);
    const row = Array.from(document.querySelectorAll("button, [role=button], li")).find((el) => el.textContent?.includes("аренда")) as HTMLElement | undefined;
    expect(row, "the history row with the memo").toBeTruthy();
    await act(async () => { row!.click(); });
    await settle();
    expect(document.querySelector(".action-sheet")).not.toBeNull();
    expect(englishOnScreen(document.body, keptWords(lang))).toEqual([]);
    view.unmount();
  });
});
