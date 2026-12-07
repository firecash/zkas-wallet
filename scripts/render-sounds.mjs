#!/usr/bin/env node
// Render the payment sounds (src/sounds.ts `voice`) to the WAV files the Android app plays
// natively: android/app/src/main/res/raw/zkas_sent.wav and zkas_coin.wav (the received sound,
// also the payment notification's). Same synthesis, rendered offline in Chromium, so the phone
// app and the web app make the same sound. Noise uses a fixed seed, so a render is repeatable.
//
//   PLAYWRIGHT=/path/to/playwright-core CHROMIUM=/path/to/chrome node scripts/render-sounds.mjs [--check]
//
// --check prints each sound's peak and RMS and writes nothing.
import { build } from "esbuild";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT || "playwright-core");
const check = process.argv.includes("--check");
const RATE = 44100;
const OUT = { sent: "zkas_sent.wav", received: "zkas_coin.wav" };

const bundle = await build({
  stdin: { contents: `import { voice, outputChain, DURATION } from "./src/sounds.ts"; window.__snd = { voice, outputChain, DURATION };`, resolveDir: ROOT, loader: "ts" },
  bundle: true,
  format: "iife",
  write: false,
  logLevel: "error",
});

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.setContent("<!doctype html><title>render</title>");
await page.addScriptTag({ content: bundle.outputFiles[0].text });
for (const kind of ["sent", "received"]) {
  const samples = await page.evaluate(async ({ kind, rate }) => {
    let seed = 0x2545f491;
    Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    const { voice, outputChain, DURATION } = window.__snd;
    const ac = new OfflineAudioContext(1, Math.ceil(rate * DURATION[kind]), rate);
    voice(ac, outputChain(ac, ac.destination), kind, 0.005);
    const buf = await ac.startRendering();
    const d = buf.getChannelData(0);
    // A 4 ms fade at the very end, so the file never ends on a step.
    const n = Math.floor(rate * 0.004);
    for (let i = 0; i < n; i++) d[d.length - 1 - i] *= i / n;
    return Array.from(d);
  }, { kind, rate: RATE });
  const peak = samples.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  const rms = Math.sqrt(samples.reduce((a, x) => a + x * x, 0) / samples.length);
  const db = (x) => (20 * Math.log10(x)).toFixed(1);
  console.log(`${kind}: ${(samples.length / RATE).toFixed(2)} s, peak ${db(peak)} dBFS, rms ${db(rms)} dBFS`);
  if (!check) writeFileSync(join(ROOT, "android/app/src/main/res/raw", OUT[kind]), wav(samples));
}
await browser.close();
