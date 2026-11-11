/** Procedural wood-tap SFX (no bundled audio assets). */

let ctx: AudioContext | null = null;
let unlocked = false;
let soundEnabled = true;

/** Persistable mute switch — kinds stay stable if assets are added later. */
export function setMoveSoundEnabled(enabled: boolean): void {
  soundEnabled = enabled;
}

export function isMoveSoundEnabled(): boolean {
  return soundEnabled;
}

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AC =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AC) return null;
  if (!ctx) ctx = new AC();
  return ctx;
}

/** Call from a user gesture so browsers allow AudioContext. */
export function unlockMoveSounds(): void {
  const c = getCtx();
  if (!c) return;
  void c.resume().then(() => {
    unlocked = true;
  });
}

function noiseBurst(
  c: AudioContext,
  when: number,
  duration: number,
  gain: number,
  filterHz: number,
): void {
  const len = Math.max(1, Math.floor(c.sampleRate * duration));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    const t = i / len;
    data[i] = (Math.random() * 2 - 1) * (1 - t) * (1 - t);
  }
  const src = c.createBufferSource();
  src.buffer = buf;
  const filter = c.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = filterHz;
  filter.Q.value = 0.9;
  const g = c.createGain();
  g.gain.setValueAtTime(gain, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + duration);
  src.connect(filter);
  filter.connect(g);
  g.connect(c.destination);
  src.start(when);
  src.stop(when + duration + 0.02);
}

function tone(
  c: AudioContext,
  when: number,
  freq: number,
  duration: number,
  gain: number,
  type: OscillatorType = "triangle",
): void {
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, when);
  g.gain.setValueAtTime(gain, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + duration);
  osc.connect(g);
  g.connect(c.destination);
  osc.start(when);
  osc.stop(when + duration + 0.02);
}

export type MoveSoundKind =
  | "move"
  | "capture"
  | "select"
  | "illegal"
  | "check"
  | "mate";

export function playMoveSound(kind: MoveSoundKind = "move"): void {
  if (!soundEnabled) return;
  const c = getCtx();
  if (!c) return;
  if (c.state === "suspended") {
    void c.resume();
  }
  if (!unlocked && c.state !== "running") {
    // Best-effort; unlockMoveSounds should have run on first click
    void c.resume();
  }
  const t = c.currentTime + 0.001;
  if (kind === "select") {
    tone(c, t, 520, 0.04, 0.03, "sine");
    noiseBurst(c, t, 0.03, 0.04, 1800);
    return;
  }
  if (kind === "illegal") {
    tone(c, t, 160, 0.09, 0.07, "square");
    tone(c, t + 0.05, 110, 0.1, 0.05, "sawtooth");
    noiseBurst(c, t, 0.06, 0.08, 400);
    return;
  }
  if (kind === "check") {
    tone(c, t, 660, 0.08, 0.07, "triangle");
    tone(c, t + 0.07, 880, 0.1, 0.06, "sine");
    noiseBurst(c, t, 0.05, 0.1, 1600);
    return;
  }
  if (kind === "mate") {
    noiseBurst(c, t, 0.12, 0.2, 700);
    tone(c, t, 220, 0.14, 0.1, "triangle");
    tone(c, t + 0.12, 330, 0.16, 0.09, "sine");
    tone(c, t + 0.28, 440, 0.22, 0.08, "triangle");
    return;
  }
  if (kind === "capture") {
    noiseBurst(c, t, 0.09, 0.22, 900);
    tone(c, t, 180, 0.08, 0.08, "triangle");
    tone(c, t + 0.02, 120, 0.1, 0.05, "sine");
    return;
  }
  // move — short wood tap
  noiseBurst(c, t, 0.055, 0.16, 1200);
  tone(c, t, 240, 0.05, 0.05, "triangle");
}
