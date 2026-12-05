// Links from the wallet to the ZKas sites.
import i18n from "../i18n";

/// Where every "get the app" link goes: the page that lists each platform's download.
export const WALLET_DOWNLOAD = "https://zkas.info/wallet";

// zkas.info's home page reads ?lang= (its own list of 23 languages). Its other pages, the
// explorer, the services directory and the docs are English only as of 5 Dec, so a lang
// parameter there would be noise in someone's history and nothing else.
const ZKAS_INFO_LANGS = new Set(["ar", "bn", "de", "es", "fa", "fil", "fr", "hi", "id", "it", "ja", "ko", "nl", "pl", "pt", "ru", "th", "tr", "uk", "ur", "vi", "zh", "zh-TW"]);
const WALLET_TO_SITE: Record<string, string> = { "zh-CN": "zh", "pt-BR": "pt" };

/// The site's code for the wallet's current language, or null when the site has no such
/// translation (or the wallet is in English, the site's default).
export function siteLang(lang = i18n.language || "en"): string | null {
  const code = WALLET_TO_SITE[lang] ?? lang;
  return ZKAS_INFO_LANGS.has(code) ? code : null;
}

/// `href` with the reader's language added when that page can use it.
export function withLang(href: string, lang?: string): string {
  try {
    const url = new URL(href);
    const code = siteLang(lang);
    if (!code || url.hostname !== "zkas.info" || (url.pathname !== "/" && url.pathname !== "")) return href;
    url.searchParams.set("lang", code);
    return url.toString();
  } catch {
    return href;
  }
}
