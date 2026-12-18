// Shared, reference-counted media sources (screens, windows, cameras, images).
// Several scenes can use the same camera or screen without opening it twice.

const pool = () => document.getElementById('media-pool');

export class MediaManager {
  constructor() {
    this.entries = new Map();
    this.onUpdate = null;
  }

  static keyFor(layer) {
    const p = layer.props;
    if (layer.type === 'display') return p.sourceId ? `display:${p.sourceId}` : null;
    if (layer.type === 'camera') return `camera:${p.deviceId || 'default'}:${p.res || '1080'}`;
    if (layer.type === 'image') return p.src ? `image:${layer.id}:${p.src.length}:${p.src.slice(-24)}` : null;
    return null;
  }

  get(layer) {
    const k = MediaManager.keyFor(layer);
    return k ? this.entries.get(k) : null;
  }

  // Make the set of open sources match the layers in use.
  sync(layers) {
    const wanted = new Map();
    for (const l of layers) {
      const k = MediaManager.keyFor(l);
      if (k && !wanted.has(k)) wanted.set(k, l);
    }
    for (const [k, entry] of this.entries) {
      if (!wanted.has(k)) { this.close(entry); this.entries.delete(k); }
    }
    for (const [k, l] of wanted) {
      if (!this.entries.has(k)) this.entries.set(k, this.open(k, l));
    }
  }

  open(key, layer) {
    const entry = { key, el: null, ready: false, error: null, stream: null, w: 0, h: 0 };
    const done = () => { if (this.onUpdate) this.onUpdate(entry); };
    if (layer.type === 'image') {
      const img = new Image();
      img.onload = () => { entry.ready = true; entry.w = img.naturalWidth; entry.h = img.naturalHeight; done(); };
      img.onerror = () => { entry.error = 'Image failed to load'; done(); };
      img.src = layer.props.src;
      entry.el = img;
      return entry;
    }
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    pool().appendChild(video);
    entry.el = video;
    const constraints = layer.type === 'display' ? displayConstraints(layer.props.sourceId) : cameraConstraints(layer.props);
    navigator.mediaDevices.getUserMedia(constraints).then((stream) => {
      if (!this.entries.has(key) || this.entries.get(key) !== entry) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      entry.stream = stream;
      video.srcObject = stream;
      const track = stream.getVideoTracks()[0];
      track.addEventListener('ended', () => { entry.ready = false; entry.error = 'Source closed'; done(); });
      video.onloadedmetadata = () => {
        video.play().catch(() => {});
        entry.w = video.videoWidth;
        entry.h = video.videoHeight;
        entry.ready = true;
        done();
      };
      video.onresize = () => { entry.w = video.videoWidth; entry.h = video.videoHeight; };
    }).catch((err) => {
      entry.error = friendlyError(err, layer.type);
      done();
    });
    return entry;
  }

  close(entry) {
    if (entry.stream) entry.stream.getTracks().forEach((t) => t.stop());
    if (entry.el && entry.el.tagName === 'VIDEO') { entry.el.srcObject = null; entry.el.remove(); }
  }

  closeAll() {
    for (const e of this.entries.values()) this.close(e);
    this.entries.clear();
  }
}

function displayConstraints(sourceId) {
  return {
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: sourceId,
        maxWidth: 3840,
        maxHeight: 2160,
        maxFrameRate: 60,
      },
    },
  };
}

function cameraConstraints(p) {
  const sizes = { 720: [1280, 720], 1080: [1920, 1080], 2160: [3840, 2160] };
  const [w, h] = sizes[p.res || '1080'] || sizes[1080];
  return {
    audio: false,
    video: {
      deviceId: p.deviceId && p.deviceId !== 'default' ? { exact: p.deviceId } : undefined,
      width: { ideal: w },
      height: { ideal: h },
      frameRate: { ideal: 30 },
    },
  };
}

function friendlyError(err, type) {
  const n = err && err.name;
  if (n === 'NotAllowedError') {
    return type === 'display' ? 'Screen recording permission needed' : 'Camera permission needed';
  }
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return type === 'camera' ? 'Camera not found' : 'Source not available';
  if (n === 'NotReadableError') return 'Device is busy in another app';
  return (err && err.message) || 'Could not open source';
}

export async function listDevices() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    return {
      cameras: devs.filter((d) => d.kind === 'videoinput'),
      mics: devs.filter((d) => d.kind === 'audioinput'),
    };
  } catch (_) {
    return { cameras: [], mics: [] };
  }
}
