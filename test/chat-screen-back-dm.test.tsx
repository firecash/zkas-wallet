import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, cleanup, act, screen } from "@testing-library/react";
import { recordSentDm } from "../src/lib/dmlog";

const PEER = "bb".repeat(32);
const PROFILE = "Your profile";

// The chat screen against a stand-in relay socket and a stand-in chat engine: no network.
//  · Android Back (and Escape) steps back INSIDE chat: reply → conversation → list → room → out.
//  · A private message the relay refuses is shown as not sent, with a retry, instead of as sent.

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
const tapFeedback = vi.fn();
vi.mock("../src/haptics", async (orig) => ({ ...(await orig<object>()), tapFeedback: () => tapFeedback() }));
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

beforeEach(() => {
  FakeSocket.all = [];
  localStorage.clear();
  localStorage.setItem("zkas_chat_nickname_v1", "me");
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Open the rooms sheet and press one of its rows once the sheet is armed (it ignores the click
 *  of the press that opened it). */
async function sheetRow(text: string) {
  fireEvent.click(document.querySelector(".chat-title") as HTMLElement);
  const row = await screen.findByText(text);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 600));
  });
  fireEvent.click(row);
}

const back = () => {
  const ev = new CustomEvent("zkas:back", { cancelable: true });
  act(() => {
    window.dispatchEvent(ev);
  });
  return ev.defaultPrevented;
};

async function mount() {
  await import("../src/i18n");
  const { ChatScreen } = await import("../src/Chat");
  const onClose = vi.fn();
  render(<ChatScreen onClose={onClose} />);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  return { onClose };
}

describe("chat: Back steps back inside chat", () => {
  it("a conversation goes back to the list, the list to the room, and only the room leaves chat", async () => {
    recordSentDm("", { id: "sent-1", peer: PEER, content: "earlier", created_at: 1 });
    const { onClose } = await mount();
    await sheetRow("Direct messages");
    expect(document.querySelector(".chat-room")?.textContent).toBe("Messages");
    fireEvent.click(document.querySelector(".chat-dm-row") as HTMLElement);
    expect(screen.getByText("earlier")).toBeTruthy();
    // A reply would come first in a room; here the conversation goes back to the list.
    expect(back()).toBe(true);
    expect(document.querySelector(".chat-room")?.textContent).toBe("Messages");
    expect(back()).toBe(true);
    expect(document.querySelector(".chat-room")?.textContent).not.toBe("Messages");
    expect(onClose).not.toHaveBeenCalled();
    expect(back()).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Escape does the same on a desktop", async () => {
    const { onClose } = await mount();
    await sheetRow("Direct messages");
    // The rooms sheet closed when the list opened; Escape now steps from the list to the room.
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(document.querySelector(".chat-room")?.textContent).not.toBe("Messages");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("the name dialog closes on Back without leaving chat", async () => {
    const { onClose } = await mount();
    await sheetRow(PROFILE);
    expect(document.querySelector(".chat-name-card")).not.toBeNull();
    expect(back()).toBe(true);
    expect(document.querySelector(".chat-name-card")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("chat: a private message the relay refuses", () => {
  it("is shown as not sent with a retry, and the retry replaces it", async () => {
    recordSentDm("", { id: "sent-1", peer: PEER, content: "earlier", created_at: 1 });
    await mount();
    await sheetRow("Direct messages");
    fireEvent.click(document.querySelector(".chat-dm-row") as HTMLElement);
    const box = screen.getByLabelText("Private message") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "hello" } });
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
      await new Promise((r) => setTimeout(r, 20));
    });
    const sock = FakeSocket.all.at(-1)!;
    const published = sock.sent.find((f) => Array.isArray(f) && f[0] === "EVENT") as unknown[];
    expect((published[1] as { id: string }).id).toBe("wrap-hello");
    expect(screen.queryByText("Try sending again")).toBeNull();
    await act(async () => {
      sock.frame(["OK", "wrap-hello", false, "rate-limited"]);
      await new Promise((r) => setTimeout(r, 10));
    });
    const retry = screen.getByText("Try sending again");
    await act(async () => {
      fireEvent.click(retry);
      await new Promise((r) => setTimeout(r, 20));
    });
    // Sent again in its place: one copy of the text, no failure mark until the relay answers.
    expect(screen.getAllByText("hello")).toHaveLength(1);
    expect(screen.queryByText("Try sending again")).toBeNull();
    await act(async () => {
      sock.frame(["OK", "wrap-hello", true, ""]);
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(screen.queryByText("Try sending again")).toBeNull();
  });
});

describe("chat: double tap to like", () => {
  it("gives the light haptic tick as it likes", async () => {
    tapFeedback.mockClear();
    await mount();
    const sock = FakeSocket.all.at(-1)!;
    const ev = { id: "n1", pubkey: PEER, created_at: Math.floor(Date.now() / 1000), kind: 1, tags: [["t", "zkas-global"]], content: "gm", sig: "s" };
    await act(async () => {
      sock.frame(["EVENT", "room", ev]);
      await new Promise((r) => setTimeout(r, 50));
    });
    const bubble = screen.getByText("gm").closest(".chat-bubble") as HTMLElement;
    const tap = () => {
      fireEvent.pointerDown(bubble, { pointerType: "touch", clientX: 50, clientY: 50, button: 0 });
      fireEvent.pointerUp(bubble, { pointerType: "touch", clientX: 50, clientY: 50 });
      fireEvent.click(bubble, { clientX: 50, clientY: 50 });
    };
    await act(async () => {
      tap();
      tap();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(tapFeedback).toHaveBeenCalledTimes(1);
    // A like, not the menu.
    expect(document.querySelector(".chat-menu-scrim")).toBeNull();
  });
});
