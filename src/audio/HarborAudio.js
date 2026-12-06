/**
 * Procedural Web Audio API Summer Harbor Soundscape for Arendal:
 * - Soft lapping waves (louder near Pollen & shoreline)
 * - Occasional distant summer seagulls
 * - Surface-aware footsteps (wooden pier thud, crisp cobblestone, asphalt/grass)
 * - Warm harmonic discovery chime for «Oppdag Arendal»
 */
export class HarborAudio {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.started = false;
    this.masterGain = null;
    this.waveGain = null;
    this.nextGullTimer = 4.5;
    this.stepAccum = 0;
  }

  unlock() {
    if (this.started || !this.enabled) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.55;
    this.masterGain.connect(this.ctx.destination);

    // Filtered pink noise for gentle Pollen harbor waves + warm breeze
    const bufferSize = this.ctx.sampleRate * 3;
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const out = noiseBuffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.06;
      b6 = white * 0.115926;
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;

    // Gentle LFO wave swell
    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.16;
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 180;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();

    this.waveGain = this.ctx.createGain();
    this.waveGain.gain.value = 0.18;

    noise.connect(filter);
    filter.connect(this.waveGain);
    this.waveGain.connect(this.masterGain);
    noise.start();

    this.started = true;
  }

  setEnabled(flag) {
    this.enabled = flag;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(flag ? 0.55 : 0.0, this.ctx.currentTime, 0.15);
    }
    if (flag && !this.started) this.unlock();
  }

  update(dt, playerPos, moveSpeed, surface) {
    if (!this.started || !this.enabled || !this.ctx) return;

    // Modulate wave volume by height above sea (louder down on Pollen/Langbryggen piers!)
    const h = Math.max(0, playerPos.y);
    const coastalFactor = Math.max(0.04, 0.24 * Math.exp(-h * 0.09));
    this.waveGain.gain.setTargetAtTime(coastalFactor, this.ctx.currentTime, 0.25);

    // Occasional coastal seagull call
    this.nextGullTimer -= dt;
    if (this.nextGullTimer <= 0) {
      this.nextGullTimer = 6.5 + Math.random() * 11.0;
      if (h < 35) this._playSeagull();
    }

    // Surface-aware footsteps when moving
    if (moveSpeed > 0.6) {
      this.stepAccum += moveSpeed * dt;
      if (this.stepAccum > 2.35) {
        this.stepAccum = 0;
        this._playFootstep(surface);
      }
    }
  }

  _playSeagull() {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const base = 1350 + Math.random() * 350;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 1.28, now + 0.12);
    osc.frequency.exponentialRampToValueAtTime(base * 0.72, now + 0.45);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.032, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.48);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.5);
  }

  _playFootstep(surface) {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    if (surface === 'wood') {
      // Hollow wooden bryggetre thump
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(145 + Math.random() * 25, now);
      osc.frequency.exponentialRampToValueAtTime(62, now + 0.07);
      gain.gain.setValueAtTime(0.11, now);
    } else if (surface === 'cobble' || surface === 'granite') {
      // Crisp stone tap
      osc.type = 'sine';
      osc.frequency.setValueAtTime(340 + Math.random() * 80, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.045);
      gain.gain.setValueAtTime(0.065, now);
    } else {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(115 + Math.random() * 20, now);
      osc.frequency.exponentialRampToValueAtTime(55, now + 0.055);
      gain.gain.setValueAtTime(0.055, now);
    }

    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  playDiscoveryChime() {
    if (!this.ctx || !this.enabled || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.09);
      gain.gain.setValueAtTime(0.001, now + idx * 0.09);
      gain.gain.linearRampToValueAtTime(0.12, now + idx * 0.09 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.09 + 0.55);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now + idx * 0.09);
      osc.stop(now + idx * 0.09 + 0.58);
    });
  }
}
