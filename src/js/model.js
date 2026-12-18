// Scene / layer data model. Layout lives in a fixed 1920x1080 logical space;
// the output resolution only changes how sharp it is rendered.
export const LW = 1920;
export const LH = 1080;

export const uid = () => Math.random().toString(36).slice(2, 10);

export const FILTER_PRESETS = {
  none: { label: 'Natural', brightness: 1, contrast: 1, saturation: 1, warmth: 0, soften: 0 },
  bright: { label: 'Bright', brightness: 1.2, contrast: 1.04, saturation: 1.08, warmth: 0.08, soften: 0.15 },
  warm: { label: 'Warm', brightness: 1.06, contrast: 1.04, saturation: 1.1, warmth: 0.4, soften: 0.1 },
  cool: { label: 'Cool', brightness: 1.04, contrast: 1.06, saturation: 0.96, warmth: -0.35, soften: 0 },
  vivid: { label: 'Vivid', brightness: 1.04, contrast: 1.14, saturation: 1.35, warmth: 0.05, soften: 0 },
  soft: { label: 'Soft glow', brightness: 1.1, contrast: 0.96, saturation: 1.02, warmth: 0.15, soften: 0.5 },
  mono: { label: 'B & W', brightness: 1.04, contrast: 1.12, saturation: 0, warmth: 0, soften: 0 },
};

export const BOARD_COLORS = [
  { name: 'Paper', value: '#f7f6f2' },
  { name: 'White', value: '#ffffff' },
  { name: 'Chalk', value: '#1f3a2e' },
  { name: 'Slate', value: '#1b1f27' },
  { name: 'Black', value: '#0a0a0c' },
  { name: 'Navy', value: '#14213d' },
  { name: 'Cream', value: '#fff6e0' },
  { name: 'Mint', value: '#e8f6ef' },
];

const TYPE_NAMES = { display: 'Screen', camera: 'Camera', image: 'Image', color: 'Color block', text: 'Text' };

export function newLayer(type, props = {}, box = {}) {
  const base = {
    id: uid(),
    type,
    name: props.name || TYPE_NAMES[type],
    visible: true,
    locked: false,
    x: 0, y: 0, w: LW, h: LH,
    opacity: 1,
    props: {},
  };
  delete props.name;
  if (type === 'camera') {
    Object.assign(base, { w: 440, h: 440, x: LW - 440 - 48, y: LH - 440 - 48 });
    base.props = {
      deviceId: 'default', res: '1080', shape: 'circle', radius: 28, border: 4,
      borderColor: '#ffffff', shadow: true, mirror: true, filter: 'none',
      ...FILTER_PRESETS.none, zoom: 1,
    };
    delete base.props.label;
  } else if (type === 'display') {
    base.props = { sourceId: null, sourceName: '', fit: 'contain', radius: 0 };
  } else if (type === 'image') {
    Object.assign(base, { w: 640, h: 360, x: (LW - 640) / 2, y: (LH - 360) / 2 });
    base.props = { src: null, fit: 'contain', radius: 0 };
  } else if (type === 'color') {
    Object.assign(base, { w: 600, h: 140, x: 60, y: LH - 200 });
    base.props = { color: '#7c6cff', radius: 20 };
  } else if (type === 'text') {
    Object.assign(base, { w: 760, h: 110, x: 60, y: LH - 170 });
    base.props = {
      text: 'Your name', sub: 'Topic of today’s class', color: '#ffffff',
      bg: 'rgba(15,17,24,0.78)', accent: '#7c6cff', size: 44,
    };
  }
  Object.assign(base.props, props);
  Object.assign(base, box);
  return base;
}

export function newScene(name, layers = [], opts = {}) {
  return {
    id: uid(),
    name,
    background: opts.background || '#0d1017',
    pattern: opts.pattern || 'none',
    layers,
  };
}

export const SCENE_TEMPLATES = [
  {
    id: 'screen-cam',
    name: 'Screen + Camera',
    desc: 'Share a screen or window with your camera in the corner',
    icon: 'monitor',
    make: () => newScene('Screen + Camera', [
      newLayer('display'),
      newLayer('camera', {}, { w: 360, h: 360, x: LW - 360 - 40, y: LH - 360 - 40 }),
    ]),
  },
  {
    id: 'screen',
    name: 'Screen only',
    desc: 'Just your screen, window or slides',
    icon: 'window',
    make: () => newScene('Screen', [newLayer('display')]),
  },
  {
    id: 'camera',
    name: 'Camera',
    desc: 'Full-frame camera for talking head intros',
    icon: 'camera',
    make: () => newScene('Camera', [
      newLayer('camera', { shape: 'rect', border: 0, shadow: false }, { x: 0, y: 0, w: LW, h: LH }),
    ]),
  },
  {
    id: 'whiteboard',
    name: 'Whiteboard',
    desc: 'Blank board to write on with your pen tablet',
    icon: 'board',
    make: () => newScene('Whiteboard', [
      newLayer('camera', {}, { w: 300, h: 300, x: LW - 300 - 36, y: 36 }),
    ], { background: '#f7f6f2', pattern: 'grid' }),
  },
  {
    id: 'chalkboard',
    name: 'Chalkboard',
    desc: 'Dark green board, great for maths',
    icon: 'board',
    make: () => newScene('Chalkboard', [
      newLayer('camera', {}, { w: 300, h: 300, x: LW - 300 - 36, y: 36 }),
    ], { background: '#1f3a2e', pattern: 'none' }),
  },
  {
    id: 'blank',
    name: 'Blank scene',
    desc: 'Start empty and add sources yourself',
    icon: 'layers',
    make: () => newScene('New scene', []),
  },
];

export function defaultScenes() {
  return [
    SCENE_TEMPLATES[0].make(),
    SCENE_TEMPLATES[2].make(),
    SCENE_TEMPLATES[3].make(),
    SCENE_TEMPLATES[4].make(),
  ];
}

export const DEFAULT_SETTINGS = {
  width: 1920,
  height: 1080,
  fps: 30,
  quality: 'high',
  format: 'mp4',
  outDir: null,
  micId: 'default',
  micMuted: false,
  micGainDb: 0,
  voice: 'podcast',
  noise: true,
  gateDb: -52,
  monitor: false,
  desktopAudio: false,
  desktopGainDb: 0,
  transition: 'fade',
  stream: { service: 'youtube', url: 'rtmp://a.rtmp.youtube.com/live2', videoKbps: 4500 },
};

export const STREAM_SERVICES = {
  youtube: { name: 'YouTube', url: 'rtmp://a.rtmp.youtube.com/live2' },
  facebook: { name: 'Facebook', url: 'rtmps://live-api-s.facebook.com:443/rtmp' },
  twitch: { name: 'Twitch', url: 'rtmp://live.twitch.tv/app' },
  custom: { name: 'Custom RTMP', url: '' },
};

export function bitrateFor(settings) {
  const base = { standard: 8000, high: 16000, ultra: 30000 }[settings.quality] || 16000;
  const pixels = (settings.width * settings.height) / (1920 * 1080);
  const fpsMul = settings.fps >= 60 ? 1.5 : 1;
  return Math.round(base * Math.max(0.6, pixels) * fpsMul);
}
