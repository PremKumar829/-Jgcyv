let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let noiseBuffer: AudioBuffer | null = null;
let muted = false;
let lastClackTime = 0;
let lastRailTime = 0;

interface TgHaptic {
  impactOccurred?: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
  notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
}

function getTgHaptic(): TgHaptic | null {
  if (typeof window === 'undefined') return null;
  const h = (window as unknown as { Telegram?: { WebApp?: { HapticFeedback?: TgHaptic } } })
    .Telegram?.WebApp?.HapticFeedback;
  return h || null;
}

function triggerHaptic(style: 'light' | 'medium' | 'heavy' | 'success' | 'error') {
  if (muted || typeof window === 'undefined') return;
  try {
    const tg = getTgHaptic();
    if (tg) {
      if (style === 'success' || style === 'error') {
        tg.notificationOccurred?.(style);
      } else {
        tg.impactOccurred?.(style);
      }
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      const ms = style === 'light' ? 8 : style === 'medium' ? 16 : style === 'heavy' ? 28 : 35;
      navigator.vibrate(ms);
    }
  } catch {
    // Haptics optional
  }
}

function getCtx(): AudioContext | null {
  if (muted || typeof window === 'undefined') return null;
  if (!audioCtx) {
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return null;
    audioCtx = new AudioCtor();

    // Soft master compressor/limiter so overlapping hits sound warm & never clip
    const comp = audioCtx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 14;
    comp.ratio.value = 4;
    comp.attack.value = 0.003;
    comp.release.value = 0.12;

    masterGain = audioCtx.createGain();
    masterGain.gain.value = 0.92;
    masterGain.connect(comp);
    comp.connect(audioCtx.destination);
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) {
    return noiseBuffer;
  }
  const length = Math.floor(ctx.sampleRate * 0.35);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  // Warm pink-tinted white noise
  let b0 = 0;
  let b1 = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99 * b0 + white * 0.05;
    b1 = 0.95 * b1 + white * 0.15;
    data[i] = Math.max(-1, Math.min(1, white * 0.65 + b0 + b1));
  }
  noiseBuffer = buffer;
  return buffer;
}

// Unlock audio cleanly on first touch/click inside mobile browsers & Telegram WebView
if (typeof window !== 'undefined') {
  const unlock = () => {
    const ctx = getCtx();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    window.removeEventListener('pointerdown', unlock, true);
    window.removeEventListener('touchstart', unlock, true);
  };
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('touchstart', unlock, true);
}

export function setSoundEnabled(enabled: boolean) {
  muted = !enabled;
}

/**
 * Filtered noise burst for crisp wooden/plastic physical transients
 */
function playNoiseBurst(
  ctx: AudioContext,
  when: number,
  duration: number,
  freq: number,
  q: number,
  volume: number,
  filterType: BiquadFilterType = 'bandpass',
) {
  if (!masterGain) return;
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);

  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.setValueAtTime(freq, when);
  filter.Q.setValueAtTime(q, when);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.linearRampToValueAtTime(volume, when + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);

  src.connect(filter);
  filter.connect(gain);
  gain.connect(masterGain);

  const offset = Math.random() * 0.2;
  src.start(when, offset, duration + 0.01);
  src.stop(when + duration + 0.015);
}

/**
 * Warm resonant oscillator voice (fundamental + subtle decay)
 */
function playResonantTone(
  ctx: AudioContext,
  when: number,
  freq: number,
  duration: number,
  type: OscillatorType,
  volume: number,
  endFreq?: number,
) {
  if (!masterGain) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, when);
  if (endFreq !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), when + duration);
  }
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.linearRampToValueAtTime(volume, when + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);

  osc.connect(gain);
  gain.connect(masterGain);
  osc.start(when);
  osc.stop(when + duration + 0.015);
}

/**
 * Realistic wooden pawn tap / marimba knock
 */
function playWoodTap(ctx: AudioContext, when: number, pitch = 420, volume = 0.14) {
  playNoiseBurst(ctx, when, 0.032, pitch * 2.4, 2.2, volume * 0.55);
  playResonantTone(ctx, when, pitch, 0.085, 'triangle', volume * 0.75, pitch * 0.62);
  playResonantTone(ctx, when, pitch * 1.98, 0.04, 'sine', volume * 0.28, pitch * 1.55);
}

/**
 * Warm marimba chime note (for home entry, ladders, victory)
 */
function playMarimba(ctx: AudioContext, when: number, freq: number, duration = 0.28, volume = 0.14) {
  playResonantTone(ctx, when, freq, duration, 'sine', volume);
  playResonantTone(ctx, when, freq * 2, duration * 0.45, 'triangle', volume * 0.22);
  playNoiseBurst(ctx, when, 0.018, Math.min(3600, freq * 3.5), 3.0, volume * 0.22);
}

export const gameSound = {
  /**
   * Realistic plastic die shaking & tumbling onto a wooden board
   */
  diceRoll() {
    const ctx = getCtx();
    if (!ctx) return;
    triggerHaptic('light');
    const now = ctx.currentTime;
    // Accelerating/decelerating multi-bounce rattle pattern
    const offsets = [0, 0.055, 0.105, 0.165, 0.23, 0.305, 0.39];
    offsets.forEach((dt, i) => {
      const intensity = 1 - i * 0.1;
      const baseFreq = 900 + Math.random() * 650;
      playNoiseBurst(ctx, now + dt, 0.028, baseFreq, 2.6, 0.11 * intensity);
      playResonantTone(ctx, now + dt, 240 + Math.random() * 140, 0.038, 'triangle', 0.065 * intensity, 120);
    });
    // Final soft wooden settle thud
    playNoiseBurst(ctx, now + 0.44, 0.055, 520, 1.4, 0.13);
    playResonantTone(ctx, now + 0.44, 155, 0.09, 'sine', 0.11, 78);
  },

  /**
   * Single crisp wooden pawn hop (pass stepIndex for rising musical hops!)
   */
  step(stepIndex = 0) {
    const ctx = getCtx();
    if (!ctx) return;
    const pitch = 390 + Math.min(stepIndex, 8) * 34 + (Math.random() - 0.5) * 18;
    playWoodTap(ctx, ctx.currentTime, pitch, 0.12);
    if (stepIndex === 0) triggerHaptic('light');
  },

  /**
   * Sparkling 2-note chord when rolling a 6 bonus turn
   */
  sixBonus() {
    const ctx = getCtx();
    if (!ctx) return;
    triggerHaptic('medium');
    const now = ctx.currentTime;
    playMarimba(ctx, now, 587.33, 0.24, 0.12);
    playMarimba(ctx, now + 0.075, 880, 0.32, 0.13);
  },

  /**
   * Celebratory warm chime when a Ludo token reaches Home
   */
  homeEntry() {
    const ctx = getCtx();
    if (!ctx) return;
    triggerHaptic('success');
    const now = ctx.currentTime;
    playMarimba(ctx, now, 523.25, 0.24, 0.13);
    playMarimba(ctx, now + 0.08, 659.25, 0.26, 0.13);
    playMarimba(ctx, now + 0.16, 1046.5, 0.42, 0.15);
  },

  /**
   * Juicy capture knock + descending whistle-slide + triumph snap
   */
  capture() {
    const ctx = getCtx();
    if (!ctx) return;
    triggerHaptic('heavy');
    const now = ctx.currentTime;
    // Hard wooden knock
    playNoiseBurst(ctx, now, 0.06, 780, 1.5, 0.22);
    playResonantTone(ctx, now, 210, 0.11, 'triangle', 0.16, 75);
    // Comic knockback slide
    playResonantTone(ctx, now + 0.07, 740, 0.22, 'sine', 0.09, 210);
    // Reward ping
    playMarimba(ctx, now + 0.19, 880, 0.22, 0.1);
  },

  /**
   * Punchy Carrom striker flick scaled by shot power (0..1)
   */
  carromHit(power = 0.6) {
    const ctx = getCtx();
    if (!ctx) return;
    const p = Math.max(0.15, Math.min(1, power));
    triggerHaptic(p > 0.68 ? 'medium' : 'light');
    const now = ctx.currentTime;
    // Finger flick snap
    playNoiseBurst(ctx, now, 0.03, 1800 + p * 900, 1.9, 0.09 + p * 0.1);
    // Solid striker wooden body thump
    playResonantTone(ctx, now, 175 + p * 110, 0.095, 'triangle', 0.08 + p * 0.12, 72);
    playResonantTone(ctx, now, 620 + p * 260, 0.04, 'sine', 0.04 + p * 0.05, 290);
  },

  /**
   * Authentic sharp wooden coin-to-coin collision clack (rate-limited for clarity)
   */
  carromClack(intensity = 0.5) {
    const ctx = getCtx();
    if (!ctx) return;
    const nowMs = performance.now();
    if (nowMs - lastClackTime < 22) return;
    lastClackTime = nowMs;

    const p = Math.max(0.08, Math.min(1, intensity));
    if (p > 0.55) triggerHaptic('light');
    const now = ctx.currentTime;
    const tone = 1150 + Math.random() * 480 + p * 360;
    playNoiseBurst(ctx, now, 0.018, tone * 1.4, 3.2, 0.045 + p * 0.12);
    playResonantTone(ctx, now, tone * 0.48, 0.038, 'sine', 0.035 + p * 0.09, tone * 0.28);
  },

  /**
   * Hollow teakwood carrom frame rebound thud
   */
  railBounce(intensity = 0.5) {
    const ctx = getCtx();
    if (!ctx) return;
    const nowMs = performance.now();
    if (nowMs - lastRailTime < 35) return;
    lastRailTime = nowMs;

    const p = Math.max(0.1, Math.min(1, intensity));
    const now = ctx.currentTime;
    playNoiseBurst(ctx, now, 0.035, 420 + p * 240, 1.5, 0.05 + p * 0.09);
    playResonantTone(ctx, now, 130 + p * 45, 0.075, 'triangle', 0.05 + p * 0.09, 68);
  },

  /**
   * Realistic leather net / pocket drop
   */
  pocket() {
    const ctx = getCtx();
    if (!ctx) return;
    triggerHaptic('medium');
    const now = ctx.currentTime;
    // Wooden rim rattle
    playWoodTap(ctx, now, 340, 0.11);
    // Soft hollow drop into pocket net
    playNoiseBurst(ctx, now + 0.045, 0.11, 260, 0.9, 0.12, 'lowpass');
    // Subtle satisfying chime
    playMarimba(ctx, now + 0.09, 659.25, 0.22, 0.11);
    playMarimba(ctx, now + 0.16, 987.77, 0.28, 0.1);
  },

  /**
   * Rising marimba arpeggio for Snakes & Ladders climb
   */
  ladder() {
    const ctx = getCtx();
    if (!ctx) return;
    triggerHaptic('success');
    const now = ctx.currentTime;
    const notes = [392, 493.88, 587.33, 783.99];
    notes.forEach((f, i) => playMarimba(ctx, now + i * 0.07, f, 0.22, 0.11));
  },

  /**
   * Smooth breathy slide down for snake bite
   */
  snake() {
    const ctx = getCtx();
    if (!ctx) return;
    triggerHaptic('error');
    const now = ctx.currentTime;
    playNoiseBurst(ctx, now, 0.28, 1600, 1.8, 0.06, 'bandpass');
    playResonantTone(ctx, now, 620, 0.36, 'sine', 0.11, 145);
    playResonantTone(ctx, now + 0.02, 480, 0.34, 'triangle', 0.05, 110);
  },

  /**
   * Ceramic/plastic disc drop + crisp double micro-bounce (Connect 4)
   */
  drop() {
    const ctx = getCtx();
    if (!ctx) return;
    triggerHaptic('light');
    const now = ctx.currentTime;
    playWoodTap(ctx, now, 320, 0.15);
    playWoodTap(ctx, now + 0.085, 365, 0.085);
    playWoodTap(ctx, now + 0.14, 390, 0.045);
  },

  /**
   * Crisp marble/brass tile click (Tic-Tac-Toe)
   */
  placeMark(isX = true) {
    const ctx = getCtx();
    if (!ctx) return;
    triggerHaptic('light');
    playWoodTap(ctx, ctx.currentTime, isX ? 410 : 540, 0.13);
  },

  /**
   * Subtle UI tap
   */
  uiTap() {
    const ctx = getCtx();
    if (!ctx) return;
    playNoiseBurst(ctx, ctx.currentTime, 0.015, 1400, 2.5, 0.04);
  },

  /**
   * Warm celebratory fanfare on match victory
   */
  win() {
    const ctx = getCtx();
    if (!ctx) return;
    triggerHaptic('success');
    const now = ctx.currentTime;
    const fanfare = [
      { f: 523.25, t: 0, d: 0.24 },
      { f: 659.25, t: 0.11, d: 0.24 },
      { f: 783.99, t: 0.22, d: 0.24 },
      { f: 1046.5, t: 0.34, d: 0.65 },
      { f: 659.25, t: 0.34, d: 0.6 },
      { f: 783.99, t: 0.34, d: 0.6 },
    ];
    fanfare.forEach((n) => playMarimba(ctx, now + n.t, n.f, n.d, 0.13));
  },
};
