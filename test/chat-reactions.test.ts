import { describe, it, expect } from "vitest";
import {
  addReaction,
  applyDeletion,
  deletionTags,
  mineOn,
  newReactionStore,
  planReact,
  retract,
  KIND_DELETION,
} from "../src/lib/chatreactions";

// Telegram's reaction rules on top of NIP-25 + NIP-09: one reaction per person, picking another
// replaces it, picking it again (or a second double tap) takes it back.
const ME = "a".repeat(64);
const BOB = "b".repeat(64);
const MSG = "m".repeat(64);
const rx = (id: string, pubkey: string, emoji: string, target = MSG) => ({ id, pubkey, content: emoji, tags: [["e", target], ["p", BOB], ["t", "global"]] });
const del = (id: string, pubkey: string, ids: string[]) => ({ id, pubkey, content: "", tags: deletionTags(ids, "global") });

describe("chat reactions", () => {
  it("a deletion is kind 5 and stays in the room", () => {
    expect(KIND_DELETION).toBe(5);
    expect(deletionTags(["r1", "r2"], "global")).toEqual([["e", "r1"], ["e", "r2"], ["k", "7"], ["t", "global"]]);
  });

  it("double tap toggles: the first adds, the second takes it back", () => {
    expect(planReact([], "+")).toEqual({ remove: [], add: "+" });
    expect(planReact(["+"], "+")).toEqual({ remove: ["+"], add: null });
  });

  it("picking another reaction replaces mine", () => {
    expect(planReact(["🔥"], "😂")).toEqual({ remove: ["🔥"], add: "😂" });
  });

  it("taking a reaction back removes it at once and names the events to delete", () => {
    const s = newReactionStore();
    expect(addReaction(s, rx("r1", ME, "+"))).toBe(true);
    expect(addReaction(s, rx("r2", BOB, "+"))).toBe(true);
    const before = s.byTarget.get(MSG);
    expect(mineOn(s, MSG, ME)).toEqual(["+"]);
    expect(retract(s, MSG, "+", ME)).toEqual(["r1"]);
    expect(mineOn(s, MSG, ME)).toEqual([]);
    expect([...s.byTarget.get(MSG)!.get("+")!]).toEqual([BOB]);
    // copy-on-write: the row sees a NEW map, so it re-renders
    expect(s.byTarget.get(MSG)).not.toBe(before);
    // the relay echo of the old reaction, arriving late, does not bring it back
    expect(addReaction(s, rx("r1", ME, "+"))).toBe(false);
    expect(mineOn(s, MSG, ME)).toEqual([]);
  });

  it("the last reaction on a message leaves no empty pill behind", () => {
    const s = newReactionStore();
    addReaction(s, rx("r1", ME, "+"));
    retract(s, MSG, "+", ME);
    expect(s.byTarget.has(MSG)).toBe(false);
  });

  it("a deletion from the relay removes the reaction it names", () => {
    const s = newReactionStore();
    addReaction(s, rx("r1", BOB, "🔥"));
    expect(applyDeletion(s, del("d1", BOB, ["r1"]))).toBe(true);
    expect(s.byTarget.has(MSG)).toBe(false);
  });

  it("only the author of a reaction can delete it", () => {
    const s = newReactionStore();
    addReaction(s, rx("r1", BOB, "🔥"));
    expect(applyDeletion(s, del("d1", ME, ["r1"]))).toBe(false);
    expect([...s.byTarget.get(MSG)!.get("🔥")!]).toEqual([BOB]);
  });

  it("a deletion that arrives before its reaction still wins", () => {
    const s = newReactionStore();
    applyDeletion(s, del("d1", BOB, ["r1"]));
    expect(addReaction(s, rx("r1", BOB, "🔥"))).toBe(false);
    expect(s.byTarget.has(MSG)).toBe(false);
    // ...but not a deletion signed by someone else
    applyDeletion(s, del("d2", ME, ["r9"]));
    expect(addReaction(s, rx("r9", BOB, "👀"))).toBe(true);
  });

  it("two reaction events for one emoji (an old client) need both deleted", () => {
    const s = newReactionStore();
    addReaction(s, rx("r1", BOB, "+"));
    addReaction(s, rx("r2", BOB, "+"));
    expect(applyDeletion(s, del("d1", BOB, ["r1"]))).toBe(false);
    expect(s.byTarget.get(MSG)!.get("+")!.has(BOB)).toBe(true);
    expect(applyDeletion(s, del("d2", BOB, ["r2"]))).toBe(true);
    expect(s.byTarget.has(MSG)).toBe(false);
  });

  it("re-reacting after taking it back works (a new event id)", () => {
    const s = newReactionStore();
    addReaction(s, rx("r1", ME, "+"));
    retract(s, MSG, "+", ME);
    expect(addReaction(s, rx("r3", ME, "+"))).toBe(true);
    expect(mineOn(s, MSG, ME)).toEqual(["+"]);
  });
});
