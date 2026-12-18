// Studio voice chain:
// mic -> RNNoise (AI noise removal) -> high-pass -> smooth noise gate -> de-mud EQ ->
// warmth / presence / air EQ -> de-esser -> compressor -> makeup gain -> limiter -> mix
import { RnnoiseWorkletNode, loadRnnoise } from '../../node_modules/@sapphi-red/web-noise-suppressor/dist/index.js';

const NS_BASE = '../../node_modules/@sapphi-red/web-noise-suppressor/dist/';

export const VOICE_PRESETS = {
  off: {
    label: 'Raw', desc: 'No processing',
    hp: 20, mud: 0, warmth: 0, presence: 0, air: 0, deess: 0,
    comp: { threshold: 0, ratio: 1, attack: 0.003, release: 0.25, knee: 0 }, makeup: 0,
  },
  natural: {
    label: 'Natural', desc: 'Clean and honest',
    hp: 80, mud: -1.5, warmth: 1, presence: 1.5, air: 1, deess: -2,
    comp: { threshold: -22, ratio: 2.5, attack: 0.008, release: 0.2, knee: 8 }, makeup: 3,
  },
  podcast: {
    label: 'Podcast', desc: 'Warm, close and polished',
    hp: 85, mud: -3, warmth: 3, presence: 3, air: 2.5, deess: -4,
    comp: { threshold: -26, ratio: 4, attack: 0.005, release: 0.16, knee: 6 }, makeup: 7,
  },
  broadcast: {
    label: 'Broadcast', desc: 'Deep radio voice',
    hp: 70, mud: -2.5, warmth: 5, presence: 4, air: 2, deess: -5,
    comp: { threshold: -30, ratio: 6, attack: 0.003, release: 0.12, knee: 4 }, makeup: 10,
  },
};

// Downward expander / gate with a smooth envelope (no clicks, no chopped words).
const GATE_WORKLET = `
class SmoothGate extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'threshold', defaultValue: -52, minValue: -100, maxValue: 0 }];
  }
  constructor() { super(); this.env = 0; this.gain = 0; this.hold = 0; }
  process(inputs, outputs, params) {
    const input = inputs[0], output = outputs[0];
    if (!input || !input.length) return true;
    const thr = Math.pow(10, params.threshold[0] / 20);
    const n = input[0].length;
    const atk = 1 - Math.exp(-1 / (sampleRate * 0.002));
    const rel = 1 - Math.exp(-1 / (sampleRate * 0.12));
    const gAtk = 1 - Math.exp(-1 / (sampleRate * 0.004));
    const gRel = 1 - Math.exp(-1 / (sampleRate * 0.18));
    const holdSamples = sampleRate * 0.22;
    for (let i = 0; i < n; i++) {
      let peak = 0;
      for (let c = 0; c < input.length; c++) peak = Math.max(peak, Math.abs(input[c][i]));
      this.env += (peak - this.env) * (peak > this.env ? atk : rel);
      let target;
      if (this.env >= thr) { target = 1; this.hold = holdSamples; }
      else if (this.hold > 0) { target = 1; this.hold--; }
      else {
        // expander: fall smoothly rather than slam shut (floor ~ -40 dB)
        const ratio = this.env / thr;
        target = Math.max(0.01, ratio * ratio);
      }
      this.gain += (target - this.gain) * (target > this.gain ? gAtk : gRel);
      for (let c = 0; c < output.length; c++) output[c][i] = (input[c] || input[0])[i] * this.gain;
    }
    return true;
  }
}
registerProcessor('smooth-gate', SmoothGate);
`;

const dbToGain = (db) => Math.pow(10, db / 20);

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.micStream = null;
    this.desktopStream = null;
    this.rnnoise = null;
    this.rnnoiseReady = false;
    this.settings = null;
  }

  async init(settings) {
    this.settings = settings;
    const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    this.ctx = ctx;

    // Worklets
    const gateUrl = URL.createObjectURL(new Blob([GATE_WORKLET], { type: 'application/javascript' }));
    await ctx.audioWorklet.addModule(gateUrl);
    try {
      const wasm = await loadRnnoise({
        url: new URL(NS_BASE + 'rnnoise.wasm', import.meta.url).href,
        simdUrl: new URL(NS_BASE + 'rnnoise_simd.wasm', import.meta.url).href,
      });
      await ctx.audioWorklet.addModule(new URL(NS_BASE + 'rnnoise/workletProcessor.js', import.meta.url).href);
      this.rnnoise = new RnnoiseWorkletNode(ctx, { wasmBinary: wasm, maxChannels: 1 });
      this.rnnoiseReady = true;
    } catch (err) {
      console.warn('RNNoise unavailable, falling back to built-in suppression', err);
    }

    // Nodes
    this.inputGain = ctx.createGain();
    this.hp = biquad(ctx, 'highpass', 80, 0.707);
    this.hp2 = biquad(ctx, 'highpass', 80, 0.707); // 24 dB/oct total
    this.gate = new AudioWorkletNode(ctx, 'smooth-gate', { channelCount: 1, channelCountMode: 'explicit' });
    this.mud = biquad(ctx, 'peaking', 320, 1.1);
    this.warmth = biquad(ctx, 'lowshelf', 160, 0.7);
    this.presence = biquad(ctx, 'peaking', 3800, 0.9);
    this.deess = biquad(ctx, 'peaking', 7200, 3.5);
    this.air = biquad(ctx, 'highshelf', 11000, 0.7);
    this.comp = ctx.createDynamicsCompressor();
    this.makeup = ctx.createGain();
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1.5;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.08;
    this.micOut = ctx.createGain();
    this.micAnalyser = ctx.createAnalyser();
    this.micAnalyser.fftSize = 1024;

    this.desktopGain = ctx.createGain();
    this.desktopAnalyser = ctx.createAnalyser();
    this.desktopAnalyser.fftSize = 1024;

    this.mix = ctx.createGain();
    this.dest = ctx.createMediaStreamDestination();
    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = 0;

    // Wire the fixed part of the chain
    chain(this.hp, this.hp2, this.gate, this.mud, this.warmth, this.presence, this.deess, this.air,
      this.comp, this.makeup, this.limiter, this.micOut);
    this.micOut.connect(this.micAnalyser);
    this.micOut.connect(this.mix);
    this.desktopGain.connect(this.desktopAnalyser);
    this.desktopGain.connect(this.mix);
    this.mix.connect(this.dest);
    this.micOut.connect(this.monitorGain);
    this.monitorGain.connect(ctx.destination);

    this.applyAll();
    await this.setMic(settings.micId);
    if (settings.desktopAudio) await this.setDesktopAudio(true);
    document.addEventListener('pointerdown', () => { if (ctx.state !== 'running') ctx.resume(); }, { once: true });
  }

  get stream() { return this.dest.stream; }

  async setMic(deviceId) {
    this.settings.micId = deviceId;
    if (this.micSource) { try { this.micSource.disconnect(); } catch (_) {} }
    if (this.micStream) this.micStream.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    const useRnn = this.settings.noise && this.rnnoiseReady;
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: {
          deviceId: deviceId && deviceId !== 'default' ? { exact: deviceId } : undefined,
          channelCount: 1,
          sampleRate: 48000,
          echoCancellation: false,
          autoGainControl: false,
          // Built-in suppression only when RNNoise is not available
          noiseSuppression: this.settings.noise && !useRnn,
        },
      });
    } catch (err) {
      this.micError = err.name === 'NotAllowedError' ? 'Microphone permission needed' : 'Microphone not available';
      return false;
    }
    this.micError = null;
    this.micSource = this.ctx.createMediaStreamSource(this.micStream);
    this.micSource.connect(this.inputGain);
    this.routeNoise();
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    return true;
  }

  routeNoise() {
    try { this.inputGain.disconnect(); } catch (_) {}
    if (this.rnnoise) { try { this.rnnoise.disconnect(); } catch (_) {} }
    if (this.settings.noise && this.rnnoiseReady) {
      this.inputGain.connect(this.rnnoise);
      this.rnnoise.connect(this.hp);
    } else {
      this.inputGain.connect(this.hp);
    }
  }

  async setNoise(on) {
    const changedPath = this.settings.noise !== on;
    this.settings.noise = on;
    if (changedPath) {
      // the browser-level suppression flag needs a fresh capture when RNNoise is missing
      if (!this.rnnoiseReady) await this.setMic(this.settings.micId);
      else this.routeNoise();
    }
  }

  applyAll() {
    const s = this.settings;
    const pr = VOICE_PRESETS[s.voice] || VOICE_PRESETS.natural;
    const t = this.ctx.currentTime;
    const set = (param, v) => param.setTargetAtTime(v, t, 0.03);
    set(this.hp.frequency, pr.hp);
    set(this.hp2.frequency, pr.hp);
    set(this.mud.gain, pr.mud);
    set(this.warmth.gain, pr.warmth);
    set(this.presence.gain, pr.presence);
    set(this.deess.gain, pr.deess);
    set(this.air.gain, pr.air);
    set(this.comp.threshold, pr.comp.threshold);
    set(this.comp.ratio, pr.comp.ratio);
    set(this.comp.knee, pr.comp.knee);
    this.comp.attack.value = pr.comp.attack;
    this.comp.release.value = pr.comp.release;
    set(this.makeup.gain, dbToGain(pr.makeup));
    set(this.gate.parameters.get('threshold'), s.voice === 'off' ? -100 : s.gateDb);
    set(this.inputGain.gain, dbToGain(s.micGainDb));
    set(this.micOut.gain, s.micMuted ? 0 : 1);
    set(this.desktopGain.gain, dbToGain(s.desktopGainDb));
    set(this.monitorGain.gain, s.monitor ? 1 : 0);
  }

  async setDesktopAudio(on) {
    this.settings.desktopAudio = on;
    if (this.desktopSource) { try { this.desktopSource.disconnect(); } catch (_) {} this.desktopSource = null; }
    if (this.desktopStream) { this.desktopStream.getTracks().forEach((t) => t.stop()); this.desktopStream = null; }
    if (!on) return true;
    try {
      // System audio loopback (Windows / Linux). Needs a video request alongside.
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { mandatory: { chromeMediaSource: 'desktop' } },
        video: { mandatory: { chromeMediaSource: 'desktop', maxWidth: 16, maxHeight: 16, maxFrameRate: 1 } },
      });
      s.getVideoTracks().forEach((t) => t.stop());
      if (!s.getAudioTracks().length) throw new Error('no audio track');
      this.desktopStream = s;
      this.desktopSource = this.ctx.createMediaStreamSource(s);
      this.desktopSource.connect(this.desktopGain);
      return true;
    } catch (err) {
      this.settings.desktopAudio = false;
      return false;
    }
  }

  // 0..1 meter values (fast peak with smoothing)
  levels() {
    return {
      mic: meter(this.micAnalyser, this, 'm'),
      desktop: this.desktopSource ? meter(this.desktopAnalyser, this, 'd') : 0,
    };
  }
}

function biquad(ctx, type, freq, q) {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  f.gain.value = 0;
  return f;
}

function chain(...nodes) {
  for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
}

const buf = new Float32Array(1024);
function meter(analyser, store, key) {
  if (!analyser) return 0;
  analyser.getFloatTimeDomainData(buf);
  let peak = 0;
  for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
  const db = 20 * Math.log10(peak || 1e-6);
  const v = Math.max(0, Math.min(1, (db + 60) / 60));
  const prev = store[`_lv${key}`] || 0;
  const out = v > prev ? v : prev * 0.88 + v * 0.12;
  store[`_lv${key}`] = out;
  return out;
}
