/** Procedural engine + effect sounds with the Web Audio API (no assets needed). */
export class GameAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private engineGain!: GainNode;
  private filter!: BiquadFilterNode;
  private oscs: OscillatorNode[] = [];
  private oscGains: GainNode[] = [];
  private rough!: GainNode;
  private noise!: AudioBuffer;
  private crankSrc: { stop: () => void } | null = null;
  muted = false;

  /** Must be called from a user gesture. */
  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);

    // white noise buffer shared by effects
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // engine: a few detuned harmonics through a throttle-controlled low-pass
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 800;
    lp.Q.value = 2.5;
    this.filter = lp;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    lp.connect(this.engineGain).connect(this.master);
    const types: OscillatorType[] = ['sawtooth', 'square', 'sawtooth', 'triangle'];
    const gains = [0.5, 0.22, 0.25, 0.35];
    for (let i = 0; i < types.length; i++) {
      const o = ctx.createOscillator();
      o.type = types[i];
      const g = ctx.createGain();
      g.gain.value = gains[i];
      o.connect(g).connect(lp);
      o.start();
      this.oscs.push(o);
      this.oscGains.push(g);
    }
    // rumble/roughness noise layer (lugging, limiter, damaged engine)
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    n.loop = true;
    const nf = ctx.createBiquadFilter();
    nf.type = 'lowpass';
    nf.frequency.value = 300;
    this.rough = ctx.createGain();
    this.rough.gain.value = 0;
    n.connect(nf).connect(this.rough).connect(this.master);
    n.start();
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.55, this.ctx.currentTime, 0.05);
  }

  update(rpm: number, load: number, running: boolean, roughness: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const fire = Math.max(rpm, 1) / 30; // 4-cylinder firing frequency
    const mult = [1, 0.5, 2, 3];
    const detune = [0, 3, -4, 6];
    for (let i = 0; i < this.oscs.length; i++) {
      this.oscs[i].frequency.setTargetAtTime(fire * mult[i] + detune[i] * (rpm / 6000), t, 0.02);
    }
    const lp = this.filter;
    lp.frequency.setTargetAtTime(300 + fire * 3 + load * 1800, t, 0.05);
    const vol = running ? 0.12 + load * 0.22 + Math.min(rpm / 8000, 1) * 0.12 : rpm > 50 ? Math.min(rpm / 2000, 1) * 0.06 : 0;
    this.engineGain.gain.setTargetAtTime(vol, t, 0.04);
    this.rough.gain.setTargetAtTime(roughness * 0.25, t, 0.05);
  }

  private burst(dur: number, freq: number, q: number, vol: number, type: BiquadFilterType = 'bandpass') {
    const ctx = this.ctx;
    if (!ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + dur);
  }

  private tone(dur: number, freq: number, type: OscillatorType, vol: number, freqEnd = freq) {
    const ctx = this.ctx;
    if (!ctx) return;
    const o = ctx.createOscillator();
    o.type = type;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur);
  }

  grind() {
    this.burst(0.45, 2600, 3, 0.7);
    this.tone(0.45, 140, 'square', 0.12, 90);
    this.tone(0.3, 1700, 'sawtooth', 0.05, 1500);
  }

  stall() {
    this.tone(0.35, 45, 'sawtooth', 0.35, 20);
    this.burst(0.3, 200, 1, 0.3, 'lowpass');
  }

  blown() {
    this.burst(1.8, 600, 0.6, 1.2, 'lowpass');
    this.tone(0.6, 220, 'sawtooth', 0.4, 30);
    this.burst(0.25, 3000, 1, 0.8);
  }

  clunk() {
    this.burst(0.08, 900, 2, 0.35);
  }

  crank(duration: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = 55;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 9;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.12;
    const g = ctx.createGain();
    g.gain.value = 0.14;
    lfo.connect(lfoGain).connect(g.gain);
    o.connect(g).connect(this.master);
    const t = ctx.currentTime;
    o.start(t);
    lfo.start(t);
    o.stop(t + duration);
    lfo.stop(t + duration);
    this.crankSrc = { stop: () => { try { o.stop(); lfo.stop(); } catch { /* already stopped */ } } };
  }

  stopCrank() {
    this.crankSrc?.stop();
    this.crankSrc = null;
  }

  impact(strength: number) {
    this.burst(0.25, 400, 0.8, Math.min(1, strength), 'lowpass');
  }
}
