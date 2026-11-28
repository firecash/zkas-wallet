// Short sound effects: a payment sent, a payment received. Synthesised with Web Audio, so
// there are no audio files to ship, nothing is fetched, and it works offline and under the
// page's CSP. On by default; Settings > Appearance turns them off (`sound_effects` = "0").
// A browser plays sound only after the page has had a user gesture: a send always is one,
// and an arrival before any tap simply stays silent.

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

function context(): AudioContext | null {
  if (ctx) return ctx;
  const Ctor = (globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
    ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    return null;
  }
  return ctx;
}

/// The notes of each effect: frequency (Hz), start (s), length (s). A rising pair for a
/// payment leaving, a brighter rising triad for one arriving.
export const SOUNDS: Record<SoundKind, [number, number, number][]> = {
  sent: [
    [659.25, 0, 0.11],
    [987.77, 0.09, 0.18],
  ],
  received: [
    [783.99, 0, 0.1],
    [1046.5, 0.08, 0.1],
    [1318.51, 0.16, 0.22],
  ],
};

/// Play one effect, quietly, unless the user turned sounds off. Never throws.
export function playSound(kind: SoundKind): void {
  if (!soundsOn()) return;
  const ac = context();
  if (!ac) return;
  try {
    if (ac.state === "suspended") void ac.resume().catch(() => undefined);
    const t0 = ac.currentTime + 0.01;
    for (const [freq, at, len] of SOUNDS[kind]) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      // Soft attack and an exponential tail: no click at either end.
      gain.gain.setValueAtTime(0.0001, t0 + at);
      gain.gain.exponentialRampToValueAtTime(0.12, t0 + at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(t0 + at);
      osc.stop(t0 + at + len + 0.02);
    }
  } catch {
    /* no sound is fine */
  }
}
