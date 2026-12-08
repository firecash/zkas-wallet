import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, cleanup, act } from "@testing-library/react";
import { applyLanguage } from "../src/i18n";
import { recordSentDm } from "../src/lib/dmlog";
import { englishOnScreen, keptWords } from "./helpers/english-on-screen";

// Chat, rendered in Russian and Arabic against a stand-in relay and read back off the DOM for
// English (see helpers/english-on-screen.ts): the room with messages from others and its ages,
// the rooms sheet, the private messages list and a conversation with a message the relay
// refused. Messages are user content, written here in Greek.

const PEER = "b3".repeat(32);

vi.mock("../src/chat-engine/index.js", () => ({
  chatIdentity: async () => ({ privkey_hex: "11".repeat(32), pubkey_hex: "aa".repeat(32) }),
  wrapDm: async (_k: string, _peer: string, body: string) =>
    JSON.stringify({ id: `wrap-${body}`, pubkey: "cc".repeat(32), created_at: 1, kind: 1059, tags: [], content: "x", sig: "s" }),
  unwrapDm: async () => {
    throw new Error("not ours");
  },
  signEvent: async (_k: string, kind: number, tags: string, content: string) =>
    JSON.stringify({ id: `ev-${content}`, pubkey: "aa".repeat(32), created_at: Math.floor(Date.now() / 1000), kind, tags: JSON.parse(tags), content, sig: "s" }),
}));
vi.mock("../src/lib/deviceseed", async (orig) => ({ ...(await orig<object>()), getDeviceSeed: () => "seed words" }));

class FakeSocket {
  static all: FakeSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  readyState = 0;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
    }, 0);
  }
  send(s: string) {
    this.sent.push(JSON.parse(s));
  }
  close() {
    this.readyState = 3;
  }
  frame(f: unknown) {
    this.onmessage?.({ data: JSON.stringify(f) });
  }
}

const wait = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

beforeEach(() => {
  FakeSocket.all = [];
  localStorage.clear();
  localStorage.setItem("zkas_chat_nickname_v1", "Νίκος");
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await applyLanguage("en");
});

describe.each(["ru", "ar"])("chat says nothing in English (%s)", (lang) => {
  it("the room, the rooms sheet, the private messages and a refused message", async () => {
    await applyLanguage(lang);
    recordSentDm("", { id: "sent-1", peer: PEER, content: "παλιό", created_at: Math.floor(Date.now() / 1000) - 3 * 86_400 });
    const { ChatScreen } = await import("../src/Chat");
    render(<ChatScreen onClose={() => {}} />);
    await wait();
    const kept = keptWords(lang);
    const found: string[] = [];
    const scan = (where: string) => {
      for (const f of englishOnScreen(document.body, kept)) found.push(`${where}: ${f}`);
    };
    const sock = FakeSocket.all.at(-1)!;
    const t = Math.floor(Date.now() / 1000);
    await act(async () => {
      sock.frame(["EVENT", "room", { id: "n1", pubkey: PEER, created_at: t - 30, kind: 1, tags: [["t", "zkas-global"]], content: "καλημέρα", sig: "s" }]);
      sock.frame(["EVENT", "room", { id: "n2", pubkey: "d4".repeat(32), created_at: t - 5 * 3600, kind: 1, tags: [["t", "zkas-global"]], content: "γεια", sig: "s" }]);
      sock.frame(["EOSE", "room"]);
      await new Promise((r) => setTimeout(r, 50));
    });
    scan("room");

    fireEvent.click(document.querySelector(".chat-title") as HTMLElement);
    await wait(650);
    scan("rooms sheet");

    // The private messages row is the sheet's row with the DM class, else the one whose text is
    // the catalogue's "Direct messages" in this language.
    const { default: i18n } = await import("../src/i18n");
    const dmLabel = i18n.t("chat.dm.open", { defaultValue: "" });
    const rows = Array.from(document.querySelectorAll("button, [role=button], li")) as HTMLElement[];
    const dmRow = rows.find((r) => dmLabel && r.textContent?.includes(dmLabel));
    expect(dmRow, "the rooms sheet has the private messages row").toBeTruthy();
    if (dmRow) {
      fireEvent.click(dmRow);
      await wait();
      scan("private messages");
      const conv = document.querySelector(".chat-dm-row") as HTMLElement | null;
      expect(conv, "the earlier conversation is listed").toBeTruthy();
      if (conv) {
        fireEvent.click(conv);
        await wait();
        const box = document.querySelector("textarea") as HTMLTextAreaElement | null;
        if (box) {
          fireEvent.change(box, { target: { value: "δοκιμή" } });
          await act(async () => {
            fireEvent.keyDown(box, { key: "Enter" });
            await new Promise((r) => setTimeout(r, 20));
          });
          await act(async () => {
            sock.frame(["OK", "wrap-δοκιμή", false, "rate-limited: slow down, you are posting too fast"]);
            await new Promise((r) => setTimeout(r, 10));
          });
        }
        scan("conversation");
      }
    }
    expect(found).toEqual([]);
    // It drew in the language under test.
    expect((document.body.textContent ?? "").match(/[Ѐ-ӿ؀-ۿ]/g)?.length ?? 0).toBeGreaterThan(10);
  });
});
