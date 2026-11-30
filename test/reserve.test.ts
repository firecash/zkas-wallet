import { describe, it, expect, beforeEach } from "vitest";

// Coins a vote depends on, as the wallet remembers them: reserved per wallet and per vote, kept
// out of payments until their date passes or the user releases them. A stale chain height may
// only keep a reservation longer, never shorter.

import { hasReservation, noteTipDaa, releaseReservations, reservations, reservedPositions, reserveCoins, unreserveCoins } from "../src/reserve";

beforeEach(() => localStorage.clear());

describe("coin reservations", () => {
  it("keeps what each vote reserved, per wallet, each position once", () => {
    reserveCoins("w1", [3, 4], null, "roll:a");
    reserveCoins("w1", [4, 5], 900_000, "poll:b");
    reserveCoins("w2", [9], null, "roll:a");
    expect(reservedPositions("w1").sort()).toEqual([3, 4, 5]);
    expect(reservedPositions("w2")).toEqual([9]);
    expect(reservedPositions("nobody")).toEqual([]);
    expect(reservedPositions("")).toEqual([]);
    expect(hasReservation("w1", "roll:a") && hasReservation("w1", "poll:b") && !hasReservation("w2", "poll:b")).toBe(true);
    // Reserving the same coin for the same vote again replaces the entry (a new date wins).
    reserveCoins("w1", [5], 950_000, "poll:b");
    expect(reservations("w1").filter((r) => r.position === 5)).toEqual([{ position: 5, until_daa: 950_000, ref: "poll:b" }]);
  });

  it("releases one vote's coins without touching another's", () => {
    reserveCoins("w1", [3, 4], null, "roll:a");
    reserveCoins("w1", [4, 5], 900_000, "poll:b");
    unreserveCoins("w1", [5], "poll:b");
    expect(reservedPositions("w1").sort()).toEqual([3, 4]);
    releaseReservations("w1", "roll:a");
    // Position 4 is still reserved for the poll.
    expect(reservedPositions("w1")).toEqual([4]);
    releaseReservations("w1", "poll:b");
    expect(reservedPositions("w1")).toEqual([]);
  });

  it("ignores a damaged store instead of failing a payment", () => {
    localStorage.setItem("reserve:w1", "not json");
    expect(reservedPositions("w1")).toEqual([]);
    localStorage.setItem("reserve:w1", JSON.stringify([{ position: "x", until_daa: null, ref: "r" }, { position: 2, until_daa: null, ref: "r" }]));
    expect(reservedPositions("w1")).toEqual([2]);
  });

  // Last: the chain height this module has seen only moves forward.
  it("lets a dated reservation lapse once the chain has passed its date, and only then", () => {
    reserveCoins("w1", [1], 1_000, "poll:a");
    reserveCoins("w1", [2], null, "roll:b");
    noteTipDaa(1_000);
    expect(reservedPositions("w1").sort()).toEqual([1, 2]);
    noteTipDaa(undefined);
    noteTipDaa(500); // an older height does not move it back
    noteTipDaa(1_001);
    expect(reservedPositions("w1")).toEqual([2]);
    expect(JSON.parse(localStorage.getItem("reserve:w1")!)).toHaveLength(1);
  });
});
