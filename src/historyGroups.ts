// History, grouped the way people read it: by day, newest first, with the day named
// ("Today", "Yesterday", then the date). Vote transactions are wallet bookkeeping for a poll,
// not payments, so each day's votes fold into one "Votes" row that opens to show them.
import { usableTime } from "./history";

export type DayItem<T> = { kind: "row"; item: T; index: number } | { kind: "votes"; items: { item: T; index: number }[] };
export type DayGroup<T> = { key: string; dayStart: number | null; items: DayItem<T>[] };

function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/// `rows` must already be newest first. Rows without a usable time (a few chain rows only
/// know their block) go to one group of their own, kept where they were in the order.
export function groupByDay<T>(rows: T[], timeOf: (row: T) => number, isVote: (row: T) => boolean, now = Date.now()): DayGroup<T>[] {
  const groups: DayGroup<T>[] = [];
  const byKey = new Map<string, DayGroup<T>>();
  const votesIn = new Map<string, Extract<DayItem<T>, { kind: "votes" }>>();
  rows.forEach((item, index) => {
    const ts = timeOf(item);
    const known = usableTime(ts, now);
    const start = known ? dayStart(ts) : null;
    const key = start === null ? "undated" : String(start);
    let g = byKey.get(key);
    if (!g) {
      g = { key, dayStart: start, items: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    if (isVote(item)) {
      const folded = votesIn.get(key);
      if (folded) folded.items.push({ item, index });
      else {
        const v: Extract<DayItem<T>, { kind: "votes" }> = { kind: "votes", items: [{ item, index }] };
        votesIn.set(key, v);
        g.items.push(v);
      }
      return;
    }
    g.items.push({ kind: "row", item, index });
  });
  return groups;
}

/// "today" | "yesterday" | null (any other day is named by its date).
export function relativeDay(dayStartMs: number, now = Date.now()): "today" | "yesterday" | null {
  const today = dayStart(now);
  if (dayStartMs === today) return "today";
  const y = new Date(today);
  y.setDate(y.getDate() - 1);
  return dayStartMs === y.getTime() ? "yesterday" : null;
}
