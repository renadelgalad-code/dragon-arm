/**
 * Audio engine for Wortsprung.
 * Plays the background track through a clean, transparent whisper chain
 * (sub-rumble cut, subtle de-mud, gentle air sparkle for low-volume clarity,
 * and smooth leveling) with zero reverb/echo, plus soft procedural SFX.
 */

const MUSIC_SRC = '/assets/aistudio/_sk_dara_gideriken_-_Katibim_85a92d70.mp3';
const STORAGE_KEY_VOLUME = 'wortsprung_music_volume';
/** Default slider position (0..1) — pure, ultra-soft whisper */
export const DEFAULT_MUSIC_VOLUME = 0.25;
/** Linear gain at 100% slider (quadratic perceptual curve underneath) */
const MAX_MUSIC_GAIN = 0.14;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_MUSIC_VOLUME;
  return Math.max(0, Math.min(1, v));
}

function loadSavedVolume(): number {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_VOLUME);
    if (raw === null) return DEFAULT_MUSIC_VOLUME;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? clamp01(parsed) : DEFAULT_MUSIC_VOLUME;
  } catch {
    return DEFAULT_MUSIC_VOLUME;
  }
}

function saveVolume(v: number): void {
  try {
    window.localStorage.setItem(STORAGE_KEY_VOLUME, v.toFixed(3));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function volumeToGain(volume: number): number {
  if (volume <= 0.001) return 0;
  // Perceptual quadratic curve for fine control at whisper levels
  return MAX_MUSIC_GAIN * volume * volume;
}

class AudioEngine {
  private ctx: AudioContext | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private musicEl: HTMLAudioElement | null = null;
  private musicSource: MediaElementAudioSourceNode | null = null;
  private musicGain: GainNode | null = null;
  private musicNodes: AudioNode[] = [];
  private musicWanted = false;
  private musicVolume = loadSavedVolume();
  private pauseTimer: number | undefined;
  private enabled = true;

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getMusicVolume(): number {
    return this.musicVolume;
  }

  public setMusicVolume(volume: number): void {
    const next = clamp01(volume);
    this.musicVolume = next;
    saveVolume(next);

    if (this.musicGain && this.ctx) {
      const now = this.ctx.currentTime;
      const target = this.enabled && this.musicWanted ? volumeToGain(next) : 0;
      this.musicGain.gain.cancelScheduledValues(now);
      this.musicGain.gain.setTargetAtTime(target, now, 0.04);
    } else if (this.musicEl) {
      this.musicEl.volume = this.enabled
        ? Math.min(1, volumeToGain(next) * 1.3)
        : 0;
    }
  }

  public resetMusicVolume(): void {
    this.setMusicVolume(DEFAULT_MUSIC_VOLUME);
  }

  public setEnabled(on: boolean): void {
    this.enabled = on;
    if (on) {
      if (this.musicWanted) {
        this.startMusic();
      }
    } else {
      this.fadeMusicOut(true);
    }
  }

  private ensureContext(): AudioContext | null {
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtor) return null;
      this.ctx = new AudioCtor();
      this.buildNoise();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        // Autoplay blocked until the next user gesture.
      });
    }
    return this.ctx;
  }

  private ensureSfxContext(): AudioContext | null {
    if (!this.enabled) return null;
    return this.ensureContext();
  }

  private buildNoise(): void {
    if (!this.ctx) return;
    const len = Math.floor(this.ctx.sampleRate * 0.5);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuf = buf;
  }

  private ensureMusic(): HTMLAudioElement {
    if (!this.musicEl) {
      const el = new Audio(MUSIC_SRC);
      el.loop = true;
      el.preload = 'auto';
      el.volume = 1;
      this.musicEl = el;
    }

    const ctx = this.ensureContext();
    if (ctx && !this.musicSource) {
      try {
        const src = ctx.createMediaElementSource(this.musicEl);

        // 1. Clean sub-rumble roll-off for purity at soft volume
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 70;
        hp.Q.value = 0.7;

        // 2. Slight low-mid cleanup to remove boxiness/muddiness
        const deMud = ctx.createBiquadFilter();
        deMud.type = 'peaking';
        deMud.frequency.value = 280;
        deMud.gain.value = -1.5;
        deMud.Q.value = 0.9;

        // 3. Subtle air sparkle so quiet music stays crisp and intelligible
        const clarity = ctx.createBiquadFilter();
        clarity.type = 'highshelf';
        clarity.frequency.value = 6500;
        clarity.gain.value = 2.0;

        // 4. Gentle soft cap against harsh digital hiss
        const topSmooth = ctx.createBiquadFilter();
        topSmooth.type = 'lowpass';
        topSmooth.frequency.value = 14000;
        topSmooth.Q.value = 0.5;

        // 5. Transparent dynamic leveling so louder passages stay gentle
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -24;
        comp.knee.value = 30;
        comp.ratio.value = 3.5;
        comp.attack.value = 0.025;
        comp.release.value = 0.35;

        // 6. Whisper master volume control
        const master = ctx.createGain();
        master.gain.value = 0.0001;

        src.connect(hp);
        hp.connect(deMud);
        deMud.connect(clarity);
        clarity.connect(topSmooth);
        topSmooth.connect(comp);
        comp.connect(master);
        master.connect(ctx.destination);

        this.musicSource = src;
        this.musicGain = master;
        this.musicNodes = [src, hp, deMud, clarity, topSmooth, comp, master];
      } catch {
        this.musicEl.volume = this.enabled
          ? Math.min(1, volumeToGain(this.musicVolume) * 1.3)
          : 0;
      }
    }

    return this.musicEl;
  }

  private fadeMusicOut(keepWanted: boolean): void {
    if (!keepWanted) {
      this.musicWanted = false;
    }
    window.clearTimeout(this.pauseTimer);

    if (this.musicGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.musicGain.gain.cancelScheduledValues(now);
      this.musicGain.gain.setTargetAtTime(0.0, now, 0.22);
      const el = this.musicEl;
      if (el && !el.paused) {
        this.pauseTimer = window.setTimeout(() => {
          if (!this.enabled || !this.musicWanted) {
            el.pause();
          }
        }, 650);
      }
    } else if (this.musicEl) {
      this.musicEl.pause();
    }
  }

  public startMusic(): void {
    this.musicWanted = true;
    if (!this.enabled) return;

    window.clearTimeout(this.pauseTimer);
    const el = this.ensureMusic();

    if (this.musicGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.musicGain.gain.cancelScheduledValues(now);
      this.musicGain.gain.setTargetAtTime(
        volumeToGain(this.musicVolume),
        now,
        0.5,
      );
    } else {
      el.volume = Math.min(1, volumeToGain(this.musicVolume) * 1.3);
    }

    if (el.paused) {
      void el.play().catch(() => {
        // Browser may defer playback until a direct user gesture.
      });
    }
  }

  public stopMusic(): void {
    this.fadeMusicOut(false);
  }

  public startAmbient(_rootHz?: number): void {
    this.startMusic();
  }

  public stopAmbient(): void {
    this.stopMusic();
  }

  public dispose(): void {
    this.musicWanted = false;
    window.clearTimeout(this.pauseTimer);
    if (this.musicEl) {
      this.musicEl.pause();
      this.musicEl.currentTime = 0;
    }
    for (const node of this.musicNodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore already disconnected audio nodes.
      }
    }
    this.musicNodes = [];
    this.musicSource = null;
    this.musicGain = null;
    this.musicEl = null;
    if (this.ctx) {
      void this.ctx.close().catch(() => {
        // Ignore close errors during teardown.
      });
      this.ctx = null;
    }
    this.noiseBuf = null;
  }

  /** Synced to actual foot-ground contact events */
  public playFootstep(pitchMul = 1, intensity = 0.7): void {
    const ctx = this.ensureSfxContext();
    if (!ctx || !this.noiseBuf) return;
    const now = ctx.currentTime;
    const jitter = 0.92 + Math.random() * 0.16;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(110 * pitchMul * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(44 * pitchMul, now + 0.06);
    g.gain.setValueAtTime(0.055 * intensity, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.075);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(920 * pitchMul * jitter, now);
    bp.Q.value = 1.6;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.028 * intensity, now);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    src.connect(bp);
    bp.connect(ng);
    ng.connect(ctx.destination);
    src.start(now, Math.random() * 0.2, 0.055);
  }

  public playJump(pitchMul = 1): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220 * pitchMul, now);
    osc.frequency.exponentialRampToValueAtTime(520 * pitchMul, now + 0.13);
    g.gain.setValueAtTime(0.075, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  public playDash(pitchMul = 1): void {
    const ctx = this.ensureSfxContext();
    if (!ctx || !this.noiseBuf) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1250 * pitchMul, now);
    bp.frequency.exponentialRampToValueAtTime(320 * pitchMul, now + 0.18);
    bp.Q.value = 1.5;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
    src.connect(bp);
    bp.connect(g);
    g.connect(ctx.destination);
    src.start(now, 0, 0.21);

    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(300 * pitchMul, now);
    osc.frequency.exponentialRampToValueAtTime(115 * pitchMul, now + 0.15);
    og.gain.setValueAtTime(0.065, now);
    og.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
    osc.connect(og);
    og.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  public playLand(pitchMul = 1, strength = 1): void {
    this.playFootstep(pitchMul * 0.78, Math.min(1.25, 0.65 + strength * 0.6));
  }

  public playRight(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      const t = now + i * 0.055;
      osc.frequency.setValueAtTime(hz, t);
      g.gain.setValueAtTime(0.08, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.28);
    });
  }

  public playStomp(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(72, now + 0.13);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 480;
    g.gain.setValueAtTime(0.09, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);
    osc.connect(lp);
    lp.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  public playWrong(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [261.63, 207.65, 164.81];
    notes.forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 460;
      const t = now + i * 0.085;
      osc.frequency.setValueAtTime(hz, t);
      g.gain.setValueAtTime(0.068, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      osc.connect(lp);
      lp.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.26);
    });
  }

  public playVictory(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [392, 493.88, 587.33, 783.99, 987.77];
    notes.forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      const t = now + i * 0.085;
      osc.frequency.setValueAtTime(hz, t);
      g.gain.setValueAtTime(0.08, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  }

  public playGameOver(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [293.66, 277.18, 261.63, 196.0];
    notes.forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 400;
      const t = now + i * 0.14;
      osc.frequency.setValueAtTime(hz, t);
      g.gain.setValueAtTime(0.068, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      osc.connect(lp);
      lp.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  }

  public playCountdownTick(isGo = false): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (isGo) {
      [523.25, 783.99].forEach((hz, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        const t = now + i * 0.055;
        osc.frequency.setValueAtTime(hz, t);
        g.gain.setValueAtTime(0.075, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.3);
      });
    } else {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.exponentialRampToValueAtTime(392, now + 0.09);
      g.gain.setValueAtTime(0.052, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.15);
    }
  }

  public playBreath(pitchMul = 1): void {
    const ctx = this.ensureSfxContext();
    if (!ctx || !this.noiseBuf) return;
    const now = ctx.currentTime;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1400 * pitchMul, now);
    bp.frequency.exponentialRampToValueAtTime(380 * pitchMul, now + 0.19);
    bp.Q.value = 1.4;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.085, now);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.21);
    src.connect(bp);
    bp.connect(ng);
    ng.connect(ctx.destination);
    src.start(now, Math.random() * 0.12, 0.22);

    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(360 * pitchMul, now);
    osc.frequency.exponentialRampToValueAtTime(640 * pitchMul, now + 0.08);
    og.gain.setValueAtTime(0.055, now);
    og.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    osc.connect(og);
    og.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  }

  public playCrystalShatter(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const freqs = [1174.66, 1567.98, 2093.0];
    freqs.forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      const t = now + i * 0.028;
      osc.frequency.setValueAtTime(hz, t);
      g.gain.setValueAtTime(0.05, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.24);
    });
  }

  public playEnemyStun(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(86, now + 0.14);
    g.gain.setValueAtTime(0.085, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  public playSlam(): void {
    const ctx = this.ensureSfxContext();
    if (!ctx || !this.noiseBuf) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.22);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.25);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 540;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.06, now);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    src.connect(lp);
    lp.connect(ng);
    ng.connect(ctx.destination);
    src.start(now, 0, 0.19);
  }

  public playWordStep(stepIndex: number): void {
    const ctx = this.ensureSfxContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const pentatonic = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51];
    const hz = pentatonic[Math.min(pentatonic.length - 1, Math.max(0, stepIndex))]!;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(hz, now);
    g.gain.setValueAtTime(0.072, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  /** Refined celebratory firework pop + gentle crystal sparkle crackle */
  public playFireworkPop(grand = false): void {
    const ctx = this.ensureSfxContext();
    if (!ctx || !this.noiseBuf) return;
    const now = ctx.currentTime;
    const pitchJitter = 0.92 + Math.random() * 0.18;

    // 1. Soft distant silk launch whisper -> bloom puff
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime((grand ? 105 : 122) * pitchJitter, now);
    sub.frequency.exponentialRampToValueAtTime(36, now + 0.18);
    subGain.gain.setValueAtTime(grand ? 0.085 : 0.055, now);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    sub.connect(subGain);
    subGain.connect(ctx.destination);
    sub.start(now);
    sub.stop(now + 0.24);

    // 2. Refined high-passed crackle shimmer grains (3–5 soft micro-sparkles)
    const crackleCount = grand ? 5 : 3;
    for (let i = 0; i < crackleCount; i++) {
      const t = now + 0.03 + i * 0.045 + Math.random() * 0.035;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime((2400 + i * 480) * pitchJitter, t);
      bp.Q.value = 3.2;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(grand ? 0.028 : 0.018, t);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.065);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(ctx.destination);
      src.start(t, Math.random() * 0.22, 0.075);
    }

    // 3. Celestial harp shimmer chime overtones
    const chimes = grand
      ? [1046.5, 1318.51, 1567.98, 2093.0]
      : [1046.5, 1567.98];
    chimes.forEach((hz, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      const t = now + 0.015 + idx * 0.04;
      osc.frequency.setValueAtTime(hz * pitchJitter, t);
      g.gain.setValueAtTime(grand ? 0.026 : 0.018, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.36);
    });
  }
}

export const audioEngine = new AudioEngine();
