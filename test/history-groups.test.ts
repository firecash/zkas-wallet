import { describe, expect, it } from "vitest";
import { groupByDay, relativeDay } from "../src/historyGroups";

const day = (d: number, h = 12) => new Date(2026, 11, d, h).getTime();
const NOW = day(5, 18);

describe("history grouped by day", () => {
  type R = { ts: number; vote?: boolean; id: string };
  const rows: R[] = [
    { id: "a", ts: day(5, 15) },
    { id: "v1", ts: day(5, 14), vote: true },
    { id: "b", ts: day(5, 13) },
    { id: "v2", ts: day(5, 10), vote: true },
    { id: "c", ts: day(4, 9) },
    { id: "d", ts: day(1, 9) },
    { id: "x", ts: 0 },
  ];
  const groups = groupByDay(rows, (r) => r.ts, (r) => !!r.vote, NOW);

  it("makes one group per day, newest first, undated last", () => {
    expect(groups.map((g) => g.key === "undated" ? "undated" : new Date(g.dayStart!).getDate())).toEqual([5, 4, 1, "undated"]);
  });

  it("folds a day's votes into one entry where the first one was", () => {
    const today = groups[0].items;
    expect(today.map((i) => (i.kind === "row" ? i.item.id : `votes:${i.items.map((v) => v.item.id).join(",")}`))).toEqual(["a", "votes:v1,v2", "b"]);
  });

  it("names today and yesterday, and nothing else", () => {
    expect(relativeDay(groups[0].dayStart!, NOW)).toBe("today");
    expect(relativeDay(groups[1].dayStart!, NOW)).toBe("yesterday");
    expect(relativeDay(groups[2].dayStart!, NOW)).toBeNull();
  });
});
