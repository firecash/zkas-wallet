import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";

// Settings -> Appearance -> "Display currency": Auto / None / ISO / BTC / KAS. The figure comes
// from the price feed's `fx` table; a missing rate shows nothing (never dollars instead), an old
// or stale rate is marked "~" or hidden, and None (like Tor) makes no request at all.
const NOW = Date.parse("2026-12-05T12:00:00Z");
const DAY = 86_400_000;
const feed = (fx?: unknown) => ({
  asOf: new Date(NOW - 60_000).toISOString(),
  zkasUsd: 0.002,
  kasUsd: 0.02,
  stale: false,
  ...(fx === undefined ? {} : { fx }),
});
const fx = (over: Record<string, unknown> = {}) => ({
  base: "USD",
  asOf: new Date(NOW - 3_600_000).toISOString(),
  rates: { EUR: 0.9, JPY: 150, KWD: 0.3, BTC: 0.00001, KAS: 50 },
  stale: false,
  staleCurrencies: [],
  sources: { ecb: "x" },
  ...over,
});
const less = (a: string) => `less than ${a}`;

describe("formatting a value in a currency", () => {
  it("uses each currency's own minor units, in the UI language, with Western digits", async () => {
    const { formatMoney } = await import("../src/displaycurrency");
    expect(formatMoney(1234.5, "JPY", "ja", less)).toBe("￥1,235");
    expect(formatMoney(1234.5, "JPY", "en", less)).toBe("¥1,235");
    expect(formatMoney(1234.5, "EUR", "de", less).replace(/\s/g, " ")).toBe("1.234,50 €");
    expect(formatMoney(1234.5, "EUR", "fr", less).replace(/\s/g, " ")).toBe("1 234,50 €");
    expect(formatMoney(1234.5, "USD", "en", less)).toBe("$1,234.50");
    expect(formatMoney(1.5, "KWD", "en", less).replace(/\s/g, " ")).toBe("KWD 1.500");
    // Arabic, Persian, Bengali: Western digits like the ZKAS amount beside it.
    for (const lang of ["ar", "fa", "bn", "hi", "th"]) expect(formatMoney(1234.5, "EUR", lang, less)).toMatch(/1.?234.50/);
  });

  it("below one: one more place; below one minor unit: 'less than' that unit", async () => {
    const { formatMoney } = await import("../src/displaycurrency");
    expect(formatMoney(0.123, "EUR", "en", less)).toBe("€0.123");
    expect(formatMoney(0.004, "EUR", "en", less)).toBe("less than €0.01");
    expect(formatMoney(0.4, "JPY", "en", less)).toBe("less than ¥1");
    expect(formatMoney(0, "JPY", "en", less)).toBe("¥0");
    expect(formatMoney(0, "EUR", "de", less).replace(/\s/g, " ")).toBe("0,00 €");
  });

  it("crypto units: 4 significant digits and the code", async () => {
    const { formatMoney } = await import("../src/displaycurrency");
    expect(formatMoney(0.000012345, "BTC", "en", less)).toBe("0.00001235 BTC");
    expect(formatMoney(1234.5678, "KAS", "en", less)).toBe("1,235 KAS");
    expect(formatMoney(1234.5678, "KAS", "de", less)).toBe("1.235 KAS");
    expect(formatMoney(12.345, "KAS", "ar", less)).toBe("12.35 KAS".replace(".", formatMoneyDecimal("ar")));
    expect(formatMoney(0.000000001, "BTC", "en", less)).toBe("less than 0.00000001 BTC");
  });
});

function formatMoneyDecimal(lang: string): string {
  return new Intl.NumberFormat(lang, { numberingSystem: "latn" } as Intl.NumberFormatOptions).format(1.5).replace(/\d/g, "");
}

describe("Auto", () => {
  it("takes the region of the device's languages, else USD", async () => {
    const { autoCurrency } = await import("../src/displaycurrency");
    expect(autoCurrency(["de-AT", "en"])).toBe("EUR");
    expect(autoCurrency(["ja-JP"])).toBe("JPY");
    expect(autoCurrency(["pt-BR"])).toBe("BRL");
    expect(autoCurrency(["zh-Hant-TW"])).toBe("TWD");
    expect(autoCurrency(["en-GB"])).toBe("GBP");
    expect(autoCurrency(["de"])).toBe("USD"); // no region named: no guess
    expect(autoCurrency(["xx-QQ", "fr-CH"])).toBe("CHF");
    expect(autoCurrency([])).toBe("USD");
  });
});

describe("reading the feed's fx table", () => {
  it("with fx, without fx, and shapes it must not guess at", async () => {
    const { priceFromFeed } = await import("../src/price");
    const withFx = priceFromFeed(feed(fx()), NOW)!;
    expect(withFx.fx?.rates.EUR).toBe(0.9);
    expect(withFx.fx?.asOf).toBe(NOW - 3_600_000);
    expect(priceFromFeed(feed(), NOW)!.fx).toBeUndefined();
    expect(priceFromFeed(feed(fx({ base: "EUR" })), NOW)!.fx).toBeUndefined();
    expect(priceFromFeed(feed({ EUR: 0.92 }), NOW)!.fx).toBeUndefined();
    const bad = priceFromFeed(feed(fx({ rates: { EUR: -1, GBP: "x", usd: 1, JPY: 150 } })), NOW)!;
    expect(bad.fx?.rates).toEqual({ JPY: 150 });
    // The cache keeps it.
    const { sanePrice } = await import("../src/price");
    expect(sanePrice(JSON.parse(JSON.stringify(withFx)))?.fx?.rates.JPY).toBe(150);
  });

  it("a missing rate shows nothing, never dollars; stale or old rates are marked or hidden", async () => {
    const { priceFromFeed, fiatValue } = await import("../src/price");
    const noFx = priceFromFeed(feed(), NOW)!;
    const v = (p: ReturnType<typeof priceFromFeed>, cur: string | null, lang = "en") => fiatValue(1000, p, NOW, cur, lang);
    // Until the server's fx is live: USD only.
    expect(v(noFx, "USD")?.text).toBe("$2.00");
    expect(v(noFx, "EUR")).toBeNull();
    expect(v(noFx, "BTC")).toBeNull();
    // KAS has the feed's own ZKAS/KAS rate.
    expect(v(noFx, "KAS")?.text).toBe("100 KAS");
    const ok = priceFromFeed(feed(fx()), NOW)!;
    expect(v(ok, "EUR")).toEqual({ text: "€1.80", approx: false, rateAsOf: NOW - 3_600_000 });
    expect(v(ok, "JPY", "ja")?.text).toBe("￥300");
    expect(v(ok, "BTC")?.text).toBe("0.00002 BTC");
    expect(v(ok, "KAS")?.text).toBe("100 KAS");
    expect(v(ok, "CHF")).toBeNull(); // not in the table
    expect(v(ok, null)).toBeNull(); // None
    // Stale: "~".
    expect(v(priceFromFeed(feed(fx({ stale: true })), NOW)!, "EUR")?.text).toBe("~€1.80");
    expect(v(priceFromFeed(feed(fx({ staleCurrencies: ["EUR"] })), NOW)!, "EUR")?.approx).toBe(true);
    expect(v(priceFromFeed(feed(fx({ staleCurrencies: ["EUR"] })), NOW)!, "JPY")?.approx).toBe(false);
    // Older than 3 days: "~"; older than 14 days: hidden.
    const aged = (days: number) => priceFromFeed(feed(fx({ asOf: new Date(NOW - days * DAY).toISOString() })), NOW)!;
    expect(v(aged(2.9), "EUR")?.approx).toBe(false);
    expect(v(aged(3.1), "EUR")?.text).toBe("~€1.80");
    expect(v(aged(13.9), "EUR")?.approx).toBe(true);
    expect(v(aged(14.1), "EUR")).toBeNull();
    // The ZKAS price itself stale or older than an hour: nothing, in any currency.
    expect(priceFromFeed({ ...feed(fx()), stale: true }, NOW)).toBeNull();
    const oldZkas = { ...ok, asOf: NOW - 3_600_001 };
    expect(v(oldZkas, "USD")).toBeNull();
    expect(v(oldZkas, "EUR")).toBeNull();
  });
});

describe("None and Tor make no request", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("None: refreshPrice and every price consumer stay silent", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(feed(fx()))));
    vi.stubGlobal("fetch", fetchMock);
    const { setCurrencyChoice } = await import("../src/displaycurrency");
    setCurrencyChoice("none");
    const { refreshPrice, useZkasPrice, fmtFiat } = await import("../src/price");
    await refreshPrice();
    function Probe() {
      const p = useZkasPrice();
      return <span>{fmtFiat(1000, p) ?? "nothing"}</span>;
    }
    const r = render(<Probe />);
    await new Promise((res) => setTimeout(res, 50));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(r.container.textContent).toBe("nothing");
    // Choosing a currency again starts the poll.
    setCurrencyChoice("USD");
    await new Promise((res) => setTimeout(res, 50));
    expect(fetchMock).toHaveBeenCalled();
  });

  it("Auto changes formatting only: no extra request beyond the one poll", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(feed(fx()))));
    vi.stubGlobal("fetch", fetchMock);
    const { setCurrencyChoice } = await import("../src/displaycurrency");
    const { refreshPrice } = await import("../src/price");
    await refreshPrice();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    setCurrencyChoice("EUR");
    setCurrencyChoice("auto");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("Tor: no request whatever the currency", async () => {
    localStorage.setItem("zkas_tor_only", "1");
    vi.doMock("../src/lib/privacy", async (orig) => ({ ...((await orig()) as object), clearnetAllowed: () => false }));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { setCurrencyChoice } = await import("../src/displaycurrency");
    setCurrencyChoice("EUR");
    const { refreshPrice } = await import("../src/price");
    await refreshPrice();
    expect(fetchMock).not.toHaveBeenCalled();
    vi.doUnmock("../src/lib/privacy");
  });
});
