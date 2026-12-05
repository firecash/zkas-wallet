import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// macOS and Windows file systems ignore case. Two paths that differ only in case are two
// files on the Linux build box and ONE file on a Mac: rc32's src/voteActivity.ts next to
// src/VoteActivity.tsx built everywhere we build from Linux, and failed the macOS release
// (tsc TS1149, the import of the component resolved to the logic module).
const ROOT = process.cwd();
const SKIP = new Set(["node_modules", ".git", "dist", "target", ".engine-bindings", "build", "gen"]);

function walk(dir: string, out: string[]): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    out.push(relative(ROOT, p));
    if (e.isDirectory()) walk(p, out);
  }
  return out;
}

// Two checks: plain paths (a.txt / A.txt), and module names, the path without its extension,
// which is what an import names: `./VoteActivity` matched both src/VoteActivity.tsx and
// src/voteActivity.ts, whose full paths do not collide because the extensions differ.
const MODULE = /\.(?:[cm]?[jt]sx?|d\.ts)$/;

function clashes(keyOf: (p: string) => string | null): string[] {
  const seen = new Map<string, string>();
  const out: string[] = [];
  for (const p of walk(ROOT, [])) {
    const name = keyOf(p);
    if (name === null) continue;
    const prev = seen.get(name.toLowerCase());
    if (prev !== undefined && prev !== name) out.push(`${prev} <-> ${name}`);
    else seen.set(name.toLowerCase(), name);
  }
  return out;
}

describe("repository paths", () => {
  it("has no two paths that differ only in letter case", () => {
    expect(clashes((p) => p)).toEqual([]);
  });

  it("has no two modules whose import names differ only in letter case", () => {
    expect(clashes((p) => (MODULE.test(p) ? p.replace(MODULE, "") : null))).toEqual([]);
  });
});
