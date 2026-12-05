import { useState } from "react";
import { useTranslation } from "react-i18next";
import { currentTheme, setTheme, type Theme } from "../theme";

/// Auto / Light / Dark, as one segmented control. Applied live; Auto follows the device.
export function ThemePicker({ disabled = false }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const [theme, setT] = useState<Theme>(currentTheme());
  const choose = (next: Theme) => {
    setTheme(next);
    setT(next);
  };
  const opts: Array<[Theme, string]> = [
    ["system", t("appearanceCard.themeAuto")],
    ["light", t("appearanceCard.themeLight")],
    ["dark", t("appearanceCard.themeDark")],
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
