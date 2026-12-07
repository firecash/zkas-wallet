// The English catalogue, merged from src/i18n/en/*.json. Its own chunk, fetched at boot in
// parallel with the app's first work (index.ts `englishReady`), so the 160 KB of English text
// is not in the entry chunk every start has to parse first (owner ledger: entry over its
// 190 KB budget).
const partials = import.meta.glob("./en/*.json", { eager: true, import: "default" }) as Record<string, Record<string, unknown>>;

// Merge every English partial into one flat namespace. A duplicate key across two
// partials is a bug: the second silently wins, so it is reported once in dev.
function mergedEnglish(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [file, tree] of Object.entries(partials)) {
    for (const [top, value] of Object.entries(tree)) {
      if (top in out && typeof out[top] === "object" && typeof value === "object" && value) {
        // Two partials contributing to the same top-level area (e.g. two files both
        // adding under "settings") merge one level deep; deeper collisions are reported.
        const dst = out[top] as Record<string, unknown>;
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (k in dst && import.meta.env.DEV) console.warn(`i18n: duplicate key ${top}.${k} (also in ${file})`);
          dst[k] = v;
        }
      } else {
        out[top] = value;
      }
    }
  }
  return out;
}
export const EN = mergedEnglish();
// Kept for a re-evaluated i18n module in the same page (the test runner's resetModules): it
// takes English from here at once instead of fetching this chunk again.
(globalThis as { __zkasEnglish?: Record<string, unknown> }).__zkasEnglish = EN;
