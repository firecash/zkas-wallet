import { describe, expect, it } from "vitest";
import { amountForField, decimalMarkFor, parsePaymentUri, parseAmountText, sanitizeAmountInput, trimTrailingZeros, typedAmount } from "../src/lib/utils";

/**
 * The amount field used to hold `sanitizeAmountInput(previous + keystroke)`: the sanitiser ran on
 * its OWN earlier output, one keystroke at a time. Typing "1,000.50" ended as 100050, "12..5" as
 * 125 and "1.5." as 15. The field now keeps what was typed (`typedAmount`, digits mapped only) and
 * the value is read from the whole text by `parseAmountText`.
 *
 * `type` below replays exactly what the input does: every keystroke appends one character to the
 * field's current value and stores `typedAmount` of it. The VALUE is read from the final text.
 */
function type(keys: string): string {
  let field = "";
  for (const k of keys) field = typedAmount(field + k);
  return field;
}
const valueOf = (keys: string, mark?: "." | ",") => parseAmountText(type(keys), mark);

describe("the three reported sequences", () => {
  it('"1,000.50" typed key by key is 1000.50, not 100050', () => {
    expect(type("1,000.50")).toBe("1,000.50");
    expect(valueOf("1,000.50", ".")).toEqual({ kind: "ok", value: "1000.50" });
  });
  it('"12..5" is refused, not 125', () => {
    expect(type("12..5")).toBe("12..5");
    expect(valueOf("12..5", ".").kind).toBe("invalid");
  });
  it('"1.5." is refused, not 15', () => {
    expect(valueOf("1.5.", ".").kind).toBe("invalid");
  });
});

describe("typing in each convention, key by key", () => {
  // [keys, UI decimal mark, value]
  const cases: [string, "." | ",", string][] = [
    // en
    ["1,000.50", ".", "1000.50"],
    ["12.5", ".", "12.5"],
    ["0.00000001", ".", "0.00000001"],
    ["1,234,567.89", ".", "1234567.89"],
    // de
    ["1.000,50", ",", "1000.50"],
    ["12,5", ",", "12.5"],
    ["1.234.567", ",", "1234567"],
    // fr (narrow no-break space grouping, as the French keyboard/locale writes it)
    ["1 000,50", ",", "1000.50"],
    ["1 000,5", ",", "1000.5"],
    // ru (no-break space grouping)
    ["1 000,25", ",", "1000.25"],
    ["0,5", ",", "0.5"],
    // ar: Arabic-Indic digits with the Arabic thousands and decimal marks
    ["١٬٠٠٠٫٥", ".", "1000.5"],
    ["١٢٫٥", ".", "12.5"],
    // fa: Persian digits
    ["۱۲۳", ".", "123"],
  ];
  for (const [keys, mark, want] of cases) {
    it(`${JSON.stringify(keys)} (decimal ${mark}) -> ${want}`, () => {
      expect(valueOf(keys, mark)).toEqual({ kind: "ok", value: want });
    });
  }

  it("the field shows exactly what was typed (Arabic and Persian digits mapped, nothing else)", () => {
    expect(type("1 000,50")).toBe("1 000,50");
    expect(type("١٫٥")).toBe("1.5");
    expect(type("abc")).toBe("abc");
  });

  it("a half-typed decimal is incomplete, not an error and not a value", () => {
    for (const s of ["1.", "1,", "1,000.", "1.000,", "."]) expect(parseAmountText(s, ".").kind, s).toBe("incomplete");
  });
});

describe("ambiguous or malformed text is refused, never reinterpreted", () => {
  const bad: [string, ("." | ",")?][] = [
    ["12..5"], ["1.5."], ["1,,5"], ["1.,5"],
    ["1,00.50"],       // a group after the first that is not 3 digits
    ["1.000.00"],      // the same with one kind of mark
    ["1.000.000,5.5"], // two decimal marks
    ["1 000.000,50"],  // two grouping kinds
    ["-5"], ["+5"], ["1e"], ["abc"], ["1 5"], ["5 ZKAS"],
    ["1.123456789"],   // nine decimals: more than a sompi, would be cut silently
    ["1,000", "."],    // a thousand to one reader, one to another
    ["1.000", ","],
    ["12.345", ","],
  ];
  for (const [s, mark] of bad) {
    it(`${JSON.stringify(s)}${mark ? ` (decimal ${mark})` : ""} is invalid`, () => {
      expect(parseAmountText(s, mark).kind).toBe("invalid");
      expect(sanitizeAmountInput(s, mark)).toBe("");
    });
  }

  it("one mark followed by other than three digits is the decimal, in any UI", () => {
    expect(parseAmountText("1,0000", ".")).toEqual({ kind: "ok", value: "1.0000" });
    expect(parseAmountText("1,5", ".")).toEqual({ kind: "ok", value: "1.5" });
    expect(parseAmountText("1.5", ",")).toEqual({ kind: "ok", value: "1.5" });
  });

  it("three digits after the reader's OWN decimal mark are decimals", () => {
    expect(parseAmountText("12.345", ".")).toEqual({ kind: "ok", value: "12.345" });
    expect(parseAmountText("1,234", ",")).toEqual({ kind: "ok", value: "1.234" });
    // A whole part of 0 cannot be a thousands group, so no ambiguity.
    expect(parseAmountText("0,125", ".")).toEqual({ kind: "ok", value: "0.125" });
    // L3/L4 (fix round 5 Dec): four digits then the OTHER mark and three digits is a grouping
    // mark in the wrong place to this reader, not a decimal. Read as 1234.567 it could pay a
    // thousand times what "1,234,567" meant; it is refused and the field says "Check the amount".
    expect(parseAmountText("1234,567", ".").kind).toBe("invalid");
    expect(parseAmountText("1234.567", ",").kind).toBe("invalid");
    // The reader's own mark is still a decimal.
    expect(parseAmountText("1234.567", ".")).toEqual({ kind: "ok", value: "1234.567" });
    // A leading separator with three digits is a fraction.
    expect(parseAmountText(",000", ".")).toEqual({ kind: "ok", value: ".000" });
  });
});

describe("paste", () => {
  it("reads a pasted amount whole, with the ends trimmed", () => {
    expect(parseAmountText(typedAmount("  1.000,50 "), ",")).toEqual({ kind: "ok", value: "1000.50" });
    expect(parseAmountText(typedAmount("1,234,567.00"), ".")).toEqual({ kind: "ok", value: "1234567.00" });
    expect(parseAmountText(typedAmount("1e-7"), ".")).toEqual({ kind: "ok", value: "0.0000001" });
  });
  it("an exponent obeys the 8-decimal refusal exactly like the plain number (no float rounding)", () => {
    expect(parseAmountText("9.999999999e0", ".").kind).toBe("invalid");
    expect(parseAmountText("9.999999999", ".").kind).toBe("invalid");
    expect(parseAmountText("1e-9", ".").kind).toBe("invalid");
    expect(parseAmountText("1e-8", ".")).toEqual({ kind: "ok", value: "0.00000001" });
    expect(parseAmountText("1.23456789e2", ".")).toEqual({ kind: "ok", value: "123.456789" });
    expect(parseAmountText("123456789e-8", ".")).toEqual({ kind: "ok", value: "1.23456789" });
    expect(parseAmountText("1.2e1", ".")).toEqual({ kind: "ok", value: "12" });
    expect(parseAmountText("0.5e0", ".")).toEqual({ kind: "ok", value: "0.5" });
    expect(parseAmountText(".5e1", ".")).toEqual({ kind: "ok", value: "5" });
    expect(parseAmountText("2E+3", ".")).toEqual({ kind: "ok", value: "2000" });
    expect(parseAmountText("1e20", ".")).toEqual({ kind: "ok", value: "100000000000000000000" });
    expect(parseAmountText("1e21", ".").kind).toBe("invalid");
    expect(parseAmountText("-1e3", ".").kind).toBe("invalid");
  });
  it("refuses a pasted amount it would have to guess at", () => {
    for (const s of ["1.234,5,6", "$5", "5 ZKAS", "1,5.5,5"]) expect(parseAmountText(typedAmount(s), ".").kind, s).toBe("invalid");
  });
});

describe("Max, payment links and QR amounts round-trip through the field", () => {
  it("Max output reads back as the same value in every UI", () => {
    for (const mark of [".", ",", undefined] as const) {
      for (const max of [0.00000019, 1.5, 12345.678, 1.234, 0.001, 1000]) {
        const field = amountForField(trimTrailingZeros(max.toFixed(8)), mark);
        const r = parseAmountText(field, mark);
        expect(r.kind, `${field} (${mark})`).toBe("ok");
        expect(Number((r as { value: string }).value)).toBe(Number(max.toFixed(8)));
      }
    }
  });

  it("a payment link amount lands in the field as the same value", () => {
    for (const mark of [".", ","] as const) {
      for (const amount of ["1.5", "1.234", "1000", "0.00000001"]) {
        const req = parsePaymentUri(`zkas:pxvt?amount=${amount}`);
        const field = amountForField(req.amount!, mark);
        expect(parseAmountText(field, mark)).toEqual({ kind: "ok", value: amount });
      }
    }
  });

  it("what the Receive request puts into a link is a plain ASCII decimal the payer accepts", () => {
    for (const [typed, mark, want] of [["1.000,50", ",", "1000.50"], ["1,5", ",", "1.5"], ["2.25", ".", "2.25"]] as const) {
      const v = sanitizeAmountInput(typed, mark);
      expect(v).toBe(want);
      expect(parsePaymentUri(`zkas:pxvt?amount=${v}`).amount).toBe(want);
    }
  });
});

describe("decimalMarkFor", () => {
  it("knows the shipped languages' decimal marks", () => {
    expect(decimalMarkFor("en")).toBe(".");
    expect(decimalMarkFor("de")).toBe(",");
    expect(decimalMarkFor("fr")).toBe(",");
    expect(decimalMarkFor("ru")).toBe(",");
    expect(decimalMarkFor("ja")).toBe(".");
    expect(decimalMarkFor("not a tag")).toBeUndefined();
  });
});
