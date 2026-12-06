import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ACCENTS, currentAccent, currentTheme, setAccent, setTheme, type Accent, type Theme } from "../theme";

/// Dark / Light / Match device, as one segmented control. Applied live. Dark is the default.
export function ThemePicker({ disabled = false }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const [theme, setT] = useState<Theme>(currentTheme());
  const choose = (next: Theme) => {
    setTheme(next);
    setT(next);
  };
  const opts: Array<[Theme, string]> = [
    ["dark", t("appearanceCard.themeDark")],
    ["light", t("appearanceCard.themeLight")],
    ["system", t("appearanceCard.themeMatch")],
  ];
  return (
    <div className="theme-picker" role="radiogroup" aria-label={t("appearanceCard.title")}>
      {opts.map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={theme === value}
          className={"theme-opt" + (theme === value ? " on" : "")}
          onClick={() => choose(value)}
          disabled={disabled}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/// Accent: Mint (the default) and three alternates. Applied live. Each swatch shows the shade
/// it paints in the theme in use.
export function AccentPicker() {
  const { t } = useTranslation();
  const [accent, setA] = useState<Accent>(currentAccent());
  // Spelled out (not a computed key) so the i18n audit sees every name used.
  const name = (a: Accent): string => {
    switch (a) {
      case "ice":
        return t("appearanceCard.accentIce");
      case "lime":
        return t("appearanceCard.accentLime");
      case "violet":
        return t("appearanceCard.accentViolet");
      default:
        return t("appearanceCard.accentMint");
    }
  };
  return (
    <div className="accent-picker" role="radiogroup" aria-label={t("appearanceCard.accent")}>
      {ACCENTS.map((a) => (
        <button
          key={a}
          type="button"
          role="radio"
          aria-checked={accent === a}
          className={"accent-opt" + (accent === a ? " on" : "")}
          data-swatch={a}
          onClick={() => {
            setAccent(a);
            setA(a);
          }}
        >
          <span className="accent-dot" aria-hidden="true" />
          {name(a)}
        </button>
      ))}
    </div>
  );
}
