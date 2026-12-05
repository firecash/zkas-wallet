// Settings -> Appearance -> "Display currency" (see displaycurrency.ts).

import { useTranslation } from "react-i18next";
import { COMMON_CURRENCIES, CRYPTO_UNITS, autoCurrency, currencyName, isCryptoUnit, setCurrencyChoice, useCurrencyChoice } from "./displaycurrency";
import { useZkasPrice } from "./price";
import { currentLanguage } from "./i18n";
import { clearnetAllowed } from "./lib/privacy";

export function DisplayCurrencySetting() {
  const { t } = useTranslation();
  const choice = useCurrencyChoice();
  const price = useZkasPrice();
  const lang = currentLanguage();
  const auto = autoCurrency();
  const fxCodes = Object.keys(price?.fx?.rates ?? {}).filter((c) => !isCryptoUnit(c));
  const fiat = [...new Set(["USD", ...COMMON_CURRENCIES, ...fxCodes])].sort((a, b) => (a === "USD" ? -1 : b === "USD" ? 1 : a.localeCompare(b)));
  const shown = choice === "auto" ? auto : choice;
  // A rate the feed does not carry yet (until its fx table is live, everything but USD): said,
  // rather than silently showing dollars.
  const hasRate = (c: string) => c === "USD" || !!price?.fx?.rates[c] || (c === "KAS" && (price?.kasPerZkas ?? 0) > 0);
  const missing = choice !== "none" && price !== null && !hasRate(shown);
  const label = (c: string) => (isCryptoUnit(c) ? c : `${c} · ${currencyName(c, lang)}`);
  return (
    <div className="card">
      <h2>{t("displayCurrency.title")}</h2>
      <select value={choice} onChange={(e) => setCurrencyChoice(e.target.value)} aria-label={t("displayCurrency.title")}>
        <option value="auto">{t("displayCurrency.auto", { code: auto })}</option>
        <option value="none">{t("displayCurrency.none")}</option>
        {fiat.map((c) => (
          <option key={c} value={c}>
            {label(c)}
          </option>
        ))}
        {CRYPTO_UNITS.map((c) => (
          <option key={c} value={c}>
            {label(c)}
          </option>
        ))}
      </select>
      <p className="muted small" style={{ marginBottom: 0 }}>
        {choice === "none" ? t("displayCurrency.noneNote") : t("displayCurrency.hint")}
      </p>
      {missing && <p className="msg warn" style={{ marginBottom: 0 }}>{t("displayCurrency.noRate")}</p>}
      {choice !== "none" && !clearnetAllowed() && <p className="muted small" style={{ marginBottom: 0 }}>{t("displayCurrency.torNote")}</p>}
    </div>
  );
}
