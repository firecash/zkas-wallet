import { useState } from "react";
import { useTranslation } from "react-i18next";
import { currentTheme, setTheme, type Theme } from "../theme";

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
