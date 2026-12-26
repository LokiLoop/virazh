import { clamp } from './rng';

/**
 * Tiny synthesized soundscape: engine, tyres, nitro and one-shots.
 * No audio files to download, and every call is a no-op until a user gesture unlocks audio.
 */

const GEAR_BOUNDS = [0, 0.2, 0.37, 0.54, 0.7, 0.86, 1.08] as const;

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private oscMain: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private roadGain: GainNode | null = null;
  private nitroGain: GainNode | null = null;
  private noise: AudioBuffer | null = null;

  private muted = false;
  private runActive = false;
  private paused = false;
  private failed = false;

  get isMuted(): boolean {
    return this.muted;
  }

  /** Must be called from a user gesture (click / touch / key). */
  unlock(): void {
    if (this.failed) return;
    if (!this.ctx) {
      try {
        this.init();
      } catch {
        this.failed = true;
        return;
      }
    }
    const ctx = this.ctx;
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.85, this.ctx.currentTime, 0.03);
    }
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.rampRunning(0);
    }
  }

  setRunActive(active: boolean): void {
    this.runActive = active;
    if (!active) this.rampRunning(0);
  }

  /** Call every frame while the run is active. */
  updateEngine(speed: number, nitroActive: boolean, charge: number, slow: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.oscMain || !this.oscSub || !this.engineGain || !this.engineFilter || !this.roadGain || !this.nitroGain) {
      return;
    }
    const now = ctx.currentTime;
    if (!this.runActive || this.paused) {
      this.rampRunning(0);
      return;
    }

    const norm = clamp(speed / 7.75, 0, 1.08);
    let gear = GEAR_BOUNDS.length - 2;
    for (let g = 0; g < GEAR_BOUNDS.length - 1; g++) {
      if (norm < GEAR_BOUNDS[g + 1]) {
        gear = g;
        break;
      }
    }
    const lo = GEAR_BOUNDS[gear];
    const hi = GEAR_BOUNDS[gear + 1];
    const inGear = clamp((norm - lo) / (hi - lo), 0, 1);
    const rev = 0.24 + 0.76 * (0.28 + 0.72 * inGear);
    const freq = 54 + rev * 86;

    this.oscMain.frequency.setTargetAtTime(freq, now, 0.04);
    this.oscSub.frequency.setTargetAtTime(freq * 0.5, now, 0.04);
    this.engineFilter.frequency.setTargetAtTime(430 + rev * 1180 + (nitroActive ? 460 : 0), now, 0.05);

    const engineLevel = (0.05 + norm * 0.036 + (nitroActive ? 0.018 : 0)) * (slow ? 0.72 : 1);
    const roadLevel = 0.014 + norm * 0.038;
    const nitroLevel = nitroActive ? 0.06 + charge * 0.0004 : 0;

    this.engineGain.gain.setTargetAtTime(engineLevel, now, 0.05);
    this.roadGain.gain.setTargetAtTime(roadLevel, now, 0.08);
    this.nitroGain.gain.setTargetAtTime(nitroLevel, now, 0.06);
  }

  // ---- one-shots ---------------------------------------------------------

  coin(streak: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const base = 988 * (1 + Math.min(4, Math.max(0, streak)) * 0.055);
    this.tone('triangle', base, base, 0.055, 0.055);
    this.tone('triangle', base * 1.335, base * 1.335, 0.12, 0.05, 0.05);
  }

  nearMiss(pan: number): void {
    if (!this.ctx) return;
    this.noiseBurst('bandpass', 900, 2900, 0.24, 0.15, 0, pan * 0.7, 1.1);
    this.tone('triangle', 250, 170, 0.2, 0.033, 0, pan * 0.5);
    this.tone('sine', 880, 1320, 0.16, 0.022, 0.02, -pan * 0.4);
  }

  crash(): void {
    if (!this.ctx) return;
    this.noiseBurst('lowpass', 1500, 90, 0.6, 0.4, 0, 0, 0.7);
    this.noiseBurst('bandpass', 2500, 650, 0.13, 0.18, 0, 0, 0.8);
    this.tone('sine', 98, 36, 0.46, 0.36, 0, 0, undefined, 320);
  }

  nitroOn(): void {
    if (!this.ctx) return;
    this.tone('sawtooth', 140, 660, 0.38, 0.075, 0, 0, 1700);
    this.noiseBurst('highpass', 500, 3200, 0.42, 0.095, 0, 0, 0.7);
  }

  nitroOff(): void {
    if (!this.ctx) return;
    this.tone('sawtooth', 540, 140, 0.3, 0.045, 0, 0, 950);
  }

  deny(): void {
    if (!this.ctx) return;
    this.tone('square', 175, 150, 0.08, 0.04, 0, 0, 650);
    this.tone('square', 145, 120, 0.09, 0.035, 0.1, 0, 650);
  }

  click(): void {
    if (!this.ctx) return;
    this.tone('triangle', 680, 560, 0.045, 0.055);
  }

  zone(): void {
    if (!this.ctx) return;
    this.tone('sine', 523.25, 523.25, 0.14, 0.055);
    this.tone('sine', 783.99, 783.99, 0.2, 0.05, 0.11);
  }

  finish(win: boolean): void {
    if (!this.ctx || !win) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this.tone('triangle', f, f, 0.28, 0.07, i * 0.105);
    });
    this.tone('sine', 130.81, 130.81, 0.62, 0.05, 0, 0, 400);
  }

  // ---- internals ---------------------------------------------------------

  private init(): void {
    const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
    const Ctor = w.AudioContext ?? w.webkitAudioContext;
    if (!Ctor) throw new Error('Web Audio is not available');
    const ctx = new Ctor();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.85;
    master.connect(ctx.destination);
    this.master = master;

    // Engine: saw + sub triangle through a low-pass.
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 520;
    filter.Q.value = 0.7;
    const engineGain = ctx.createGain();
    engineGain.gain.value = 0;
    filter.connect(engineGain);
    engineGain.connect(master);
    this.engineFilter = filter;
    this.engineGain = engineGain;

    const main = ctx.createOscillator();
    main.type = 'sawtooth';
    main.frequency.value = 64;
    const mainGain = ctx.createGain();
    mainGain.gain.value = 0.55;
    main.connect(mainGain);
    mainGain.connect(filter);
    main.start();
    this.oscMain = main;

    const sub = ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.value = 32;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.45;
    sub.connect(subGain);
    subGain.connect(filter);
    sub.start();
    this.oscSub = sub;

    // Shared white noise buffer.
    const len = Math.floor(ctx.sampleRate * 1.6);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buffer;

    // Tyre / wind bed.
    const road = ctx.createBufferSource();
    road.buffer = buffer;
    road.loop = true;
    const roadFilter = ctx.createBiquadFilter();
    roadFilter.type = 'bandpass';
    roadFilter.frequency.value = 720;
    roadFilter.Q.value = 0.55;
    const roadGain = ctx.createGain();
    roadGain.gain.value = 0;
    road.connect(roadFilter);
    roadFilter.connect(roadGain);
    roadGain.connect(master);
    road.start();
    this.roadGain = roadGain;

    // Nitro hiss.
    const nitro = ctx.createBufferSource();
    nitro.buffer = buffer;
    nitro.loop = true;
    const nitroFilter = ctx.createBiquadFilter();
    nitroFilter.type = 'highpass';
    nitroFilter.frequency.value = 1700;
    const nitroGain = ctx.createGain();
    nitroGain.gain.value = 0;
    nitro.connect(nitroFilter);
    nitroFilter.connect(nitroGain);
    nitroGain.connect(master);
    nitro.start();
    this.nitroGain = nitroGain;
  }

  private rampRunning(level: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    this.engineGain?.gain.setTargetAtTime(level, now, 0.04);
    this.roadGain?.gain.setTargetAtTime(level, now, 0.04);
    this.nitroGain?.gain.setTargetAtTime(level, now, 0.04);
  }

  private tone(
    type: OscillatorType,
    f0: number,
    f1: number,
    dur: number,
    peak: number,
    delay = 0,
    pan = 0,
    lowpass?: number,
    attack = 0.012,
  ): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const t0 = ctx.currentTime + Math.max(0, delay);
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, f0), t0);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);

    const gain = ctx.createGain();
    const attackTime = Math.min(Math.max(0.004, attack), dur * 0.5);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + attackTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    let tail: AudioNode = osc;
    if (lowpass) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = lowpass;
      tail.connect(filter);
      tail = filter;
    }
    tail.connect(gain);
    this.connectOut(gain, pan);

    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
  }

  private noiseBurst(
    filterType: BiquadFilterType,
    f0: number,
    f1: number,
    dur: number,
    peak: number,
    delay = 0,
    pan = 0,
    q = 0.8,
  ): void {
    const ctx = this.ctx;
    const master = this.master;
    const noise = this.noise;
    if (!ctx || !master || !noise) return;
    const t0 = ctx.currentTime + Math.max(0, delay);

    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(Math.max(20, f0), t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    src.connect(filter);
    filter.connect(gain);
    this.connectOut(gain, pan);

    src.start(t0, Math.random() * 1.1);
    src.stop(t0 + dur + 0.06);
  }

  private connectOut(node: AudioNode, pan: number): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      node.connect(panner);
      panner.connect(master);
    } else {
      node.connect(master);
    }
  }
}
