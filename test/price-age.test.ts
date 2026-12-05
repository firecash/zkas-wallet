import { describe, expect, it } from "vitest";
import { PRICE_MAX_AGE_MS, feedAsOf, fmtFiat, priceFromFeed, priceUsable } from "../src/price";

// The fiat figure beside the balance used to be stamped "now" on every fetch, whatever the feed
// said, and the cache had no age limit: a frozen or weeks-old quote read as current.
const NOW = Date.parse("2026-12-05T12:00:00Z");
const feed = {
  pair: "ZKAS/USDT",
  asOf: "2026-12-05T11:59:00.000Z",
  kasUsd: 0.0205119,
  zkasUsd: 0.0020329,
  mid: { kas: "0.09910832", usd: "$0.00203" },
  last: { kas: "0.09910832", usd: "$0.00203", ageSeconds: 0 },
  stale: false,
};

describe("reading the feed", () => {
  it("keeps the feed's own asOf, not the fetch time", () => {
    const p = priceFromFeed(feed, NOW)!;
    expect(p.asOf).toBe(Date.parse(feed.asOf));
    expect(p.fetchedAt).toBe(NOW);
  });

  it("uses the exact zkasUsd, not the rounded display string", () => {
    const p = priceFromFeed(feed, NOW)!;
    expect(p.usdPerZkas).toBe(0.0020329);
    expect(p.kasPerZkas).toBeCloseTo(0.0020329 / 0.0205119, 12);
  });

  it("falls back to mid.usd for an older feed without zkasUsd", () => {
    const { zkasUsd: _z, kasUsd: _k, ...old } = feed;
    expect(priceFromFeed(old, NOW)!.usdPerZkas).toBe(0.00203);
  });

  it("drops a price the feed itself calls stale", () => {
    expect(priceFromFeed({ ...feed, stale: true }, NOW)).toBeNull();
  });

  it("treats a missing asOf as now and a future one as now", () => {
    const { asOf: _a, ...noAsOf } = feed;
    expect(priceFromFeed(noAsOf, NOW)!.asOf).toBe(NOW);
    expect(feedAsOf("2030-01-01T00:00:00Z", NOW)).toBe(NOW);
    expect(feedAsOf("yesterday", NOW)).toBeUndefined();
  });

  it("ignores extra fields such as a display-currency table", () => {
    expect(priceFromFeed({ ...feed, fx: { EUR: 0.92, GBP: 0.79 } }, NOW)!.usdPerZkas).toBe(0.0020329);
  });
});

describe("an old figure is not shown", () => {
  const p = (ageMs: number) => ({ usdPerZkas: 0.002, kasPerZkas: 0, asOf: NOW - ageMs });
  it("shows a figure up to an hour old", () => {
    expect(fmtFiat(1000, p(59 * 60_000), NOW)).toBe("$2.00");
    expect(priceUsable(p(PRICE_MAX_AGE_MS), NOW)).toBe(true);
  });
  it("hides one older than an hour", () => {
    expect(fmtFiat(1000, p(PRICE_MAX_AGE_MS + 1), NOW)).toBeNull();
    expect(fmtFiat(1000, p(30 * 86_400_000), NOW)).toBeNull();
  });
});
