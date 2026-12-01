import { describe, expect, it } from "vitest";

// A transaction that posted to the ballot box carries the box's binary chunks as memos. History
// showed them as text ("ZKP1?� � A& …"); it now names the vote action instead.

import { voteActionOf } from "../src/history";

/// A chunk as the app receives it: the 4-byte kind, the 8-byte poll prefix, chunk index and
/// count, the payload length, decoded the way the daemon decodes memos (lossy UTF-8).
function chunkMemo(magic: string): string {
  const bytes = new Uint8Array(40);
  bytes.set(new TextEncoder().encode(magic), 0);
  bytes.set([0x3f, 0xe0, 0x0f, 0xe6, 0x10, 0x0b, 0x41, 0x26], 4);
  bytes.set([0, 1, 0x30, 0], 12);
  bytes.set(new TextEncoder().encode("is ZKas cool?"), 16);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

describe("vote rows in History", () => {
  it("recognise every kind of ballot-box message", () => {
    const kinds: [string, string][] = [
      ["ZKV1", "ballot"], ["ZKP1", "poll"], ["ZKI1", "intent"], ["ZKS1", "reveal"],
      ["ZKR0", "roll"], ["ZKR1", "registration"], ["ZKT1", "transfer"], ["ZKX1", "text"],
    ];
    for (const [magic, kind] of kinds) expect(voteActionOf(chunkMemo(magic))).toBe(kind);
  });

  it("leave ordinary memos alone, even ones that start like a kind", () => {
    for (const m of ["ZKP1 hello", "ZKV1: rent", "invoice 42", "", null, undefined, "ZKP1"]) {
      expect(voteActionOf(m)).toBeNull();
    }
  });
});

import { pollIdFrom, pollLink } from "../src/vote";

describe("poll links", () => {
  const id = "3fe00fe6100b4126841a97f3998dc5b96e01848f8d65305468d230ebf4012d73";
  it("open the poll they were made for", () => {
    expect(pollLink(id)).toBe(`https://wallet.zkas.info/#/vote?poll=${id}`);
    expect(pollIdFrom(pollLink(id))).toBe(id);
  });
  it("take a bare id, a link, or text around them; refuse anything else", () => {
    expect(pollIdFrom(`  ${id.toUpperCase()} `)).toBe(id);
    expect(pollIdFrom(`see https://wallet.zkas.info/#/vote?poll=${id} thanks`)).toBe(id);
    expect(pollIdFrom("3fe00fe6")).toBeNull();
    expect(pollIdFrom("")).toBeNull();
  });
});
