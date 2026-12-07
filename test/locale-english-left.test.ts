import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EN } from "../src/i18n/index";

// A string left in English in a language written in another script reads as untranslated at
// once: the i18n sweep (7 Dec) found Thai, Chinese, Persian and Japanese screens with English
// network-globe captions, confirmation counts, a build line and a services row. In these
// languages a value may equal the English only when it is a placeholder, a name or a code.
const NON_LATIN = ["ar", "bn", "fa", "hi", "ja", "ko", "ru", "th", "uk", "ur", "zh-CN", "zh-TW"];

// Names, codes and placeholders that are the same in every script.
const SAME_EVERYWHERE = new Set([
  "contactsCard.addressPlaceholder", "send.addrPlaceholder", "verify.addrPlaceholder", "verify.signaturePlaceholder",
  "runOnPhoneOption.fastUrlPlaceholder", "runOnPhoneOption.nodePlaceholder", "mining.zkasPlaceholder", "mining.kaspaPlaceholder",
  "mining.yourAddress", "restoreFromBackup.pathPlaceholder", "restoreSeedBackup.pathPlaceholder",
  "servicesSite.card.ai-uncensored.title", "servicesSite.card.accept-zkas.link1", "servicesSite.card.zkas-info.title",
  "servicesSite.card.zkas-io.title", "servicesSite.card.zkas-stream.title", "servicesSite.card.zkas-merged-mining.title",
  "servicesSite.card.community.link0", "servicesSite.card.community.link1", "servicesSite.row.earnings-calculator",
  "servicesSite.card.source-code.link1", "networkPrivacyLabel.tor", "mainNav.tabShortcut", "mining.kaspaRpcError",
  "mining.kaspaGrpc", "mining.zkasGrpcHostPort", "mining.kaspaGrpcHostPort", "version.android", "version.line",
  "blockView.nonce", "nodeRunner.metricMempool",
]);

function flat(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") flat(v, key, out);
    else out[key] = String(v);
  }
  return out;
}

describe("no English left in non-Latin languages", () => {
  const en = flat(EN);
  const dir = "src/i18n/locales";
  expect(readdirSync(dir).length).toBeGreaterThanOrEqual(24);
  for (const lang of NON_LATIN) {
    it(lang, () => {
      const loc = flat(JSON.parse(readFileSync(`${dir}/${lang}.json`, "utf8")));
      const left = Object.keys(en).filter((k) => loc[k] === en[k] && /[a-z]{3,}/.test(en[k].replace(/\{\{[^}]*\}\}/g, "")) && !SAME_EVERYWHERE.has(k));
      expect(left).toEqual([]);
    });
  }
  it("the services row named in plain words has a name in every language", () => {
    for (const f of readdirSync(dir).filter((n) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(n))) {
      const loc = flat(JSON.parse(readFileSync(`${dir}/${f}`, "utf8")));
      expect(loc["servicesSite.rowName.earnings-calculator"], f).toBeTruthy();
      expect(loc["servicesSite.rowName.earnings-calculator"], f).not.toBe("Earnings calculator");
    }
  });
});
