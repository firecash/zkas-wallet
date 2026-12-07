// Sound effects: a payment sent, a payment received. On by default; Settings > Appearance turns
// them off (`sound_effects` = "0"). Nothing is fetched: the sounds are synthesised here, and the
// Android app plays the same two sounds rendered to res/raw (scripts/render-sounds.mjs).
//
// Where each platform plays them, and why:
//
// * Android app: natively (PaySoundPlugin.java), on the NOTIFICATION stream. Web Audio in the
//   WebView plays on the MEDIA stream, so with media volume down (most phones, most of the time:
//   it is a separate slider from ringer and notifications) the effects were inaudible, and they
//   played through silent mode. The native player is silent when the phone is on silent,
//   vibrate or Do Not Disturb, and follows the notification volume like the app's own payment
//   notification does.
// * iPhone app and Safari: Web Audio with the page's audio session set to "ambient", which is
//   what the ring/silent switch mutes and what mixes with (rather than stops) the user's music.
// * Browsers and the desktop app: Web Audio.
//
// A browser lets a page make sound only after a user gesture, and some (Safari, iOS) only from
// inside one. `unlockAudio` arms the audio context on the gestures that count as activation
// (pointerup, touchend, click, keydown; NOT pointerdown from a finger, which Chrome and Safari do
// not count), and arms again whenever the context is interrupted (iOS after a call or the app
// coming back). A sound asked for while the context cannot run waits a few seconds for it.

import { Capacitor, registerPlugin } from "@capacitor/core";

const KEY = "sound_effects";

export type SoundKind = "sent" | "received";

export function soundsOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function setSoundsOn(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "0");
  } catch {
    /* private mode: the default stands */
  }
}

// ---- The sounds ---------------------------------------------------------------------------

/// One oscillator: frequency (Hz), level (0-1), ring time (s), waveform.
type Partial = [number, number, number, OscillatorType];
/// A strike: when it starts (s) and its partials.
interface Strike {
  at: number;
  partials: Partial[];
}

/// A struck bar: the fundamental, a copy four cents above it (the slow beat between the two is
/// the shimmer of real metal), the octave, and the inharmonic partials a bar has at about 2.76x
/// and 5.4x, each dying away faster than the one below it. That reads as a coin, not a beep.
const bell = (at: number, f: number, level: number, ring: number): Strike => ({
  at,
  partials: [
    [f, 0.5 * level, ring, "sine"],
    [f * 1.0023, 0.16 * level, ring * 0.8, "sine"],
    [f * 2, 0.07 * level, ring * 0.35, "sine"],
    [f * 2.76, 0.1 * level, ring * 0.3, "sine"],
    [f * 5.4, 0.035 * level, ring * 0.12, "sine"],
  ],
});

/// A soft mallet: a round fundamental with a short bright knock at four times it.
const mallet = (at: number, f: number, level: number, ring: number): Strike => ({
  at,
  partials: [
    [f, 0.55 * level, ring, "sine"],
    [f * 2, 0.06 * level, ring * 0.4, "sine"],
    [f * 4, 0.08 * level, 0.05, "sine"],
  ],
});

/// The tones of each effect.
/// Sent: air rising (see `air`) that lands on a soft strummed fifth, A5 then E6. About 0.6 s.
/// Received: two bright coin strikes a fifth apart, E6 then B6, the second longer. About 1 s.
/// Distinct by shape (a breath and a chord vs. two bells), both in the 0.9-2 kHz band a phone
/// speaker reproduces well.
export const SOUNDS: Record<SoundKind, Strike[]> = {
  sent: [mallet(0.16, 880, 0.9, 0.36), mallet(0.19, 1318.51, 0.7, 0.44)],
  received: [bell(0, 1318.51, 0.85, 0.62), bell(0.085, 1975.53, 1, 1.0)],
};

/// Overall level. With the limiter below, the loudest moment of either effect sits near -3 dBFS
/// (measured from the offline render, scripts/render-sounds.mjs): as loud as a notification
/// sound, never clipping. The first version peaked near -22 dBFS on the sent effect.
const LEVEL = 0.62;

function noiseBuffer(ac: BaseAudioContext, secs: number): AudioBuffer | null {
  if (!ac.createBuffer) return null;
  const len = Math.max(1, Math.floor(ac.sampleRate * secs));
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}

/// Band-passed noise: `sweep` from one centre frequency to another over its length.
function air(ac: BaseAudioContext, dest: AudioNode, t0: number, secs: number, from: number, to: number, peak: number, q: number): void {
  if (!ac.createBiquadFilter) return;
  const buf = noiseBuffer(ac, secs + 0.02);
  if (!buf) return;
  const src = ac.createBufferSource();
  src.buffer = buf;
  const bp = ac.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = q;
  bp.frequency.setValueAtTime(from, t0);
  bp.frequency.exponentialRampToValueAtTime(to, t0 + secs);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + secs * 0.55);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + secs);
  src.connect(bp);
  bp.connect(g);
  g.connect(dest);
  src.start(t0);
  src.stop(t0 + secs + 0.02);
}

/// The limiter every effect goes through: overlapping strikes never clip. Returns its input.
export function outputChain(ac: BaseAudioContext, dest: AudioNode): AudioNode {
  try {
    const comp = ac.createDynamicsCompressor?.();
    if (!comp) return dest;
    comp.threshold.value = -9;
    comp.knee.value = 4;
    comp.ratio.value = 10;
    comp.attack.value = 0.002;
    comp.release.value = 0.12;
    comp.connect(dest);
    return comp;
  } catch {
    return dest;
  }
}

/// Schedule one effect into `dest`, starting at `t0` (context time). Shared by live playback and
/// the offline render that produces the Android app's sound files, so both are the same sound.
export function voice(ac: BaseAudioContext, dest: AudioNode, kind: SoundKind, t0: number): void {
  if (kind === "sent") {
    // The breath of a payment leaving: rising, under the chord it lands on.
    air(ac, dest, t0, 0.26, 420, 3800, 0.16 * LEVEL * 2, 0.9);
  } else {
    // The glint at each strike: a few milliseconds of very high noise, the edge of a coin.
    for (const { at } of SOUNDS.received) air(ac, dest, t0 + at, 0.018, 9000, 7000, 0.05 * LEVEL * 2, 2.5);
  }
  for (const { at, partials } of SOUNDS[kind]) {
    for (const [freq, level, decay, type] of partials) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      const start = t0 + at;
      // Fast attack, exponential tail: struck, not switched on, and no click at either end.
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, LEVEL * level), start + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + decay);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(start);
      osc.stop(start + decay + 0.03);
    }
  }
}

/// Length of each effect in seconds, tails included (for the offline render).
export const DURATION: Record<SoundKind, number> = { sent: 0.7, received: 1.15 };

// ---- Android: the native player -----------------------------------------------------------

interface PaySoundPlugin {
  play(opts: { kind: SoundKind }): Promise<{ played: boolean; reason?: string }>;
}
const Native = registerPlugin<PaySoundPlugin>("PaySound");

/// True in the Android app with the native player built in. A web bundle running in an older
/// shell without it falls back to Web Audio.
function nativePlayer(): boolean {
  try {
    return Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("PaySound");
  } catch {
    return false;
  }
}

// ---- Web Audio ----------------------------------------------------------------------------

let ctx: AudioContext | null = null;
let out: AudioNode | null = null;
/// A sound asked for while the context could not run, played if it starts within PENDING_MS.
let pending: { kind: SoundKind; at: number } | null = null;
const PENDING_MS = 8_000;

/// iOS / Safari 17+: the "ambient" session is muted by the silent switch and mixes with the
/// user's music instead of stopping it. Other engines have no audioSession and skip this.
function ambientSession(): void {
  try {
    const s = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (s && s.type !== "ambient") s.type = "ambient";
  } catch {
    /* not settable here */
  }
}

function context(): AudioContext | null {
  if (ctx) return ctx;
  const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) return null;
  ambientSession();
  try {
    ctx = new Ctor();
  } catch {
    return null;
  }
  out = outputChain(ctx, ctx.destination);
  const onState = () => stateChanged();
  try {
    if (ctx.addEventListener) ctx.addEventListener("statechange", onState);
    else (ctx as unknown as { onstatechange: () => void }).onstatechange = onState;
  } catch {
    /* the resume() promise below covers it */
  }
  return ctx;
}

function stateChanged(): void {
  const ac = ctx;
  if (!ac) return;
  if (ac.state === "running") {
    disarm();
    const p = pending;
    pending = null;
    if (p && Date.now() - p.at < PENDING_MS) render(ac, p.kind);
  } else {
    // Suspended or (iOS) interrupted: the next gesture starts it again.
    arm();
  }
}

function render(ac: AudioContext, kind: SoundKind): void {
  try {
    voice(ac, out ?? ac.destination, kind, ac.currentTime + 0.02);
  } catch {
    /* no sound is fine */
  }
}

function resume(ac: AudioContext): void {
  try {
    void ac.resume().then(stateChanged, () => undefined);
  } catch {
    /* the next gesture tries again */
  }
}

/// iOS opens the audio output only for a sound STARTED inside the gesture: one silent sample.
function prime(ac: AudioContext): void {
  try {
    const b = ac.createBuffer?.(1, 1, 22050);
    if (!b) return;
    const s = ac.createBufferSource();
    s.buffer = b;
    s.connect(ac.destination);
    s.start(0);
  } catch {
    /* nothing to prime */
  }
}

// pointerdown from a finger is NOT a user activation in Chrome or Safari; these are.
const GESTURES = ["pointerup", "touchend", "click", "keydown"] as const;
let armed = false;

function onGesture(): void {
  if (!soundsOn()) return;
  const ac = context();
  if (!ac) return disarm();
  if (ac.state !== "running") {
    resume(ac);
    prime(ac);
  }
  if (ac.state === "running") disarm();
}

function arm(): void {
  if (armed || typeof document === "undefined") return;
  armed = true;
  for (const g of GESTURES) document.addEventListener(g, onGesture, { capture: true, passive: true });
}

function disarm(): void {
  if (!armed || typeof document === "undefined") return;
  armed = false;
  for (const g of GESTURES) document.removeEventListener(g, onGesture, { capture: true });
}

function onVisible(): void {
  if (typeof document === "undefined" || document.hidden || !ctx) return;
  // Back from the background: where the engine allows it the context simply runs again;
  // where it needs a gesture (iOS after an interruption), the next tap does it.
  if (ctx.state !== "running") {
    resume(ctx);
    arm();
  }
}

/// Arm audio for the page (call once at mount). Returns the cleanup.
export function unlockAudio(): () => void {
  if (typeof document === "undefined" || nativePlayer()) return () => {};
  arm();
  document.addEventListener("visibilitychange", onVisible);
  // Building the AudioContext and its limiter took ~50 ms inside the FIRST tap on a mid phone.
  // Built while the page is idle instead, it waits suspended (no output) and the first gesture
  // only resumes it. Not built at all while sound effects are off.
  if (soundsOn()) {
    const idle = (globalThis as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (idle) idle(() => void context(), { timeout: 5_000 });
  }
  return () => {
    disarm();
    document.removeEventListener("visibilitychange", onVisible);
  };
}

function playWeb(kind: SoundKind): void {
  const ac = context();
  if (!ac) return;
  if (ac.state === "running") return render(ac, kind);
  // Not running yet: started now where the engine allows it (Android WebView, Chrome after the
  // first tap), else by the next gesture if it comes within a few seconds.
  pending = { kind, at: Date.now() };
  arm();
  resume(ac);
}

/// Play one effect, unless the user turned sounds off. Never throws.
export function playSound(kind: SoundKind): void {
  if (!soundsOn()) return;
  try {
    if (nativePlayer()) {
      void Native.play({ kind }).catch(() => playWeb(kind));
      return;
    }
    playWeb(kind);
  } catch {
    /* no sound is fine */
  }
}
