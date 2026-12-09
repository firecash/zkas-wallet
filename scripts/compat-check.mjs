#!/usr/bin/env node
// Compatibility gate for the built app (web dist = the desktop/Tauri frontend = the phone app's web
// assets): every .js/.mjs must run on Safari/WebKit 14 (macOS 10.15, older iPhones).
//
// rc34 shipped a regex lookbehind that WebKit before Safari 16.4 cannot compile, and the whole app
// stopped at start ("Invalid regular expression: invalid group specifier name"). The bundler had
// turned the /(?<!...)/ literal into new RegExp("(?<!...)"), so it parsed everywhere and failed only
// when the module ran. Three passes, so neither form gets through again:
//
//  1. syntax: each file through esbuild twice, --target=safari14 and --target=esnext. Any warning or
//     error fails, and so does any DIFFERENCE between the two outputs: esbuild silently lowers syntax
//     the target lacks (class static blocks, regex literals it cannot keep, ...), so a difference means
//     the shipped file holds syntax Safari 14 cannot run.
//  2. regexes: every regex literal and every literal argument of RegExp()/new RegExp() is checked for
//     features Safari 14 lacks: lookbehind (?<= (?<!  (16.4), the v flag (17), the d flag (15),
//     inline modifiers (?i:...) (not shipped). Any other string literal holding a lookbehind fails too.
//  3. runtime APIs newer than Safari 14: listed per file, each use marked guarded (typeof/optional
//     call/feature test nearby) or not. Report only, unless --strict-api: an API that throws can be
//     fine behind a guard, and the list says where to look.
//
// Usage: node scripts/compat-check.mjs [dir ...]      (default: dist)
//        node scripts/compat-check.mjs --strict-api dist
// Exit: 0 clean, 1 incompatible, 2 cannot run (no esbuild/acorn, no files).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(ROOT, "package.json"));
const args = process.argv.slice(2);
const strictApi = args.includes("--strict-api");
const dirs = args.filter((a) => !a.startsWith("--"));
if (!dirs.length) dirs.push(path.join(ROOT, "dist"));
const TARGET = "safari14";

let esbuild, acorn;
try { esbuild = require("esbuild"); acorn = require("acorn"); } catch (e) {
  console.error(`compat-check: needs esbuild and acorn from node_modules (${e.message})`); process.exit(2);
}

const files = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
  const p = path.join(d, e.name);
  if (e.isDirectory()) walk(p); else if (/\.m?js$/.test(e.name)) files.push(p);
} };
for (const d of dirs) { if (!fs.existsSync(d)) { console.error(`compat-check: no ${d}`); process.exit(2); } walk(d); }
if (!files.length) { console.error("compat-check: no .js files"); process.exit(2); }

const problems = [];
const LINT_ONLY = new Set(["duplicate-class-member"]);
const lintNotes = new Set();
const apiUses = [];
const short = (s) => s.replace(/\s+/g, " ").slice(0, 160);

// ---- pass 1: syntax ----
function firstDiff(a, b) {
  const la = a.split("\n"), lb = b.split("\n");
  for (let i = 0; i < Math.max(la.length, lb.length); i++) if (la[i] !== lb[i]) {
    let j = 0; const x = la[i] || "", y = lb[i] || "";
    while (j < x.length && x[j] === y[j]) j++;
    return `line ${i + 1}: safari14 "${short(x.slice(Math.max(0, j - 40), j + 80))}" vs esnext "${short(y.slice(Math.max(0, j - 40), j + 80))}"`;
  }
  return "";
}
for (const f of files) {
  const src = fs.readFileSync(f, "utf8");
  const rel = path.relative(process.cwd(), f);
  const out = {};
  for (const target of [TARGET, "esnext"]) {
    try {
      const r = esbuild.transformSync(src, { loader: "js", target, logLevel: "silent", legalComments: "inline", charset: "utf8" });
      out[target] = r.code;
      if (target === TARGET) for (const w of r.warnings) {
        // Lints about code that runs the same everywhere are not compatibility problems. The one seen:
        // wasm-bindgen's generated classes define toString twice (legal JS; the last one wins).
        if (LINT_ONLY.has(w.id)) { lintNotes.add(`${w.id}: ${w.text}`); continue; }
        problems.push(`${rel}: esbuild warning [${w.id || "?"}]: ${w.text}`);
      }
    } catch (e) {
      const errs = (e.errors || [{ text: e.message }]).map((x) => x.text + (x.location ? ` (line ${x.location.line}: ${short(x.location.lineText || "")})` : ""));
      problems.push(`${rel}: esbuild ${target} error: ${errs.join("; ")}`);
    }
  }
  if (out[TARGET] !== undefined && out.esnext !== undefined && out[TARGET] !== out.esnext)
    problems.push(`${rel}: holds syntax ${TARGET} lacks (esbuild had to lower it): ${firstDiff(out[TARGET], out.esnext)}`);
}

// ---- pass 2: regexes ----
const RX_BAD = [
  [/\(\?<[=!]/, "lookbehind (Safari 16.4+)"],
  [/\(\?[ims]*-?[ims]+:/, "inline modifiers (?i:...)"],
];
function checkRegex(rel, pattern, flags, kind) {
  for (const [re, what] of RX_BAD) if (re.test(pattern)) problems.push(`${rel}: ${kind} /${short(pattern)}/${flags}: ${what}`);
  if (/v/.test(flags)) problems.push(`${rel}: ${kind} /${short(pattern)}/${flags}: v flag (Safari 17+)`);
  if (/d/.test(flags)) problems.push(`${rel}: ${kind} /${short(pattern)}/${flags}: d flag (Safari 15+)`);
}
function visit(n, rel) {
  if (!n || typeof n.type !== "string") return;
  if (n.type === "Literal" && n.regex) checkRegex(rel, n.regex.pattern, n.regex.flags, "regex literal");
  else if ((n.type === "NewExpression" || n.type === "CallExpression") && n.callee.type === "Identifier" && n.callee.name === "RegExp") {
    const [p, fl] = n.arguments;
    const flags = fl && fl.type === "Literal" ? String(fl.value) : "";
    if (p && p.type === "Literal" && typeof p.value === "string") checkRegex(rel, p.value, flags, "RegExp()");
    else if (p && p.type === "TemplateLiteral" && p.expressions.length === 0) checkRegex(rel, p.quasis[0].value.cooked, flags, "RegExp(``)");
  } else if (n.type === "Literal" && typeof n.value === "string" && /\(\?<[=!]/.test(n.value))
    problems.push(`${rel}: string literal holding a lookbehind (built into a RegExp somewhere?): "${short(n.value)}"`);
  for (const k in n) {
    if (k === "start" || k === "end" || k === "loc") continue;
    const v = n[k];
    if (Array.isArray(v)) for (const c of v) visit(c, rel); else if (v && typeof v.type === "string") visit(v, rel);
  }
}
for (const f of files) {
  const src = fs.readFileSync(f, "utf8"); const rel = path.relative(process.cwd(), f);
  let ast = null;
  for (const sourceType of ["module", "script"]) {
    try { ast = acorn.parse(src, { ecmaVersion: "latest", sourceType, allowHashBang: true, allowReturnOutsideFunction: true }); break; } catch { /* next */ }
  }
  if (!ast) { problems.push(`${rel}: acorn cannot parse it`); continue; }
  visit(ast, rel);
}

// ---- pass 3: runtime APIs newer than Safari 14 ----
const APIS = [
  ["Array/String .at()", /\.at\((?:-?\d|[a-zA-Z_$])/g, "15.4"],
  ["structuredClone", /\bstructuredClone\(/g, "15.4"],
  ["Object.hasOwn", /\bObject\.hasOwn\(/g, "15.4"],
  ["crypto.randomUUID", /\.randomUUID\(/g, "15.4"],
  ["findLast/findLastIndex", /\.findLast(?:Index)?\(/g, "15.4"],
  ["toSorted/toReversed/toSpliced", /\.to(?:Sorted|Reversed|Spliced)\(/g, "16"],
  ["AbortSignal.timeout/any", /\bAbortSignal\.(?:timeout|any)\(/g, "16 / 17.4"],
  ["Intl.Segmenter", /\bIntl\.Segmenter\b/g, "14.1"],
  ["Intl.ListFormat/DisplayNames", /\bIntl\.(?:ListFormat|DisplayNames)\b/g, "14.1"],
  ["WeakRef/FinalizationRegistry", /\bnew (?:WeakRef|FinalizationRegistry)\(/g, "14.1"],
  ["Object.groupBy/Map.groupBy", /\b(?:Object|Map)\.groupBy\(/g, "17.4"],
  ["Promise.withResolvers", /\bPromise\.withResolvers\(/g, "17.4"],
  ["Array.fromAsync", /\bArray\.fromAsync\(/g, "16.4"],
  ["BroadcastChannel", /\bnew BroadcastChannel\(/g, "15.4"],
  ["navigator.locks (Web Locks)", /\bnavigator\.locks\b/g, "15.4"],
  ["requestIdleCallback", /\brequestIdleCallback\(/g, "never in Safari"],
  ["dialog showModal", /\.showModal\(/g, "15.4"],
  ["Error cause", /new Error\([^()]*,\s*\{\s*cause\b/g, "15 (ignored before: harmless)"],
];
for (const f of files) {
  const src = fs.readFileSync(f, "utf8"); const rel = path.relative(process.cwd(), f);
  for (const [name, re, since] of APIS) {
    re.lastIndex = 0; let m;
    while ((m = re.exec(src))) {
      const before = src.slice(Math.max(0, m.index - 160), m.index);
      const word = name.split(/[ /.(]/)[0];
      const guarded = /typeof[\s(]/.test(before) || /try\s*\{/.test(before.slice(-120)) || /\?\.\s*$/.test(before) || /\?\.\(\s*$/.test(src.slice(m.index, m.index + m[0].length + 2))
        || new RegExp(`["']${word.replace(/[^a-zA-Z]/g, "")}["']\\s+in\\s`).test(before) || /\bin\s+\w+\)\s*\?/.test(before);
      apiUses.push({ rel, name, since, guarded, at: short(src.slice(Math.max(0, m.index - 60), m.index + 60)) });
    }
  }
}

// ---- report ----
const byApi = new Map();
for (const u of apiUses) { const k = `${u.name} (Safari ${u.since})`; (byApi.get(k) || byApi.set(k, []).get(k)).push(u); }
console.log(`compat-check: ${files.length} files, target ${TARGET}`);
for (const n of lintNotes) console.log(`  note (lint, not compatibility): ${n}`);
if (byApi.size) {
  console.log("runtime APIs newer than Safari 14 (guarded = feature test nearby):");
  for (const [k, us] of byApi) {
    const ung = us.filter((u) => !u.guarded);
    console.log(`  ${k}: ${us.length} use(s), ${ung.length} without a visible guard`);
    for (const u of ung.slice(0, 8)) console.log(`      ${u.rel}: …${u.at}…`);
  }
}
const unguarded = apiUses.filter((u) => !u.guarded);
if (strictApi && unguarded.length) problems.push(`${unguarded.length} runtime API use(s) without a visible guard (--strict-api)`);
if (problems.length) {
  console.log(`\nINCOMPATIBLE with ${TARGET}: ${problems.length} problem(s)`);
  for (const p of problems.slice(0, 60)) console.log("  " + p);
  console.log("COMPAT_FAIL"); process.exit(1);
}
console.log("COMPAT_OK");
