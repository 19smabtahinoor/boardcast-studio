// Boardcast Studio — Electron main process
const {
  app, BrowserWindow, ipcMain, desktopCapturer, dialog, shell, globalShortcut,
  screen, systemPreferences, protocol, net, safeStorage, session, Notification,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const isMac = process.platform === 'darwin';
const ROOT = __dirname;
if (process.env.BOARDCAST_USERDATA) app.setPath('userData', process.env.BOARDCAST_USERDATA);

// ---------- ffmpeg binary ----------
function ffmpegPath() {
  try {
    let p = require('ffmpeg-static');
    if (p && p.includes('app.asar')) p = p.replace('app.asar', 'app.asar.unpacked');
    if (p && fs.existsSync(p)) return p;
  } catch (_) { /* fall through */ }
  return 'ffmpeg'; // fall back to a system ffmpeg on PATH
}

// ---------- custom protocol so ES modules, fetch() and AudioWorklets work ----------
protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);

// Chromium flags that help capture / encoding quality
// ScreenCaptureKit lets macOS keep capturing a window that sits on another desktop (Space) or in full screen.
app.commandLine.appendSwitch('enable-features', 'MacLoopbackAudioForScreenShare,PlatformHEVCEncoderSupport,ScreenCaptureKitMacWindow,ScreenCaptureKitMacScreen');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

let mainWin = null;
let overlayWin = null;

// ---------- persistent store ----------
const storeFile = () => path.join(app.getPath('userData'), 'studio.json');
function readStore() {
  try { return JSON.parse(fs.readFileSync(storeFile(), 'utf8')); } catch (_) { return null; }
}
function writeStore(data) {
  const tmp = storeFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, storeFile());
}
const secretFile = () => path.join(app.getPath('userData'), 'secret.bin');

function defaultOutDir() {
  const dir = path.join(app.getPath('videos'), 'Boardcast');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  return dir;
}

// ---------- windows ----------
function createMainWindow() {
  mainWin = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0b0d12',
    show: false,
    title: 'Boardcast Studio',
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    trafficLightPosition: isMac ? { x: 16, y: 15 } : undefined,
    titleBarOverlay: isMac ? undefined : { color: '#0b0d12', symbolColor: '#c9cfdb', height: 44 },
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // keep compositing while minimized or hidden
    },
  });
  mainWin.loadURL('app://bundle/src/index.html');
  mainWin.once('ready-to-show', () => mainWin.show());
  mainWin.on('closed', () => {
    mainWin = null;
    if (overlayWin) overlayWin.close();
  });

  // Dev self-check: BOARDCAST_SNAPSHOT=path saves a screenshot of the UI and quits.
  if (process.env.BOARDCAST_SNAPSHOT && !app.isPackaged) {
    mainWin.webContents.on('console-message', (_e, level, msg, line, src) => {
      console.log(`[renderer:${level}] ${msg} (${src}:${line})`);
    });
    mainWin.webContents.once('did-finish-load', () => {
      if (process.env.BOARDCAST_TEST_JS) {
        setTimeout(() => mainWin.webContents.executeJavaScript(fs.readFileSync(process.env.BOARDCAST_TEST_JS, 'utf8')).catch((e) => console.log('test error', e)), 3000);
      }
      setTimeout(async () => {
        const img = await mainWin.webContents.capturePage();
        fs.writeFileSync(process.env.BOARDCAST_SNAPSHOT, img.toPNG());
        app.quit();
      }, Number(process.env.BOARDCAST_SNAPSHOT_DELAY || 4000));
    });
  }
}

function createOverlay(displayId) {
  if (overlayWin) { overlayWin.focus(); return; }
  const displays = screen.getAllDisplays();
  const d = displays.find((x) => String(x.id) === String(displayId)) || screen.getPrimaryDisplay();
  const { x, y, width, height } = d.bounds;
  overlayWin = new BrowserWindow({
    x, y, width, height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    hasShadow: false,
    skipTaskbar: true,
    focusable: true,
    fullscreenable: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWin.loadURL('app://bundle/src/overlay.html');
  if (process.env.BOARDCAST_SNAPSHOT && !app.isPackaged) {
    overlayWin.webContents.on('console-message', (_e, level, msg) => console.log(`[overlay:${level}] ${msg}`));
    overlayWin.webContents.once('did-finish-load', () => setTimeout(async () => {
      const img = await overlayWin.webContents.capturePage();
      fs.writeFileSync(process.env.BOARDCAST_SNAPSHOT.replace(/\.png$/, '-overlay.png'), img.resize({ width: 1280 }).toPNG());
    }, 1500));
  }
  overlayWin.on('closed', () => {
    overlayWin = null;
    if (mainWin) mainWin.webContents.send('overlay:state', false);
  });
  if (mainWin) mainWin.webContents.send('overlay:state', true);
}

// ---------- global hotkeys (work while you present in other apps) ----------
function registerHotkeys() {
  const send = (action, data) => { if (mainWin) mainWin.webContents.send('hotkey', action, data); };
  const mod = 'CommandOrControl+Alt';
  for (let i = 1; i <= 9; i++) globalShortcut.register(`${mod}+${i}`, () => send(`scene:${i}`));
  globalShortcut.register(`${mod}+R`, () => send('record:toggle'));
  globalShortcut.register(`${mod}+P`, () => send('record:pause'));
  globalShortcut.register(`${mod}+D`, () => {
    if (overlayWin) overlayWin.close(); else createOverlay();
  });
  globalShortcut.register(`${mod}+S`, () => send('source:next'));
  globalShortcut.register(`${mod}+Shift+S`, () => send('source:prev'));
  globalShortcut.register(`${mod}+W`, async () => {
    const win = await frontWindow().catch(() => null);
    const key = isMac ? '⌘⌥S' : 'Ctrl+Alt+S';
    if (!win) { notify('No window found', 'Click the window you want to share, then try again.'); return; }
    send('source:add', win);
    notify('Added to quick switch', `${win.name}\nPress ${key} to switch between your windows.`);
  });
  globalShortcut.register(`${mod}+M`, () => send('mic:toggle'));
  globalShortcut.register(`${mod}+L`, () => send('stream:toggle'));
}

// ---------- recording: chunks to a temp file, then ffmpeg to a clean MP4/WebM ----------
const recordings = new Map(); // id -> { tmp, stream, queue }

function runFfmpeg(args, onLine) {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath(), args, { windowsHide: true });
    let tail = '';
    p.stderr.on('data', (d) => {
      const s = d.toString();
      tail = (tail + s).slice(-4000);
      if (onLine) onLine(s);
    });
    p.on('error', (err) => resolve({ ok: false, log: String(err) }));
    p.on('close', (code) => resolve({ ok: code === 0, log: tail }));
  });
}

ipcMain.handle('rec:start', (_e, { ext }) => {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmp = path.join(os.tmpdir(), `boardcast-${id}.${ext || 'webm'}`);
  const stream = fs.createWriteStream(tmp);
  recordings.set(id, { tmp, stream });
  return id;
});

ipcMain.handle('rec:chunk', (_e, id, buf) => new Promise((resolve) => {
  const r = recordings.get(id);
  if (!r) return resolve(false);
  r.stream.write(Buffer.from(buf), () => resolve(true));
}));

ipcMain.handle('rec:finish', async (_e, id, opts) => {
  const r = recordings.get(id);
  if (!r) return { ok: false, error: 'Unknown recording' };
  recordings.delete(id);
  await new Promise((res) => r.stream.end(res));

  const outDir = opts.outDir && fs.existsSync(opts.outDir) ? opts.outDir : defaultOutDir();
  const stamp = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const name = `Boardcast ${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())} ` +
    `${pad(stamp.getHours())}-${pad(stamp.getMinutes())}-${pad(stamp.getSeconds())}`;
  const format = opts.format === 'webm' ? 'webm' : 'mp4';
  const out = path.join(outDir, `${name}.${format}`);
  const send = (pct) => { if (mainWin) mainWin.webContents.send('rec:progress', pct); };

  let attempts;
  if (format === 'mp4') {
    const copyVideo = opts.videoCodec === 'h264';
    attempts = [
      // 1) H.264 recorded natively: copy video losslessly, high quality AAC audio, fast-start
      ...(copyVideo ? [['-y', '-fflags', '+genpts', '-i', r.tmp, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', out]] : []),
      // 2) Re-encode at visually lossless quality
      ['-y', '-i', r.tmp, '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', out],
    ];
  } else {
    attempts = [['-y', '-i', r.tmp, '-c', 'copy', out]];
  }

  for (const args of attempts) {
    const res = await runFfmpeg(args, (s) => {
      const m = /time=(\d+):(\d+):(\d+\.\d+)/.exec(s);
      if (m && opts.durationSec) {
        const t = (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
        send(Math.min(99, Math.round((t / opts.durationSec) * 100)));
      }
    });
    if (res.ok && fs.existsSync(out) && fs.statSync(out).size > 0) {
      fs.unlink(r.tmp, () => {});
      send(100);
      return { ok: true, path: out };
    }
  }
  // ffmpeg failed: keep the raw file so nothing is ever lost
  const raw = path.join(outDir, `${name} (raw).${path.extname(r.tmp).slice(1)}`);
  try { fs.copyFileSync(r.tmp, raw); fs.unlink(r.tmp, () => {}); } catch (_) {}
  return { ok: true, path: raw, warning: 'Saved the raw recording (conversion was not possible).' };
});

ipcMain.handle('rec:abort', (_e, id) => {
  const r = recordings.get(id);
  if (!r) return;
  recordings.delete(id);
  r.stream.end(() => fs.unlink(r.tmp, () => {}));
});

// ---------- live streaming: WebM chunks -> ffmpeg -> RTMP(S) ----------
let streamProc = null;

ipcMain.handle('stream:start', (_e, cfg) => {
  if (streamProc) return { ok: false, error: 'Already live' };
  const url = String(cfg.url || '').trim().replace(/\/+$/, '');
  const key = String(cfg.key || '').trim();
  if (!/^rtmps?:\/\//i.test(url)) return { ok: false, error: 'Stream URL must start with rtmp:// or rtmps://' };
  const target = key ? `${url}/${key}` : url;
  const fps = cfg.fps || 30;
  const vb = `${cfg.videoKbps || 4500}k`;
  const args = [
    '-hide_banner', '-loglevel', 'info',
    '-fflags', '+genpts+nobuffer', '-thread_queue_size', '1024',
    '-f', 'webm', '-i', 'pipe:0',
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'high',
    '-pix_fmt', 'yuv420p', '-r', String(fps), '-g', String(fps * 2), '-keyint_min', String(fps * 2),
    '-sc_threshold', '0', '-b:v', vb, '-maxrate', vb, '-bufsize', `${(cfg.videoKbps || 4500) * 2}k`,
    '-c:a', 'aac', '-b:a', `${cfg.audioKbps || 160}k`, '-ar', '48000', '-ac', '2',
    '-f', 'flv', target,
  ];
  try {
    streamProc = spawn(ffmpegPath(), args, { windowsHide: true });
  } catch (err) {
    return { ok: false, error: String(err) };
  }
  let tail = '';
  let announced = false;
  streamProc.stderr.on('data', (d) => {
    tail = (tail + d.toString()).slice(-3000);
    if (!announced && /frame=\s*\d+/.test(tail)) {
      announced = true;
      if (mainWin) mainWin.webContents.send('stream:status', { state: 'live' });
    }
    const m = /bitrate=\s*([\d.]+)kbits/.exec(d.toString());
    if (m && mainWin) mainWin.webContents.send('stream:status', { state: 'stats', kbps: Number(m[1]) });
  });
  streamProc.stdin.on('error', () => {});
  streamProc.on('error', (err) => {
    if (mainWin) mainWin.webContents.send('stream:status', { state: 'error', error: String(err) });
  });
  streamProc.on('close', (code) => {
    const wasError = code !== 0 && code !== 255;
    if (mainWin) {
      mainWin.webContents.send('stream:status', wasError
        ? { state: 'error', error: lastUsefulLine(tail) }
        : { state: 'ended' });
    }
    streamProc = null;
  });
  return { ok: true };
});

function lastUsefulLine(log) {
  const lines = log.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hit = lines.reverse().find((l) => /error|failed|refused|denied|invalid|not found|timed out/i.test(l));
  return hit || lines[0] || 'Streaming stopped unexpectedly';
}

ipcMain.handle('stream:chunk', (_e, buf) => new Promise((resolve) => {
  if (!streamProc || !streamProc.stdin.writable) return resolve(false);
  streamProc.stdin.write(Buffer.from(buf), () => resolve(true));
}));

ipcMain.handle('stream:stop', () => {
  if (!streamProc) return;
  try { streamProc.stdin.end(); } catch (_) {}
  const p = streamProc;
  setTimeout(() => { try { p.kill('SIGINT'); } catch (_) {} }, 1500);
});

// ---------- misc IPC ----------
ipcMain.handle('app:info', () => ({
  platform: process.platform,
  version: app.getVersion(),
  outDir: defaultOutDir(),
  ffmpeg: ffmpegPath(),
}));

function ownSourceIds() {
  const ids = new Set();
  for (const w of BrowserWindow.getAllWindows()) { try { ids.add(w.getMediaSourceId()); } catch (_) {} }
  return ids;
}
const isOwnSource = (s, own) => own.has(s.id) || /^Boardcast Studio$/.test(s.name) || s.name === 'Boardcast Overlay';
const mapSource = (s) => ({
  id: s.id,
  name: s.name,
  kind: s.id.startsWith('screen') ? 'screen' : 'window',
  displayId: s.display_id,
  thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : null,
  icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
});

ipcMain.handle('sources:list', async () => {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 400, height: 225 },
    fetchWindowIcons: true,
  });
  const own = ownSourceIds();
  return sources.filter((s) => !isOwnSource(s, own)).map(mapSource);
});

// The window list comes front-to-back, so the first one that isn't ours is the window you're looking at.
async function frontWindow() {
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 400, height: 225 } });
  const own = ownSourceIds();
  const s = sources.find((x) => x.name && !isOwnSource(x, own));
  return s ? mapSource(s) : null;
}

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
}

ipcMain.handle('store:load', () => readStore());
ipcMain.handle('store:save', (_e, data) => { writeStore(data); return true; });

ipcMain.handle('secret:get', () => {
  try {
    const buf = fs.readFileSync(secretFile());
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8');
  } catch (_) { return ''; }
});
ipcMain.handle('secret:set', (_e, value) => {
  const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(value || '') : Buffer.from(value || '');
  fs.writeFileSync(secretFile(), data);
  return true;
});

ipcMain.handle('dialog:folder', async () => {
  const r = await dialog.showOpenDialog(mainWin, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('dialog:image', async () => {
  const r = await dialog.showOpenDialog(mainWin, {
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'] }],
  });
  if (r.canceled) return null;
  const file = r.filePaths[0];
  const ext = path.extname(file).slice(1).toLowerCase();
  const mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  return { name: path.basename(file), dataUrl: `data:${mime};base64,${fs.readFileSync(file).toString('base64')}` };
});

ipcMain.handle('shell:show', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('shell:open', (_e, p) => shell.openPath(p));

ipcMain.handle('overlay:toggle', (_e, displayId) => {
  if (overlayWin) { overlayWin.close(); return false; }
  createOverlay(displayId);
  return true;
});
ipcMain.handle('overlay:passthrough', (_e, on) => {
  if (!overlayWin) return;
  overlayWin.setIgnoreMouseEvents(!!on, { forward: true });
});
ipcMain.handle('overlay:close', () => { if (overlayWin) overlayWin.close(); });

ipcMain.handle('perm:status', () => {
  if (!isMac) return { screen: 'granted', camera: 'granted', microphone: 'granted' };
  return {
    screen: systemPreferences.getMediaAccessStatus('screen'),
    camera: systemPreferences.getMediaAccessStatus('camera'),
    microphone: systemPreferences.getMediaAccessStatus('microphone'),
  };
});
ipcMain.handle('perm:openScreenSettings', () => {
  if (isMac) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
});

// ---------- lifecycle ----------
if (process.platform === 'win32') app.setAppUserModelId('app.boardcast.studio');

app.whenReady().then(async () => {
  protocol.handle('app', (req) => {
    const { pathname } = new URL(req.url);
    const file = path.normalize(path.join(ROOT, decodeURIComponent(pathname)));
    if (!file.startsWith(ROOT)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });

  const allow = new Set(['media', 'display-capture', 'mediaKeySystem', 'fullscreen', 'clipboard-sanitized-write']);
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(allow.has(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => allow.has(perm));

  if (isMac) {
    try { await systemPreferences.askForMediaAccess('camera'); } catch (_) {}
    try { await systemPreferences.askForMediaAccess('microphone'); } catch (_) {}
  }

  createMainWindow();
  registerHotkeys();

  app.on('activate', () => { if (!mainWin) createMainWindow(); });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (streamProc) try { streamProc.kill('SIGINT'); } catch (_) {}
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});
