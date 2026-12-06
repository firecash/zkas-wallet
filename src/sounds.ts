// Sound effects: a payment sent, a payment received. Synthesised with Web Audio, so there are no
// audio files to ship, nothing is fetched, and it works offline and under the page's CSP. On by
// default; Settings > Appearance turns them off (`sound_effects` = "0").
//
// A browser plays sound only once the page has had a user gesture. `unlockAudio` arms the audio
// context on the first tap or key, so a payment that ARRIVES later, while nobody is touching the
// page, is still heard. Before any gesture at all it simply stays silent.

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

let ctx: AudioContext | null = null;
let out: AudioNode | null = null;

function context(): AudioContext | null {
  if (ctx) return ctx;
  const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    return null;
  }
  // A limiter in front of the speakers: overlapping strikes never clip.
  try {
    const comp = ctx.createDynamicsCompressor?.();
    if (comp) {
      comp.threshold.value = -14;
      comp.ratio.value = 8;
      comp.connect(ctx.destination);
      out = comp;
    }
  } catch {
    out = null;
  }
  return ctx;
}

/// Arm audio on the first user gesture (call once at mount). Returns the cleanup.
export function unlockAudio(): () => void {
  if (typeof document === "undefined") return () => {};
  const arm = () => {
    if (!soundsOn()) return;
    const ac = context();
    if (!ac) return;
    try {
      if (ac.state === "suspended") void ac.resume().catch(() => undefined);
      // iOS opens the output only for a sound started inside the gesture: one silent sample.
      const b = ac.createBuffer?.(1, 1, 22050);
      if (b) {
        const s = ac.createBufferSource();
        s.buffer = b;
        s.connect(ac.destination);
        s.start(0);
      }
    } catch {
      /* the next gesture tries again */
    }
    if (ac.state === "running") done();
  };
  const done = () => {
    document.removeEventListener("pointerdown", arm, true);
    document.removeEventListener("keydown", arm, true);
  };
  document.addEventListener("pointerdown", arm, true);
  document.addEventListener("keydown", arm, true);
  // Building the AudioContext and its limiter took ~50 ms inside the FIRST tap on a mid phone.
  // Built while the page is idle instead, it waits suspended (no output, no audio focus) and the
  // first gesture only resumes it. Not built at all while sound effects are off.
  if (soundsOn()) {
    const idle = (globalThis as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (idle) idle(() => void context(), { timeout: 5_000 });
  }
  return done;
}

/// One partial of a strike: frequency (Hz), level (0-1), decay time (s), waveform.
type Partial = [number, number, number, OscillatorType];
/// A strike: when it starts (s) and its partials.
interface Strike {
  at: number;
  partials: Partial[];
}

// Bell-like strikes: a fundamental plus the inharmonic partials a struck metal bar has (about
// 2.76x and 5.4x), each dying away faster than the one below it. That is what reads as "a coin"
// rather than "a beep".
const bell = (at: number, f: number, level = 1): Strike => ({
  at,
  partials: [
    [f, 0.55 * level, 0.9, "sine"],
    [f * 2.76, 0.22 * level, 0.42, "sine"],
    [f * 5.4, 0.1 * level, 0.18, "sine"],
  ],
});

/// The strikes of each effect. Sent: two soft rising tones over a short whoosh (see `whoosh`).
/// Received: a bright two-strike coin chime, the second strike higher and longer.
export const SOUNDS: Record<SoundKind, Strike[]> = {
  sent: [
    { at: 0.05, partials: [[587.33, 0.35, 0.22, "triangle"]] },
    { at: 0.14, partials: [[880, 0.35, 0.4, "triangle"], [1760, 0.06, 0.25, "sine"]] },
  ],
  received: [bell(0, 1318.51, 0.8), bell(0.11, 1975.53, 1)],
};

/// The air of a payment leaving: band-passed noise sweeping upwards, under the sent tones.
function whoosh(ac: AudioContext, dest: AudioNode, t0: number): void {
  if (!ac.createBuffer || !ac.createBiquadFilter) return;
  const len = Math.floor(ac.sampleRate * 0.32);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  const src = ac.createBufferSource();
  src.buffer = buf;
  const bp = ac.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = 1.4;
  bp.frequency.setValueAtTime(500, t0);
  bp.frequency.exponentialRampToValueAtTime(4200, t0 + 0.3);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(0.09, t0 + 0.08);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.32);
  src.connect(bp);
  bp.connect(g);
  g.connect(dest);
  src.start(t0);
  src.stop(t0 + 0.34);
}

/// Play one effect, quietly, unless the user turned sounds off. Never throws.
export function playSound(kind: SoundKind): void {
  if (!soundsOn()) return;
  const ac = context();
  if (!ac) return;
  try {
    if (ac.state === "suspended") void ac.resume().catch(() => undefined);
    const dest = out ?? ac.destination;
    const t0 = ac.currentTime + 0.01;
    if (kind === "sent") whoosh(ac, dest, t0);
    for (const { at, partials } of SOUNDS[kind]) {
      for (const [freq, level, decay, type] of partials) {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        const start = t0 + at;
        // Fast attack, exponential tail: struck, not switched on, and no click at either end.
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.22 * level), start + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + decay);
        osc.connect(gain);
        gain.connect(dest);
        osc.start(start);
        osc.stop(start + decay + 0.03);
      }
    }
  } catch {
    /* no sound is fine */
  }
}
