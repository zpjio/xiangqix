let sharedAudioCtx: AudioContext | null = null;
let unlockListenersBound = false;

function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedAudioCtx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

/** Resume the shared AudioContext; required after browser / WKWebView autoplay gates. */
export function unlockAudioContext(): void {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }
}

/** Bind one-shot unlock on first user gesture (Tauri webview often starts suspended). */
export function bindAudioUnlockOnGesture(): () => void {
  if (typeof window === 'undefined' || unlockListenersBound) {
    return () => {};
  }
  unlockListenersBound = true;
  const detach = () => {
    window.removeEventListener('pointerdown', unlock, { capture: true });
    window.removeEventListener('keydown', unlock, { capture: true });
    unlockListenersBound = false;
  };
  const unlock = () => {
    const ctx = getOrCreateAudioContext();
    if (!ctx) {
      detach();
      return;
    }
    if (ctx.state === 'running') {
      detach();
      return;
    }
    void ctx
      .resume()
      .then(() => {
        if (ctx.state === 'running') detach();
      })
      .catch(() => {});
  };
  window.addEventListener('pointerdown', unlock, { capture: true });
  window.addEventListener('keydown', unlock, { capture: true });
  return detach;
}

function withRunningAudioContext(play: (ctx: AudioContext) => void): void {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return;
  if (ctx.state === 'running') {
    play(ctx);
    return;
  }
  void ctx
    .resume()
    .then(() => {
      if (ctx.state === 'running') play(ctx);
    })
    .catch(() => {});
}

export function playWoodClackSound(
  isCapture = false,
  row = 4.5,
  col = 4,
  soundEnabled = true,
): void {
  if (!soundEnabled) return;
  withRunningAudioContext((ctx) => {
    try {
      const now = ctx.currentTime;
      const distFromCenter = Math.hypot(row - 4.5, col - 4);
      const normDist = Math.min(1, distFromCenter / 6.02);
      const baseFreq = Math.round(135 + normDist * 75);
      const decaySec = Number((0.105 - normDist * 0.042).toFixed(3));
      const triggerWoodStrike = (
        startTime: number,
        freq: number,
        duration: number,
        gainPeak: number,
      ) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, startTime);
        osc.frequency.exponentialRampToValueAtTime(
          Math.max(38, freq * 0.36),
          startTime + duration,
        );
        gain.gain.setValueAtTime(0.001, startTime);
        gain.gain.linearRampToValueAtTime(gainPeak, startTime + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.0008, startTime + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(startTime);
        osc.stop(startTime + duration + 0.01);
      };
      if (isCapture) {
        triggerWoodStrike(now, baseFreq * 1.48, 0.048, 0.24);
        triggerWoodStrike(now + 0.018, baseFreq, decaySec, 0.34);
      } else {
        triggerWoodStrike(now, baseFreq, decaySec, 0.26);
      }
    } catch {
      /* ignore audio context errors */
    }
  });
}

export function playInvalidWarningSound(soundEnabled = true): void {
  if (!soundEnabled) return;
  withRunningAudioContext((ctx) => {
    try {
      const now = ctx.currentTime;
      [0, 0.075].forEach((offset, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(idx === 0 ? 108 : 88, now + offset);
        osc.frequency.exponentialRampToValueAtTime(52, now + offset + 0.055);
        gain.gain.setValueAtTime(0.001, now + offset);
        gain.gain.linearRampToValueAtTime(0.14, now + offset + 0.005);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + offset + 0.06);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.07);
      });
    } catch {
      /* ignore */
    }
  });
}

export function playCheckChimeSound(soundEnabled = true): void {
  if (!soundEnabled) return;
  withRunningAudioContext((ctx) => {
    try {
      const start = ctx.currentTime + 0.025;
      const strikeChime = (t: number, baseHz: number, dur: number, peak: number) => {
        const partials = [
          { ratio: 1, amp: peak, type: 'sine' as OscillatorType, dec: dur },
          { ratio: 2, amp: peak * 0.34, type: 'triangle' as OscillatorType, dec: dur * 0.72 },
          { ratio: 2.98, amp: peak * 0.16, type: 'sine' as OscillatorType, dec: dur * 0.42 },
        ];
        for (const p of partials) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = p.type;
          osc.frequency.setValueAtTime(baseHz * p.ratio, t);
          gain.gain.setValueAtTime(0.0008, t);
          gain.gain.linearRampToValueAtTime(p.amp, t + 0.006);
          gain.gain.exponentialRampToValueAtTime(0.0006, t + p.dec);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(t);
          osc.stop(t + p.dec + 0.02);
        }
      };
      strikeChime(start, 587.33, 0.36, 0.16);
      strikeChime(start + 0.09, 880, 0.46, 0.14);
    } catch {
      /* ignore */
    }
  });
}

export function playCheckmateGongSound(soundEnabled = true): void {
  if (!soundEnabled) return;
  withRunningAudioContext((ctx) => {
    try {
      const start = ctx.currentTime + 0.035;
      const gongPartials = [
        { freq: 116, endFreq: 109, dur: 1.35, gain: 0.24, type: 'triangle' as OscillatorType },
        { freq: 174, endFreq: 171, dur: 1.12, gain: 0.14, type: 'sine' as OscillatorType },
        { freq: 242, endFreq: 238, dur: 0.92, gain: 0.11, type: 'sine' as OscillatorType },
        { freq: 356, endFreq: 350, dur: 0.65, gain: 0.07, type: 'triangle' as OscillatorType },
      ];
      for (const gp of gongPartials) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = gp.type;
        osc.frequency.setValueAtTime(gp.freq, start);
        osc.frequency.exponentialRampToValueAtTime(gp.endFreq, start + gp.dur);
        g.gain.setValueAtTime(0.001, start);
        g.gain.linearRampToValueAtTime(gp.gain, start + 0.018);
        g.gain.exponentialRampToValueAtTime(0.0006, start + gp.dur);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + gp.dur + 0.03);
      }
    } catch {
      /* ignore */
    }
  });
}

// 棋钟最后 10 秒逐秒低时提醒叩击音（最后 3 秒音高略微上扬提示读秒）
export function playClockWarningTickSound(
  remainingSeconds: number,
  soundEnabled = true,
): void {
  if (!soundEnabled) return;
  withRunningAudioContext((ctx) => {
    try {
      const now = ctx.currentTime;
      const isUrgent = remainingSeconds <= 3;
      const baseHz = isUrgent ? 1040 : 780;

      const triggerPulse = (t: number, freq: number, peakGain: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t);
        osc.frequency.exponentialRampToValueAtTime(freq * 0.62, t + 0.042);

        gain.gain.setValueAtTime(0.0008, t);
        gain.gain.linearRampToValueAtTime(peakGain, t + 0.003);
        gain.gain.exponentialRampToValueAtTime(0.0005, t + 0.048);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.055);
      };

      triggerPulse(now, baseHz, isUrgent ? 0.14 : 0.1);
      if (isUrgent) {
        triggerPulse(now + 0.055, baseHz * 1.18, 0.08);
      }
    } catch {
      // Ignore audio context errors
    }
  });
}
