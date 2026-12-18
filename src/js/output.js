// Recording (with pause / resume) and live streaming.
// Recording chunks go straight to disk; ffmpeg then produces a clean, seekable MP4.

function pickMime(format) {
  const prefs = format === 'webm'
    ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    : ['video/webm;codecs=h264,opus', 'video/webm;codecs=avc1,opus', 'video/webm;codecs=vp9,opus', 'video/webm'];
  for (const m of prefs) if (MediaRecorder.isTypeSupported(m)) return m;
  return '';
}

const codecOf = (mime) => (/h264|avc1/.test(mime) ? 'h264' : /vp9/.test(mime) ? 'vp9' : 'vp8');

export class Recorder {
  constructor() {
    this.state = 'idle'; // idle | recording | paused | saving
    this.onState = null;
  }

  set(state) { this.state = state; if (this.onState) this.onState(state); }

  get elapsed() {
    if (this.state === 'idle') return 0;
    const running = this.state === 'recording' ? performance.now() - this.segmentStart : 0;
    return (this.accum + running) / 1000;
  }

  async start(stream, { format, videoKbps, outDir }) {
    if (this.state !== 'idle') return;
    const mimeType = pickMime(format);
    this.codec = codecOf(mimeType);
    this.format = format;
    this.outDir = outDir;
    this.id = await window.studio.rec.start({ ext: 'webm' });
    this.queue = Promise.resolve();
    this.failed = false;
    const mr = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: videoKbps * 1000,
      audioBitsPerSecond: 256000,
    });
    mr.ondataavailable = (e) => {
      if (!e.data || !e.data.size) return;
      const id = this.id;
      this.queue = this.queue.then(async () => {
        const ok = await window.studio.rec.chunk(id, await e.data.arrayBuffer());
        if (!ok) this.failed = true;
      });
    };
    mr.onerror = (e) => console.error('MediaRecorder error', e);
    mr.start(1000);
    this.mr = mr;
    this.accum = 0;
    this.segmentStart = performance.now();
    this.set('recording');
  }

  pause() {
    if (this.state !== 'recording') return;
    this.mr.pause();
    this.accum += performance.now() - this.segmentStart;
    this.set('paused');
  }

  resume() {
    if (this.state !== 'paused') return;
    this.mr.resume();
    this.segmentStart = performance.now();
    this.set('recording');
  }

  togglePause() { if (this.state === 'recording') this.pause(); else if (this.state === 'paused') this.resume(); }

  async stop() {
    if (this.state !== 'recording' && this.state !== 'paused') return null;
    const duration = this.elapsed;
    const stopped = new Promise((r) => { this.mr.onstop = r; });
    if (this.state === 'paused') this.mr.resume();
    this.mr.stop();
    this.set('saving');
    await stopped;
    await this.queue;
    const res = await window.studio.rec.finish(this.id, {
      format: this.format,
      videoCodec: this.codec,
      outDir: this.outDir,
      durationSec: duration,
    });
    this.mr = null;
    this.set('idle');
    return { ...res, duration };
  }
}

export class Streamer {
  constructor() {
    this.state = 'idle'; // idle | connecting | live | stopping
    this.onState = null;
    this.kbps = 0;
    window.studio.stream.onStatus((s) => {
      if (s.state === 'live') { this.startedAt = performance.now(); this.set('live'); }
      else if (s.state === 'stats') this.kbps = s.kbps;
      else if (s.state === 'error') { this.cleanup(); this.set('idle', s.error); }
      else if (s.state === 'ended') { this.cleanup(); this.set('idle'); }
    });
  }

  set(state, error) { this.state = state; if (this.onState) this.onState(state, error); }

  get elapsed() { return this.state === 'live' ? (performance.now() - this.startedAt) / 1000 : 0; }

  async start(stream, cfg) {
    if (this.state !== 'idle') return;
    this.set('connecting');
    const res = await window.studio.stream.start(cfg);
    if (!res.ok) { this.set('idle', res.error); return; }
    const mimeType = ['video/webm;codecs=h264,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
      .find((m) => MediaRecorder.isTypeSupported(m));
    const mr = new MediaRecorder(stream, {
      mimeType,
      // feed ffmpeg a high quality intermediate; it re-encodes to the target bitrate
      videoBitsPerSecond: Math.max(cfg.videoKbps * 2, 8000) * 1000,
      audioBitsPerSecond: 192000,
    });
    this.queue = Promise.resolve();
    mr.ondataavailable = (e) => {
      if (!e.data || !e.data.size) return;
      this.queue = this.queue.then(async () => window.studio.stream.chunk(await e.data.arrayBuffer()));
    };
    mr.start(250);
    this.mr = mr;
  }

  cleanup() {
    if (this.mr && this.mr.state !== 'inactive') { try { this.mr.stop(); } catch (_) {} }
    this.mr = null;
  }

  async stop() {
    if (this.state === 'idle') return;
    this.set('stopping');
    this.cleanup();
    await this.queue;
    await window.studio.stream.stop();
  }
}
