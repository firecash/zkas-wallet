// Settings -> Appearance -> "Display currency": what the fiat figure beside an amount is in.
//
//   "auto" (default)  the currency of the region in the device's language list (de-AT -> EUR,
//                     ja-JP -> JPY), else USD. Formatting only: it never asks anything new.
//   "none"            no figure at all, and the price is not fetched (a privacy option: the price
//                     poll tells the price server when the wallet is open).
//   an ISO 4217 code, "BTC" or "KAS".
//
// The rates come from the price feed's `fx` table (price.ts). A currency with no rate shows
// nothing: never a silent USD figure in place of the one chosen.

import { useEffect, useState } from "react";

const KEY = "display_currency";
const EVENT = "display-currency-changed";

/** Crypto units: shown as 4 significant digits and the code, not as a currency. */
export const CRYPTO_UNITS = ["BTC", "KAS"] as const;

/** Offered while the feed has no `fx` table yet (and merged with it once it has). */
export const COMMON_CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CNY", "INR", "RUB", "BRL", "CAD", "AUD", "CHF", "KRW", "TRY", "MXN", "IDR", "UAH", "PLN", "NGN", "ZAR", "SEK", "NOK", "THB", "VND", "PKR", "BDT", "IRR", "SAR", "AED", "MYR", "KES", "TWD", "HKD", "SGD"];

// Region subtag -> ISO 4217. The euro area first, then the rest by region code.
const EURO = "AD AT BE CY DE EE ES FI FR GR HR IE IT LT LU LV MC ME MT NL PT SI SK SM VA XK";
const OTHERS =
  "AE:AED AF:AFN AL:ALL AM:AMD AO:AOA AR:ARS AU:AUD AZ:AZN BA:BAM BD:BDT BG:BGN BH:BHD BO:BOB BR:BRL BW:BWP BY:BYN " +
  "CA:CAD CH:CHF CL:CLP CN:CNY CO:COP CR:CRC CZ:CZK DK:DKK DO:DOP DZ:DZD EG:EGP ET:ETB GB:GBP GE:GEL GH:GHS GT:GTQ " +
  "HK:HKD HN:HNL HU:HUF ID:IDR IL:ILS IN:INR IQ:IQD IR:IRR IS:ISK JM:JMD JO:JOD JP:JPY KE:KES KG:KGS KH:KHR KR:KRW " +
  "KW:KWD KZ:KZT LB:LBP LK:LKR LY:LYD MA:MAD MD:MDL MK:MKD MM:MMK MN:MNT MO:MOP MU:MUR MX:MXN MY:MYR MZ:MZN NA:NAD " +
  "NG:NGN NI:NIO NO:NOK NP:NPR NZ:NZD OM:OMR PA:PAB PE:PEN PH:PHP PK:PKR PL:PLN PY:PYG QA:QAR RO:RON RS:RSD RU:RUB " +
  "RW:RWF SA:SAR SE:SEK SG:SGD SN:XOF CI:XOF CM:XAF TH:THB TJ:TJS TM:TMT TN:TND TR:TRY TT:TTD TW:TWD TZ:TZS UA:UAH " +
  "UG:UGX US:USD UY:UYU UZ:UZS VE:VES VN:VND YE:YER ZA:ZAR ZM:ZMW ZW:USD EC:USD SV:USD PR:USD";
const REGION_CURRENCY: Record<string, string> = (() => {
  const m: Record<string, string> = {};
  for (const r of EURO.split(" ")) m[r] = "EUR";
  for (const pair of OTHERS.split(" ")) {
    const [r, c] = pair.split(":");
    if (r && c) m[r] = c;
  }
  return m;
})();

/** The region subtag of a language tag ("de-AT" -> "AT", "zh-Hant-TW" -> "TW"), or null. */
export function regionOf(tag: string): string | null {
  // Only a region the tag itself names: "de" alone says nothing about Germany vs Austria.
  const p = tag.split(/[-_]/).slice(1).find((x) => /^[A-Za-z]{2}$/.test(x));
  return p ? p.toUpperCase() : null;
}

/** Auto: the first language tag with a region we know a currency for, else USD. */
export function autoCurrency(langs: readonly string[] = typeof navigator !== "undefined" ? navigator.languages ?? [navigator.language] : []): string {
  for (const tag of langs) {
    if (!tag) continue;
    const r = regionOf(tag);
    if (r && REGION_CURRENCY[r]) return REGION_CURRENCY[r];
  }
  return "USD";
}

/** A code the setting may hold: "auto", "none", BTC/KAS or three capital letters. */
function validChoice(v: string | null): v is string {
  return !!v && (v === "auto" || v === "none" || /^[A-Z]{3}$/.test(v));
}

/** The stored choice ("auto" when never set or unreadable). */
export function currencyChoice(): string {
  try {
    const v = localStorage.getItem(KEY);
    return validChoice(v) ? v : "auto";
  } catch {
    return "auto";
  }
}

export function setCurrencyChoice(v: string): void {
  if (!validChoice(v)) return;
  try {
    if (v === "auto") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, v);
  } catch {
    /* no storage: this session only */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

/** The currency to show, or null for "none". */
export function displayCurrency(choice: string = currencyChoice(), langs?: readonly string[]): string | null {
  if (choice === "none") return null;
  if (choice === "auto") return autoCurrency(langs);
  return choice;
}

/** Re-renders when the choice changes (this tab). */
export function useCurrencyChoice(): string {
  const [c, setC] = useState(currencyChoice);
  useEffect(() => {
    const on = () => setC(currencyChoice());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return c;
}

export function onCurrencyChoice(fn: () => void): () => void {
  window.addEventListener(EVENT, fn);
  return () => window.removeEventListener(EVENT, fn);
}

export function isCryptoUnit(code: string): boolean {
  return (CRYPTO_UNITS as readonly string[]).includes(code);
}

// One Intl.NumberFormat per (language, options): History formats a fiat value per row on every
// render, and each call built one to three formatters.
const numberFmtCache = new Map<string, Intl.NumberFormat>();
function numberFormat(lang: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = lang + "|" + JSON.stringify(opts);
  let f = numberFmtCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(lang, opts); // throws for an unknown currency: never cached
    if (numberFmtCache.size > 64) numberFmtCache.clear();
    numberFmtCache.set(key, f);
  }
  return f;
}

/**
 * A money value in `currency`, in `lang`'s way of writing numbers, with Western digits.
 * Fiat through Intl.NumberFormat (its own minor units: 2 for EUR, 0 for JPY, 3 for KWD; one more
 * below 1 so a sub-unit figure still reads as a number). Crypto units: 4 significant digits and
 * the code. Below one minor unit: `lessThan` with the smallest unit ("less than ¥1").
 */
export function formatMoney(value: number, currency: string, lang: string, lessThan: (amount: string) => string): string {
  const latn = { numberingSystem: "latn" } as Intl.NumberFormatOptions;
  if (isCryptoUnit(currency)) {
    const nf = numberFormat(lang, { ...latn, maximumSignificantDigits: 4 });
    if (value > 0 && value < 1e-8) return lessThan(`${numberFormat(lang, { ...latn, minimumFractionDigits: 8, maximumFractionDigits: 8 }).format(1e-8)} ${currency}`);
    return `${nf.format(value)} ${currency}`;
  }
  let nf: Intl.NumberFormat;
  try {
    nf = numberFormat(lang, { ...latn, style: "currency", currency });
  } catch {
    nf = numberFormat("en", { ...latn, style: "currency", currency: "USD" });
    if (currency !== "USD") return `${numberFormat(lang, { ...latn, maximumFractionDigits: 2 }).format(value)} ${currency}`;
  }
  const digits = nf.resolvedOptions().maximumFractionDigits ?? 2;
  const unit = 10 ** -digits;
  if (value > 0 && value < unit) return lessThan(nf.format(unit));
  if (value > 0 && value < 1 && digits > 0) {
    return numberFormat(lang, { ...latn, style: "currency", currency, minimumFractionDigits: digits + 1, maximumFractionDigits: digits + 1 }).format(value);
  }
  return nf.format(value);
}

/** The currency's name in `lang` ("euro", "Japanese yen"), or the code. */
export function currencyName(code: string, lang: string): string {
  try {
    const dn = new Intl.DisplayNames([lang], { type: "currency" });
    return dn.of(code) ?? code;
  } catch {
    return code;
  }
}
