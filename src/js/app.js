// Boardcast Studio — renderer entry point.
import { icon } from './icons.js';
import {
  LW, LH, newLayer, newScene, SCENE_TEMPLATES, defaultScenes, DEFAULT_SETTINGS,
  FILTER_PRESETS, BOARD_COLORS, STREAM_SERVICES, bitrateFor, uid,
} from './model.js';
import { Compositor, handlePoints, hitLayer, HANDLES } from './compositor.js';
import { MediaManager, listDevices } from './media.js';
import { Annotator, eventPoints } from './annotator.js';
import { AudioEngine, VOICE_PRESETS } from './audio.js';
import { Recorder, Streamer } from './output.js';
import {
  h, toast, openModal, closeModal, modalOpen, confirmModal, popMenu, seg, slider, toggle, row, select, fmtTime,
} from './ui.js';

const $ = (id) => document.getElementById(id);
const api = window.studio;
const INK = ['#ff3b5c', '#ffb020', '#2fd27a', '#3aa0ff', '#b46bff', '#ffffff', '#16181d'];

// ================= state =================
const state = {
  info: null,
  settings: structuredClone(DEFAULT_SETTINGS),
  scenes: [],
  activeId: null,
  selectedLayerId: null,
  tool: 'select',
  lastDrawTool: 'pen',
  color: INK[0],
  size: 6,
  streamKey: '',
  devices: { cameras: [], mics: [] },
};
const annotators = new Map();
const thumbs = new WeakMap(); // scene -> thumbnail canvas (kept out of saved data)
const media = new MediaManager();
const audio = new AudioEngine();
const recorder = new Recorder();
const streamer = new Streamer();
let compositor;

const activeScene = () => state.scenes.find((s) => s.id === state.activeId) || state.scenes[0];
const selectedLayer = () => activeScene()?.layers.find((l) => l.id === state.selectedLayerId) || null;
const busy = () => recorder.state !== 'idle' || streamer.state !== 'idle';

// Drawings belong to the scene, and to the source on screen when the scene has a quick-switch list:
// switch back to your slides and the notes you wrote on them are still there.
function annKey(scene) {
  const l = scene.layers.find((x) => x.type === 'display' && x.props.switchList?.length > 1);
  return l && l.props.sourceId ? `${scene.id}|${l.props.sourceId}` : scene.id;
}

function annotatorFor(scene, create = true) {
  const key = annKey(scene);
  let a = annotators.get(key);
  if (!a && create) {
    a = new Annotator({ width: LW, height: LH, scale: state.settings.width / LW });
    a.color = state.color;
    a.size = state.size;
    a.onTextRequest = openTextEntry;
    annotators.set(key, a);
  }
  return a;
}

// ================= persistence =================
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    api.saveStore({ v: 1, settings: state.settings, scenes: state.scenes, activeId: state.activeId });
  }, 400);
}

// ================= boot =================
async function boot() {
  state.info = await api.info();
  document.documentElement.classList.add(`platform-${state.info.platform}`);
  if (state.info.platform === 'darwin') $('mod-key').textContent = '⌘';

  const stored = await api.loadStore();
  const firstRun = !stored || !stored.scenes || !stored.scenes.length;
  if (!firstRun) {
    state.settings = { ...structuredClone(DEFAULT_SETTINGS), ...stored.settings, stream: { ...DEFAULT_SETTINGS.stream, ...(stored.settings?.stream || {}) } };
    state.scenes = stored.scenes;
    state.activeId = stored.activeId;
  } else {
    state.scenes = defaultScenes();
  }
  if (!state.activeId || !state.scenes.find((s) => s.id === state.activeId)) state.activeId = state.scenes[0].id;
  state.streamKey = await api.getSecret();

  compositor = new Compositor($('program'), { media, annotatorFor });
  compositor.setResolution(state.settings.width, state.settings.height);
  compositor.setScene(activeScene(), false);
  media.onUpdate = (entry) => { renderLayers(); renderSwitcher(); if (entry.error) maybeWarnPermission(entry.error); };

  setupStatic();
  setupStage();
  setupToolbar();
  setupDock();
  setupHotkeys();
  fitStage();
  new ResizeObserver(fitStage).observe($('stage-wrap'));
  renderAll();
  syncMedia();
  startTicker();

  state.devices = await listDevices();
  navigator.mediaDevices.addEventListener('devicechange', async () => {
    state.devices = await listDevices();
    renderMicName();
    renderProps();
  });

  try {
    await audio.init(state.settings);
  } catch (err) {
    console.error(err);
    toast('Audio engine failed to start', { type: 'err', sub: String(err.message || err) });
  }
  state.devices = await listDevices();
  renderMicName();
  renderAudioUI();
  if (audio.micError) toast(audio.micError, { type: 'warn', sub: 'Check your microphone permission in system settings.' });

  if (firstRun) await autoPickScreen();
}

async function autoPickScreen() {
  try {
    const sources = await api.listSources();
    const screen = sources.find((s) => s.kind === 'screen');
    if (!screen) return;
    for (const sc of state.scenes) {
      for (const l of sc.layers) {
        if (l.type === 'display' && !l.props.sourceId) {
          l.props.sourceId = screen.id;
          l.props.sourceName = screen.name;
          l.props.thumb = screen.thumb;
        }
      }
    }
    syncMedia();
    renderAll();
    save();
  } catch (_) { /* permission not granted yet */ }
}

let warnedPerm = false;
async function maybeWarnPermission(msg) {
  if (warnedPerm || !/permission/i.test(msg)) return;
  warnedPerm = true;
  const isMac = state.info.platform === 'darwin';
  toast(msg, {
    type: 'warn',
    timeout: 9000,
    sub: isMac ? 'Allow Boardcast Studio in System Settings › Privacy & Security, then restart the app.' : 'Allow access in your system privacy settings.',
    actions: isMac ? [{ label: 'Open settings', fn: () => api.perms.openScreenSettings() }] : [],
  });
}

function syncMedia() {
  // Sources in a quick-switch list stay open, so switching is instant.
  const all = state.scenes.flatMap((s) => s.layers.flatMap((l) => (l.type === 'display' && l.props.switchList
    ? [l, ...l.props.switchList.map((e) => ({ type: 'display', props: { sourceId: e.sourceId } }))]
    : [l])));
  media.sync(all);
}

// ================= render loop =================
function startTicker() {
  // A worker clock keeps frames flowing even when the window is minimized.
  const src = `let t=null;onmessage=(e)=>{clearInterval(t);t=setInterval(()=>postMessage(0),e.data)}`;
  const worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'application/javascript' })));
  const setRate = () => worker.postMessage(1000 / state.settings.fps);
  worker.onmessage = tick;
  setRate();
  state.setTickRate = setRate;
}

let lastMeter = 0;
let lastThumbs = 0;
function tick() {
  compositor.render();
  drawUILayer();
  const now = performance.now();
  if (now - lastMeter > 45) { lastMeter = now; updateMeters(); updateTimers(); }
  if (now - lastThumbs > 700) { lastThumbs = now; renderThumbs(); }
}

// ================= stage sizing =================
let view = { w: 0, h: 0, scale: 1 };
function fitStage() {
  const wrap = $('stage-wrap');
  const cs = getComputedStyle(wrap);
  const aw = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const ah = wrap.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const ratio = LW / LH;
  let w = aw, hgt = aw / ratio;
  if (hgt > ah) { hgt = ah; w = ah * ratio; }
  w = Math.floor(w); hgt = Math.floor(hgt);
  const stage = $('stage');
  stage.style.width = `${w}px`;
  stage.style.height = `${hgt}px`;
  const ui = $('ui-layer');
  const dpr = window.devicePixelRatio || 1;
  ui.width = Math.round(w * dpr);
  ui.height = Math.round(hgt * dpr);
  view = { w, h: hgt, scale: w / LW, dpr };
}

// ================= static wiring =================
function setupStatic() {
  $('btn-settings').innerHTML = icon('settings');
  $('btn-shortcuts').innerHTML = icon('keyboard');
  $('btn-add-scene').innerHTML = icon('plus');
  document.querySelectorAll('[data-ic]').forEach((el) => { el.innerHTML = icon(el.dataset.ic); });
  $('btn-settings').onclick = () => openSettings('output');
  $('btn-shortcuts').onclick = openShortcuts;
  $('btn-add-scene').onclick = openSceneTemplates;

  const menu = $('add-menu');
  $('btn-add-source').onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target) && e.target !== $('btn-add-source')) menu.hidden = true; });
  menu.querySelectorAll('[data-add]').forEach((b) => {
    b.onclick = () => { menu.hidden = true; addSource(b.dataset.add); };
  });

  window.addEventListener('beforeunload', (e) => {
    if (busy()) {
      e.preventDefault();
      e.returnValue = false;
      toast('Stop the recording or stream before closing', { type: 'warn' });
    }
  });
}

function renderAll() {
  renderScenes();
  renderLayers();
  renderProps();
  updateResPill();
  $('stage-chip').textContent = activeScene()?.name || '';
  renderSwitcher();
}

function updateResPill() {
  const s = state.settings;
  const label = s.height >= 2160 ? '4K' : `${s.height}p`;
  $('pill-res').textContent = `${label} · ${s.fps} fps`;
}

// ================= scenes =================
function renderScenes() {
  const list = $('scene-list');
  list.innerHTML = '';
  state.scenes.forEach((sc, i) => {
    const thumb = h('canvas', { width: 384, height: 216 });
    const name = h('span', { class: 'scene-name' }, sc.name);
    const more = h('button', { class: 'icon-btn sm scene-more', html: icon('dots'), title: 'Scene options' });
    const item = h('div', { class: `scene ${sc.id === state.activeId ? 'active' : ''}`, 'data-id': sc.id },
      thumb,
      h('div', { class: 'scene-meta' }, h('span', { class: 'scene-key' }, i < 9 ? String(i + 1) : '·'), name, more));
    item.onclick = (e) => { if (!more.contains(e.target) && name.contentEditable !== 'true') switchScene(sc.id); };
    name.ondblclick = () => renameScene(sc, name);
    more.onclick = (e) => {
      e.stopPropagation();
      popMenu(more, [
        { label: 'Rename', icon: 'edit', fn: () => renameScene(sc, name) },
        { label: 'Duplicate', icon: 'copy', fn: () => duplicateScene(sc) },
        { label: 'Move up', icon: 'up', fn: () => moveScene(sc, -1) },
        { label: 'Move down', icon: 'down', fn: () => moveScene(sc, 1) },
        { label: 'Delete', icon: 'trash', danger: true, fn: () => deleteScene(sc) },
      ]);
    };
    thumbs.set(sc, thumb);
    list.appendChild(item);
  });
  renderThumbs();
}

function renderThumbs() {
  for (const sc of state.scenes) {
    const c = thumbs.get(sc);
    if (!c || !c.isConnected) continue;
    const ctx = c.getContext('2d');
    ctx.setTransform(c.width / LW, 0, 0, c.height / LH, 0, 0);
    compositor.drawScene(ctx, sc);
  }
}

function switchScene(id) {
  if (id === state.activeId) return;
  const sc = state.scenes.find((s) => s.id === id);
  if (!sc) return;
  closeTextEntry(true);
  state.activeId = id;
  state.selectedLayerId = null;
  compositor.setScene(sc, state.settings.transition !== 'cut');
  document.querySelectorAll('.scene').forEach((el) => el.classList.toggle('active', el.dataset.id === id));
  renderLayers();
  renderProps();
  $('stage-chip').textContent = sc.name;
  renderSwitcher();
  save();
}

function renameScene(sc, el) {
  el.contentEditable = 'true';
  el.focus();
  document.getSelection().selectAllChildren(el);
  const done = () => {
    el.contentEditable = 'false';
    sc.name = el.textContent.trim() || sc.name;
    el.textContent = sc.name;
    if (sc.id === state.activeId) $('stage-chip').textContent = sc.name;
    save();
  };
  el.onblur = done;
  el.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); el.blur(); } if (e.key === 'Escape') { el.textContent = sc.name; el.blur(); } };
}

function duplicateScene(sc) {
  const copy = structuredClone(sc);
  copy.id = uid();
  copy.name = `${sc.name} copy`;
  copy.layers.forEach((l) => { l.id = uid(); });
  state.scenes.splice(state.scenes.indexOf(sc) + 1, 0, copy);
  syncMedia();
  renderScenes();
  save();
}

function moveScene(sc, dir) {
  const i = state.scenes.indexOf(sc);
  const j = i + dir;
  if (j < 0 || j >= state.scenes.length) return;
  [state.scenes[i], state.scenes[j]] = [state.scenes[j], state.scenes[i]];
  renderScenes();
  save();
}

async function deleteScene(sc) {
  if (state.scenes.length <= 1) { toast('You need at least one scene', { type: 'warn' }); return; }
  if (!await confirmModal('Delete scene?', `“${sc.name}” and its drawings will be removed.`, 'Delete', true)) return;
  const i = state.scenes.indexOf(sc);
  state.scenes.splice(i, 1);
  for (const k of [...annotators.keys()]) if (k === sc.id || k.startsWith(`${sc.id}|`)) annotators.delete(k);
  if (state.activeId === sc.id) {
    state.activeId = state.scenes[Math.max(0, i - 1)].id;
    compositor.setScene(activeScene(), false);
  }
  syncMedia();
  renderAll();
  save();
}

function openSceneTemplates() {
  const grid = h('div', { class: 'tpl-grid' }, SCENE_TEMPLATES.map((t) => h('button', {
    class: 'tpl',
    onclick: () => {
      closeModal();
      const sc = t.make();
      // reuse the screen already chosen elsewhere so the scene is ready instantly
      const known = state.scenes.flatMap((s) => s.layers).find((l) => l.type === 'display' && l.props.sourceId);
      sc.layers.forEach((l) => { if (l.type === 'display' && known) Object.assign(l.props, { sourceId: known.props.sourceId, sourceName: known.props.sourceName, thumb: known.props.thumb }); });
      const cam = state.scenes.flatMap((s) => s.layers).find((l) => l.type === 'camera');
      sc.layers.forEach((l) => { if (l.type === 'camera' && cam) l.props.deviceId = cam.props.deviceId; });
      state.scenes.push(sc);
      syncMedia();
      renderScenes();
      switchScene(sc.id);
      if (sc.layers.some((l) => l.type === 'display' && !l.props.sourceId)) {
        state.selectedLayerId = sc.layers.find((l) => l.type === 'display').id;
        pickSource(selectedLayer());
      }
    },
  }, h('div', { class: 'tic', html: icon(t.icon) }), h('b', {}, t.name), h('small', {}, t.desc))));
  openModal({ title: 'New scene', sub: 'Pick a starting layout. You can change everything later.', body: grid });
}

// ================= sources / layers =================
const LAYER_ICONS = { display: 'monitor', camera: 'camera', image: 'image', text: 'text', color: 'square' };

function layerSubtitle(l) {
  const m = media.get(l);
  if (m && m.error) return m.error;
  if (l.type === 'display') return l.props.sourceName || 'No source selected';
  if (l.type === 'camera') {
    const d = state.devices.cameras.find((c) => c.deviceId === l.props.deviceId);
    return d ? d.label : 'Default camera';
  }
  if (l.type === 'text') return l.props.text;
  if (l.type === 'image') return l.props.fileName || 'Image';
  return l.props.color;
}

function renderLayers() {
  const sc = activeScene();
  const list = $('layer-list');
  list.innerHTML = '';
  if (!sc) return;
  if (!sc.layers.length) {
    list.appendChild(h('div', { class: 'empty' }, 'No sources yet. Click ', h('b', {}, 'Add'), ' to share a screen, camera or image.'));
    return;
  }
  [...sc.layers].reverse().forEach((l) => {
    const item = h('div', { class: `layer ${l.id === state.selectedLayerId ? 'active' : ''} ${l.visible ? '' : 'hidden'}` },
      h('div', { class: 'lic', html: icon(LAYER_ICONS[l.type]) }),
      h('div', { class: 'lname' }, h('b', {}, l.name), h('small', {}, layerSubtitle(l))),
      h('div', { class: 'lact' },
        h('button', { title: 'Bring forward', html: icon('up'), onclick: (e) => { e.stopPropagation(); reorder(l, 1); } }),
        h('button', { title: 'Send backward', html: icon('down'), onclick: (e) => { e.stopPropagation(); reorder(l, -1); } }),
        h('button', { title: l.visible ? 'Hide' : 'Show', html: icon(l.visible ? 'eye' : 'eye-off'), onclick: (e) => { e.stopPropagation(); l.visible = !l.visible; renderLayers(); save(); } }),
        h('button', { title: 'Remove', html: icon('trash'), onclick: (e) => { e.stopPropagation(); removeLayer(l); } }),
      ));
    item.onclick = () => selectLayer(l.id);
    list.appendChild(item);
  });
}

function selectLayer(id) {
  state.selectedLayerId = id;
  renderLayers();
  renderProps();
}

function reorder(l, dir) {
  const arr = activeScene().layers;
  const i = arr.indexOf(l);
  const j = i + dir;
  if (j < 0 || j >= arr.length) return;
  [arr[i], arr[j]] = [arr[j], arr[i]];
  renderLayers();
  save();
}

function removeLayer(l) {
  const sc = activeScene();
  sc.layers = sc.layers.filter((x) => x !== l);
  if (state.selectedLayerId === l.id) state.selectedLayerId = null;
  syncMedia();
  renderLayers();
  renderProps();
  save();
}

async function addSource(type) {
  const sc = activeScene();
  let layer;
  if (type === 'camera') {
    const used = state.scenes.flatMap((s) => s.layers).find((l) => l.type === 'camera');
    layer = newLayer('camera', { deviceId: used ? used.props.deviceId : (state.devices.cameras[0]?.deviceId || 'default') });
  } else if (type === 'image') {
    const img = await api.pickImage();
    if (!img) return;
    layer = newLayer('image', { src: img.dataUrl, fileName: img.name, name: img.name.replace(/\.[^.]+$/, '') });
    const probe = new Image();
    probe.src = img.dataUrl;
    await probe.decode().catch(() => {});
    if (probe.naturalWidth) {
      const s = Math.min(1, (LW * 0.6) / probe.naturalWidth, (LH * 0.6) / probe.naturalHeight);
      layer.w = Math.round(probe.naturalWidth * s);
      layer.h = Math.round(probe.naturalHeight * s);
      layer.x = Math.round((LW - layer.w) / 2);
      layer.y = Math.round((LH - layer.h) / 2);
    }
  } else {
    layer = newLayer(type);
  }
  // insert: cameras/text on top, screens at the bottom above backgrounds
  if (type === 'display') {
    const firstNonColor = sc.layers.findIndex((l) => l.type !== 'color');
    sc.layers.splice(firstNonColor < 0 ? sc.layers.length : firstNonColor, 0, layer);
  } else {
    sc.layers.push(layer);
  }
  state.selectedLayerId = layer.id;
  syncMedia();
  renderLayers();
  renderProps();
  save();
  if (type === 'display') pickSource(layer);
}

// ---------- screen / window picker ----------
async function pickSource(layer, { add = false } = {}) {
  let tab = 'screen';
  let sources = [];
  const grid = h('div', { class: 'src-grid' }, h('div', { class: 'hint' }, 'Looking for screens and windows…'));
  const tabs = h('div', { class: 'tabs' });
  const renderTabs = () => {
    tabs.innerHTML = '';
    for (const [k, label] of [['screen', 'Entire screen'], ['window', 'Window / app / browser tab']]) {
      tabs.appendChild(h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; renderTabs(); renderGrid(); } }, label));
    }
  };
  const renderGrid = () => {
    grid.innerHTML = '';
    const list = sources.filter((s) => s.kind === tab);
    if (!list.length) {
      grid.appendChild(h('div', { class: 'hint' }, tab === 'window'
        ? 'No windows found. Open the app or browser tab you want to share, then refresh.'
        : 'No screens found. On macOS, allow Screen Recording for Boardcast Studio.'));
      return;
    }
    for (const s of list) {
      grid.appendChild(h('div', {
        class: 'src-item',
        onclick: () => {
          closeModal();
          const entry = srcEntry(s);
          const list = layer.props.switchList;
          if (add) { addToSwitch(entry, layer); return; }
          if (list) {
            // "Change" replaces the source that's on screen in the list too
            const i = list.findIndex((e) => e.sourceId === layer.props.sourceId);
            if (list.some((e) => e.sourceId === entry.sourceId)) { /* already there: just show it */ } else if (i >= 0) list[i] = entry; else list.push(entry);
          }
          activateSource(sceneOf(layer), layer, entry, { fade: false });
        },
      },
      s.thumb ? h('img', { src: s.thumb }) : h('div', { class: 'noimg' }),
      h('div', { class: 'src-name' }, s.icon ? h('img', { src: s.icon }) : null, h('span', {}, s.name))));
    }
  };
  const load = async () => {
    try { sources = await api.listSources(); } catch (err) { sources = []; }
    renderGrid();
  };
  renderTabs();
  openModal({
    title: add ? 'Add a screen or window to quick switch' : 'Share a screen or window',
    sub: 'Tip: to share one browser tab, pick that browser window and keep the tab in front.',
    tabs,
    body: grid,
    foot: [h('button', { class: 'btn ghost', onclick: load, html: icon('refresh') + '<span>Refresh</span>' })],
  });
  load();
}

// ================= quick switch =================
// One screen layer can hold several screens/windows. Switch between them while recording
// (Ctrl/⌘+Alt+S from any app); the camera, layout and each source's drawings stay put.
const srcEntry = (s) => ({ sourceId: s.id, sourceName: s.name, thumb: s.thumb || null, displayId: s.displayId ?? null });
const sceneOf = (layer) => state.scenes.find((sc) => sc.layers.includes(layer)) || activeScene();
const switchLayerOf = (sc) => sc?.layers.find((l) => l.type === 'display' && l.props.switchList?.length) || null;

function moveAnnotator(from, to) {
  if (from === to || !annotators.has(from)) return;
  annotators.set(to, annotators.get(from));
  annotators.delete(from);
}

function activateSource(sc, l, entry, { fade = true } = {}) {
  const active = sc === activeScene();
  if (active) {
    closeTextEntry(true);
    if (drawing !== null) { annotatorFor(sc).pointerUp(); drawing = null; }
    if (fade && l.props.sourceId !== entry.sourceId && state.settings.transition !== 'cut') compositor.fadeFromCurrent();
  }
  Object.assign(l.props, { sourceId: entry.sourceId, sourceName: entry.sourceName, thumb: entry.thumb, displayId: entry.displayId });
  l.name = entry.sourceId.startsWith('screen') ? 'Screen' : 'Window';
  if (active) {
    const a = annotatorFor(sc);
    a.tool = state.tool === 'select' ? state.lastDrawTool : state.tool;
    a.color = state.color;
    a.size = state.size;
  }
  syncMedia();
  renderLayers();
  renderProps();
  renderSwitcher();
  save();
}

function addToSwitch(entry, layer = null) {
  const sc = layer ? sceneOf(layer) : activeScene();
  let l = layer || switchLayerOf(sc) || sc.layers.find((x) => x.type === 'display');
  if (!l) {
    l = newLayer('display');
    const firstNonColor = sc.layers.findIndex((x) => x.type !== 'color');
    sc.layers.splice(firstNonColor < 0 ? sc.layers.length : firstNonColor, 0, l);
  }
  if (!l.props.switchList) {
    l.props.switchList = l.props.sourceId
      ? [{ sourceId: l.props.sourceId, sourceName: l.props.sourceName, thumb: l.props.thumb || null, displayId: l.props.displayId ?? null }]
      : [];
  }
  const list = l.props.switchList;
  const existing = list.find((e) => e.sourceId === entry.sourceId);
  if (existing) {
    Object.assign(existing, entry);
  } else {
    const before = annKey(sc);
    list.push(entry);
    moveAnnotator(before, annKey(sc)); // the first source keeps the drawing it already had
  }
  activateSource(sc, l, existing || entry);
}

function removeFromSwitch(l, entry) {
  const sc = sceneOf(l);
  const list = l.props.switchList;
  const i = list.indexOf(entry);
  if (i < 0) return;
  if (entry.sourceId === l.props.sourceId && list.length > 1) activateSource(sc, l, list[i === 0 ? 1 : i - 1], { fade: false });
  const before = annKey(sc);
  list.splice(i, 1);
  annotators.delete(`${sc.id}|${entry.sourceId}`);
  moveAnnotator(before, annKey(sc));
  if (!list.length) delete l.props.switchList;
  syncMedia();
  renderLayers();
  renderProps();
  renderSwitcher();
  save();
}

// Next/previous source in the current scene; with no list, step through scenes instead.
function stepSource(dir = 1) {
  const sc = activeScene();
  const l = sc?.layers.find((x) => x.type === 'display' && x.props.switchList?.length > 1);
  if (!l) {
    const i = state.scenes.indexOf(sc);
    const n = state.scenes[(i + dir + state.scenes.length) % state.scenes.length];
    if (n) switchScene(n.id);
    return;
  }
  const list = l.props.switchList;
  const i = list.findIndex((e) => e.sourceId === l.props.sourceId);
  activateSource(sc, l, list[(i + dir + list.length) % list.length]);
}

function renderSwitcher() {
  const bar = $('switcher');
  if (!bar) return;
  bar.innerHTML = '';
  const sc = activeScene();
  const l = switchLayerOf(sc);
  const list = l?.props.switchList || [];
  bar.hidden = list.length < 2;
  if (bar.hidden) return;
  list.forEach((e, i) => {
    const m = media.entries.get(`display:${e.sourceId}`);
    bar.appendChild(h('button', {
      class: `sw ${e.sourceId === l.props.sourceId ? 'on' : ''} ${m?.error ? 'err' : ''}`,
      title: m?.error ? `${e.sourceName} — ${m.error}` : e.sourceName,
      onclick: () => activateSource(sc, l, e),
    }, h('i', {}, String(i + 1)), h('span', {}, e.sourceName)));
  });
  bar.appendChild(h('button', { class: 'sw add', title: 'Add a screen or window', html: icon('plus'), onclick: () => pickSource(l, { add: true }) }));
}

function switchListProps(l) {
  const s = h('div', { class: 'section' }, h('h3', {}, 'Quick switch'));
  const list = l.props.switchList || [];
  const key = state.info.platform === 'darwin' ? ['⌘', '⌥'] : ['Ctrl', 'Alt'];
  if (!list.length) {
    s.appendChild(h('p', { class: 'hint', style: { margin: '0 0 10px' } },
      'Keep a few windows or screens ready (say, your slides and a browser) and jump between them while you record.'));
  } else {
    const box = h('div', { class: 'sw-list' });
    list.forEach((e, i) => {
      const m = media.entries.get(`display:${e.sourceId}`);
      box.appendChild(h('div', { class: `sw-row ${e.sourceId === l.props.sourceId ? 'on' : ''}`, onclick: () => activateSource(sceneOf(l), l, e) },
        h('i', {}, String(i + 1)),
        e.thumb ? h('img', { src: e.thumb }) : h('img'),
        h('div', {}, h('b', {}, e.sourceName), h('small', {}, m?.error || (e.sourceId.startsWith('screen') ? 'Entire screen' : 'Window'))),
        h('button', { class: 'icon-btn sm', title: 'Remove from list', html: icon('x'), onclick: (ev) => { ev.stopPropagation(); removeFromSwitch(l, e); } })));
    });
    s.appendChild(box);
  }
  s.appendChild(h('button', { class: 'btn sm', style: { marginTop: '10px' }, onclick: () => pickSource(l, { add: true }), html: icon('plus') + '<span>Add screen or window</span>' }));
  s.appendChild(h('p', { class: 'hint', style: { margin: '10px 0 0', lineHeight: '1.6' } },
    h('kbd', {}, key[0]), h('kbd', {}, key[1]), h('kbd', {}, 'S'), ' switch from any app · ',
    h('kbd', {}, key[0]), h('kbd', {}, key[1]), h('kbd', {}, 'W'), ' add the window you’re looking at (handy for a full-screen slideshow on another desktop)'));
  return s;
}

// ================= properties panel =================
function renderProps() {
  const el = $('props');
  el.innerHTML = '';
  const l = selectedLayer();
  if (!l) { el.appendChild(sceneProps(activeScene())); return; }

  const general = h('div', { class: 'section' }, h('h3', {}, 'Layer'));
  const nameInput = h('input', { type: 'text', value: l.name });
  nameInput.oninput = () => { l.name = nameInput.value; renderLayersSoon(); save(); };
  general.appendChild(row('Name', h('div', { class: 'grow' }, nameInput)));
  el.appendChild(general);

  if (l.type === 'display') { el.appendChild(displayProps(l)); el.appendChild(switchListProps(l)); }
  if (l.type === 'camera') { el.appendChild(cameraProps(l)); el.appendChild(filterProps(l)); }
  if (l.type === 'image') el.appendChild(imageProps(l));
  if (l.type === 'text') el.appendChild(textProps(l));
  if (l.type === 'color') el.appendChild(colorProps(l));
  el.appendChild(placementProps(l));
}

let layersSoon = null;
function renderLayersSoon() { clearTimeout(layersSoon); layersSoon = setTimeout(renderLayers, 200); }

function sceneProps(sc) {
  const wrap = h('div');
  if (!sc) return wrap;
  const s1 = h('div', { class: 'section' }, h('h3', {}, 'Scene background'));
  const sw = h('div', { class: 'swatch-row' });
  const paintSw = () => {
    sw.innerHTML = '';
    for (const c of BOARD_COLORS) {
      sw.appendChild(h('button', { title: c.name, class: sc.background === c.value ? 'on' : '', style: { background: c.value }, onclick: () => { sc.background = c.value; paintSw(); save(); } }));
    }
    const custom = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(sc.background) ? sc.background : '#000000', title: 'Custom color' });
    custom.oninput = () => { sc.background = custom.value; save(); };
    sw.appendChild(custom);
  };
  paintSw();
  s1.appendChild(sw);
  s1.appendChild(h('div', { style: { height: '12px' } }));
  s1.appendChild(row('Pattern', seg([
    { value: 'none', label: 'None' }, { value: 'grid', label: 'Grid' }, { value: 'lines', label: 'Lines' }, { value: 'dots', label: 'Dots' },
  ], sc.pattern || 'none', (v) => { sc.pattern = v; save(); })));
  wrap.appendChild(s1);

  const s2 = h('div', { class: 'section' }, h('h3', {}, 'Drawing'));
  s2.appendChild(h('p', { class: 'hint', style: { margin: '0 0 10px' } },
    'Pick a pen in the toolbar (or just touch the preview with your tablet pen) to write on this scene. Each scene keeps its own drawing.'));
  s2.appendChild(h('button', { class: 'btn sm', onclick: () => annotatorFor(sc).clear(), html: icon('clear') + '<span>Clear this scene’s drawing</span>' }));
  wrap.appendChild(s2);

  const s3 = h('div', { class: 'section' }, h('h3', {}, 'Quick start'));
  s3.appendChild(h('p', { class: 'hint', style: { margin: 0 } },
    'Select a source on the left list or click it in the preview to move and resize it. Drag the corners to resize; hold Shift for free resize.'));
  wrap.appendChild(s3);
  return wrap;
}

function displayProps(l) {
  const s = h('div', { class: 'section' }, h('h3', {}, 'Source'));
  s.appendChild(h('div', { class: 'source-card' },
    l.props.thumb ? h('img', { src: l.props.thumb }) : h('img'),
    h('div', {}, h('b', {}, l.props.sourceName || 'Nothing selected'), h('small', {}, l.props.sourceId?.startsWith('screen') ? 'Entire screen' : l.props.sourceId ? 'Window' : 'Choose what to share')),
    h('button', { class: 'btn sm', onclick: () => pickSource(l) }, 'Change')));
  s.appendChild(h('div', { style: { height: '12px' } }));
  s.appendChild(row('Fit', seg([
    { value: 'contain', label: 'Fit' }, { value: 'cover', label: 'Fill' }, { value: 'stretch', label: 'Stretch' },
  ], l.props.fit, (v) => { l.props.fit = v; save(); })));
  s.appendChild(row('Corners', slider({ min: 0, max: 60, step: 1, value: l.props.radius || 0, format: (v) => `${v}`, onInput: (v) => { l.props.radius = v; save(); } })));
  return s;
}

function cameraProps(l) {
  const p = l.props;
  const s = h('div', { class: 'section' }, h('h3', {}, 'Camera'));
  const cams = state.devices.cameras.length
    ? state.devices.cameras.map((c, i) => ({ value: c.deviceId, label: c.label || `Camera ${i + 1}` }))
    : [{ value: 'default', label: 'Default camera' }];
  s.appendChild(row('Device', select(cams, p.deviceId, (v) => { p.deviceId = v; syncMedia(); renderLayers(); save(); })));
  s.appendChild(row('Quality', seg([{ value: '720', label: '720p' }, { value: '1080', label: '1080p' }, { value: '2160', label: '4K' }], p.res || '1080',
    (v) => { p.res = v; syncMedia(); save(); })));
  s.appendChild(row('Shape', seg([
    { value: 'rect', icon: 'square', title: 'Square corners' },
    { value: 'rounded', icon: 'rounded', title: 'Rounded' },
    { value: 'circle', icon: 'circle', title: 'Circle' },
  ], p.shape, (v) => {
    p.shape = v;
    if (v === 'circle') { const sz = Math.min(l.w, l.h); l.x += (l.w - sz) / 2; l.y += (l.h - sz) / 2; l.w = l.h = sz; }
    save();
  })));
  s.appendChild(row('Zoom', slider({ min: 1, max: 2.5, step: 0.05, value: p.zoom || 1, format: (v) => `${v.toFixed(1)}×`, onInput: (v) => { p.zoom = v; save(); } })));
  s.appendChild(row('Mirror', toggle(p.mirror, (v) => { p.mirror = v; save(); })));
  s.appendChild(row('Shadow', toggle(p.shadow, (v) => { p.shadow = v; save(); })));
  const bc = h('input', { type: 'color', value: p.borderColor || '#ffffff' });
  bc.oninput = () => { p.borderColor = bc.value; save(); };
  s.appendChild(row('Border', h('div', { class: 'grow', style: { display: 'flex', gap: '8px', alignItems: 'center' } },
    slider({ min: 0, max: 16, step: 1, value: p.border, format: (v) => `${v}`, onInput: (v) => { p.border = v; save(); } }), bc)));
  return s;
}

function filterProps(l) {
  const p = l.props;
  const s = h('div', { class: 'section' }, h('h3', {}, 'Look & light'));
  const presets = h('div', { class: 'presets' });
  const sliders = {};
  const paint = () => {
    presets.innerHTML = '';
    for (const [k, f] of Object.entries(FILTER_PRESETS)) {
      const swatch = `linear-gradient(135deg, hsl(${f.warmth * 40 + 25} ${Math.round(f.saturation * 60)}% ${Math.round(40 + (f.brightness - 1) * 120)}%), hsl(${f.warmth * 40 + 205} ${Math.round(f.saturation * 40)}% ${Math.round(28 + (f.brightness - 1) * 100)}%))`;
      presets.appendChild(h('button', {
        class: `preset ${p.filter === k ? 'on' : ''}`,
        onclick: () => {
          p.filter = k;
          for (const key of ['brightness', 'contrast', 'saturation', 'warmth', 'soften']) { p[key] = f[key]; sliders[key].setValue(f[key]); }
          paint();
          save();
        },
      }, h('i', { style: { background: swatch } }), f.label));
    }
  };
  paint();
  s.appendChild(presets);
  s.appendChild(h('div', { style: { height: '12px' } }));
  const mk = (key, label, min, max, fmt) => {
    sliders[key] = slider({ min, max, step: 0.01, value: p[key], format: fmt, onInput: (v) => { p[key] = v; p.filter = 'custom'; paint(); save(); } });
    s.appendChild(row(label, sliders[key]));
  };
  const pct = (v) => `${Math.round(v * 100)}`;
  mk('brightness', 'Light', 0.6, 1.6, pct);
  mk('contrast', 'Contrast', 0.6, 1.5, pct);
  mk('saturation', 'Color', 0, 1.8, pct);
  mk('warmth', 'Warmth', -1, 1, (v) => `${Math.round(v * 100)}`);
  mk('soften', 'Smooth skin', 0, 1, pct);
  return s;
}

function imageProps(l) {
  const s = h('div', { class: 'section' }, h('h3', {}, 'Image'));
  s.appendChild(h('button', {
    class: 'btn sm',
    onclick: async () => {
      const img = await api.pickImage();
      if (!img) return;
      l.props.src = img.dataUrl;
      l.props.fileName = img.name;
      syncMedia();
      renderLayers();
      save();
    },
    html: icon('image') + '<span>Replace image</span>',
  }));
  s.appendChild(h('div', { style: { height: '12px' } }));
  s.appendChild(row('Fit', seg([{ value: 'contain', label: 'Fit' }, { value: 'cover', label: 'Fill' }, { value: 'stretch', label: 'Stretch' }], l.props.fit, (v) => { l.props.fit = v; save(); })));
  s.appendChild(row('Corners', slider({ min: 0, max: 80, step: 1, value: l.props.radius || 0, format: (v) => `${v}`, onInput: (v) => { l.props.radius = v; save(); } })));
  return s;
}

function textProps(l) {
  const p = l.props;
  const s = h('div', { class: 'section' }, h('h3', {}, 'Title'));
  const t = h('input', { type: 'text', value: p.text });
  t.oninput = () => { p.text = t.value; renderLayersSoon(); save(); };
  const sub = h('input', { type: 'text', value: p.sub || '' });
  sub.oninput = () => { p.sub = sub.value; save(); };
  s.appendChild(row('Title', h('div', { class: 'grow' }, t)));
  s.appendChild(row('Subtitle', h('div', { class: 'grow' }, sub)));
  s.appendChild(row('Size', slider({ min: 20, max: 96, step: 1, value: p.size, format: (v) => `${v}`, onInput: (v) => { p.size = v; save(); } })));
  const color = h('input', { type: 'color', value: p.color });
  color.oninput = () => { p.color = color.value; save(); };
  const accent = h('input', { type: 'color', value: p.accent });
  accent.oninput = () => { p.accent = accent.value; save(); };
  s.appendChild(row('Colors', h('div', { class: 'grow', style: { display: 'flex', gap: '8px', alignItems: 'center' } }, color, h('small', { class: 'hint' }, 'text'), accent, h('small', { class: 'hint' }, 'accent'))));
  s.appendChild(row('Backdrop', toggle(p.bg !== 'transparent', (v) => { p.bg = v ? 'rgba(15,17,24,0.78)' : 'transparent'; save(); })));
  return s;
}

function colorProps(l) {
  const s = h('div', { class: 'section' }, h('h3', {}, 'Color block'));
  const c = h('input', { type: 'color', value: l.props.color });
  c.oninput = () => { l.props.color = c.value; save(); };
  s.appendChild(row('Color', c));
  s.appendChild(row('Corners', slider({ min: 0, max: 200, step: 1, value: l.props.radius, format: (v) => `${v}`, onInput: (v) => { l.props.radius = v; save(); } })));
  return s;
}

function placementProps(l) {
  const s = h('div', { class: 'section' }, h('h3', {}, 'Position & size'));
  const M = 40;
  const place = (col, rw) => {
    l.x = col === 0 ? M : col === 1 ? (LW - l.w) / 2 : LW - l.w - M;
    l.y = rw === 0 ? M : rw === 1 ? (LH - l.h) / 2 : LH - l.h - M;
    if (l.w >= LW) l.x = 0;
    if (l.h >= LH) l.y = 0;
    save();
  };
  const grid = h('div', { class: 'corner-grid' });
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    grid.appendChild(h('button', { title: ['Top', 'Middle', 'Bottom'][r] + ' ' + ['left', 'center', 'right'][c], onclick: () => place(c, r) }));
  }
  const sizes = l.type === 'camera'
    ? [['S', 220], ['M', 340], ['L', 480]]
    : [['S', 640], ['M', 960], ['L', 1440]];
  const resize = (w) => {
    const ratio = l.h / l.w;
    const cx = l.x + l.w / 2, cy = l.y + l.h / 2;
    l.w = w; l.h = Math.round(w * ratio);
    l.x = Math.max(0, Math.min(LW - l.w, cx - l.w / 2));
    l.y = Math.max(0, Math.min(LH - l.h, cy - l.h / 2));
    save();
  };
  const sizeRow = h('div', { class: 'size-row' },
    sizes.map(([lab, w]) => h('button', { class: 'btn sm', onclick: () => resize(w) }, lab)),
    h('button', { class: 'btn sm', title: 'Fill the whole frame', onclick: () => {
      if (l.type === 'camera' && l.props.shape === 'circle') l.props.shape = 'rect';
      Object.assign(l, { x: 0, y: 0, w: LW, h: LH });
      save();
    } }, 'Full'));
  s.appendChild(h('div', { class: 'row' }, grid, sizeRow));
  s.appendChild(row('Opacity', slider({ min: 0.1, max: 1, step: 0.01, value: l.opacity ?? 1, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => { l.opacity = v; save(); } })));
  s.appendChild(h('button', { class: 'btn sm danger', onclick: () => removeLayer(l), html: icon('trash') + '<span>Remove source</span>' }));
  return s;
}

// ================= stage interaction =================
let drag = null;      // layer move / resize
let drawing = null;   // pointer id while drawing
let guides = [];

function toLogical(e) {
  const r = $('ui-layer').getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * LW, y: ((e.clientY - r.top) / r.height) * LH };
}

function setupStage() {
  const ui = $('ui-layer');
  ui.addEventListener('pointerdown', (e) => {
    if (e.button === 2) return;
    closeTextEntry(true);
    const pt = toLogical(e);
    const penTool = e.pointerType === 'pen' && state.tool === 'select' ? state.lastDrawTool : null;
    const tool = penTool || state.tool;

    if (tool !== 'select') {
      const ann = annotatorFor(activeScene());
      ann.tool = tool;
      ann.color = state.color;
      ann.size = state.size;
      const eraser = (e.buttons & 32) === 32;
      if (ann.pointerDown({ ...pt, pressure: e.pressure, pointerType: e.pointerType }, { eraser })) {
        drawing = e.pointerId;
        ui.setPointerCapture(e.pointerId);
      }
      if (penTool) ann.tool = state.lastDrawTool;
      return;
    }

    const sc = activeScene();
    const sel = selectedLayer();
    const hs = handleSize();
    if (sel) {
      const pts = handlePoints(sel);
      for (const k of HANDLES) {
        const [hx, hy] = pts[k];
        if (Math.abs(pt.x - hx) <= hs && Math.abs(pt.y - hy) <= hs) {
          drag = { mode: 'resize', handle: k, layer: sel, start: pt, orig: { ...sel } };
          ui.setPointerCapture(e.pointerId);
          return;
        }
      }
    }
    const hit = hitLayer(sc, pt.x, pt.y);
    if (hit) {
      if (hit.id !== state.selectedLayerId) selectLayer(hit.id);
      drag = { mode: 'move', layer: hit, start: pt, orig: { ...hit } };
      ui.setPointerCapture(e.pointerId);
    } else if (state.selectedLayerId) {
      selectLayer(null);
    }
  });

  ui.addEventListener('pointermove', (e) => {
    const ann = annotatorFor(activeScene());
    if (drawing === e.pointerId) { ann.pointerMove(eventPoints(e, toLogical)); return; }
    if (state.tool === 'laser') ann.hover(toLogical(e));
    if (!drag) { updateCursor(e); return; }
    const pt = toLogical(e);
    const dx = pt.x - drag.start.x;
    const dy = pt.y - drag.start.y;
    const l = drag.layer;
    const o = drag.orig;
    if (drag.mode === 'move') {
      let nx = o.x + dx, ny = o.y + dy;
      [nx, ny] = snapMove(nx, ny, l.w, l.h, e.altKey);
      l.x = Math.round(nx); l.y = Math.round(ny);
    } else {
      resizeLayer(l, o, drag.handle, dx, dy, e.shiftKey);
    }
  });

  const end = (e) => {
    if (drawing === e.pointerId) {
      annotatorFor(activeScene()).pointerUp();
      drawing = null;
    }
    if (drag) { drag = null; guides = []; save(); }
  };
  ui.addEventListener('pointerup', end);
  ui.addEventListener('pointercancel', end);
  ui.addEventListener('pointerleave', () => { const a = annotatorFor(activeScene(), false); if (a) a.hover(null); });
  ui.addEventListener('dblclick', (e) => {
    if (state.tool !== 'select') return;
    const hit = hitLayer(activeScene(), ...Object.values(toLogical(e)));
    if (hit && hit.type === 'display') pickSource(hit);
  });
  ui.addEventListener('contextmenu', (e) => e.preventDefault());
}

const handleSize = () => 9 / view.scale;

function updateCursor(e) {
  const ui = $('ui-layer');
  if (state.tool !== 'select') { ui.style.cursor = ''; return; }
  const pt = toLogical(e);
  const sel = selectedLayer();
  const hs = handleSize();
  if (sel) {
    const pts = handlePoints(sel);
    for (const k of HANDLES) {
      const [hx, hy] = pts[k];
      if (Math.abs(pt.x - hx) <= hs && Math.abs(pt.y - hy) <= hs) {
        ui.style.cursor = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' }[k];
        return;
      }
    }
  }
  ui.style.cursor = hitLayer(activeScene(), pt.x, pt.y) ? 'move' : 'default';
}

function snapMove(x, y, w, h, disable) {
  guides = [];
  if (disable) return [x, y];
  const t = 10 / view.scale;
  const M = 40;
  const xs = [0, M, LW / 2, LW - M, LW];
  const ys = [0, M, LH / 2, LH - M, LH];
  const snap1 = (pos, size, targets, axis) => {
    for (const edge of [0, size / 2, size]) {
      for (const tg of targets) {
        if (Math.abs(pos + edge - tg) < t) { guides.push({ axis, at: tg }); return tg - edge; }
      }
    }
    return pos;
  };
  return [snap1(x, w, xs, 'x'), snap1(y, h, ys, 'y')];
}

function resizeLayer(l, o, handle, dx, dy, free) {
  const keepAspect = !free && ['camera', 'display', 'image'].includes(l.type) && handle.length === 2
    || (l.type === 'camera' && l.props.shape === 'circle');
  let { x, y, w, h: hh } = o;
  if (handle.includes('e')) w = o.w + dx;
  if (handle.includes('w')) { w = o.w - dx; x = o.x + dx; }
  if (handle.includes('s')) hh = o.h + dy;
  if (handle.includes('n')) { hh = o.h - dy; y = o.y + dy; }
  const min = 60;
  w = Math.max(min, w);
  hh = Math.max(min, hh);
  if (keepAspect) {
    const ratio = o.w / o.h;
    if (handle.length === 1) {
      if (handle === 'e' || handle === 'w') hh = w / ratio; else w = hh * ratio;
    } else if (w / hh > ratio) hh = w / ratio; else w = hh * ratio;
    if (handle.includes('w')) x = o.x + o.w - w;
    if (handle.includes('n')) y = o.y + o.h - hh;
    if (handle === 'e' || handle === 'w') y = o.y + (o.h - hh) / 2;
    if (handle === 'n' || handle === 's') x = o.x + (o.w - w) / 2;
  }
  Object.assign(l, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(hh) });
}

function drawUILayer() {
  const c = $('ui-layer');
  const ctx = c.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  if (state.tool !== 'select') return;
  const l = selectedLayer();
  if (!l) return;
  const s = view.scale * view.dpr;
  ctx.setTransform(s, 0, 0, s, 0, 0);
  const px = 1 / view.scale; // one CSS pixel in logical units
  ctx.strokeStyle = '#8f81ff';
  ctx.lineWidth = 1.5 * px;
  ctx.setLineDash([]);
  ctx.strokeRect(l.x, l.y, l.w, l.h);
  const hs = 4.5 * px;
  ctx.fillStyle = '#fff';
  const pts = handlePoints(l);
  for (const k of HANDLES) {
    const [hx, hy] = pts[k];
    ctx.beginPath();
    ctx.roundRect(hx - hs, hy - hs, hs * 2, hs * 2, 2 * px);
    ctx.fill();
    ctx.stroke();
  }
  if (guides.length) {
    ctx.strokeStyle = 'rgba(255, 93, 143, 0.9)';
    ctx.lineWidth = 1 * px;
    ctx.setLineDash([6 * px, 4 * px]);
    for (const g of guides) {
      ctx.beginPath();
      if (g.axis === 'x') { ctx.moveTo(g.at, 0); ctx.lineTo(g.at, LH); } else { ctx.moveTo(0, g.at); ctx.lineTo(LW, g.at); }
      ctx.stroke();
    }
  }
  // size label
  ctx.setLineDash([]);
  const label = `${Math.round(l.w)} × ${Math.round(l.h)}`;
  ctx.font = `600 ${11 * px}px "Segoe UI", system-ui, sans-serif`;
  const tw = ctx.measureText(label).width + 12 * px;
  const ly = l.y + l.h + 8 * px + 18 * px > LH ? l.y - 26 * px : l.y + l.h + 8 * px;
  ctx.fillStyle = 'rgba(124,108,255,0.95)';
  ctx.beginPath();
  ctx.roundRect(l.x, ly, tw, 18 * px, 5 * px);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, l.x + 6 * px, ly + 9 * px);
}

// ---------- text entry for the text tool ----------
let textPos = null;
function openTextEntry({ x, y, color, size }) {
  const box = $('text-entry');
  const ta = $('text-input');
  textPos = { x, y, color, size };
  box.hidden = false;
  box.style.left = `${x * view.scale - 8}px`;
  box.style.top = `${y * view.scale - 4}px`;
  ta.style.fontSize = `${size * view.scale}px`;
  ta.style.color = color;
  ta.value = '';
  ta.rows = 1;
  setTimeout(() => ta.focus(), 0);
}
function closeTextEntry(commit) {
  const box = $('text-entry');
  if (box.hidden || !textPos) return;
  const ta = $('text-input');
  if (commit && ta.value.trim()) annotatorFor(activeScene()).commitText({ ...textPos, text: ta.value });
  box.hidden = true;
  textPos = null;
}
$('text-input').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); closeTextEntry(true); }
  if (e.key === 'Escape') closeTextEntry(false);
});
$('text-input').addEventListener('input', (e) => { e.target.rows = e.target.value.split('\n').length; });
$('text-input').addEventListener('blur', () => closeTextEntry(true));

// ================= toolbar =================
function setupToolbar() {
  document.querySelectorAll('#toolbar [data-tool]').forEach((b) => {
    b.innerHTML = icon(b.dataset.tool === 'select' ? 'cursor' : b.dataset.tool);
    b.onclick = () => setTool(b.dataset.tool);
  });
  $('btn-undo').innerHTML = icon('undo');
  $('btn-redo').innerHTML = icon('redo');
  $('btn-clear').innerHTML = icon('clear');
  $('btn-undo').onclick = () => annotatorFor(activeScene()).undo();
  $('btn-redo').onclick = () => annotatorFor(activeScene()).redo();
  $('btn-clear').onclick = () => annotatorFor(activeScene()).clear();

  const colors = $('colors');
  INK.forEach((c) => {
    colors.appendChild(h('button', { class: 'color', style: { background: c }, 'data-color': c, title: c, onclick: () => setColor(c) }));
  });
  const custom = h('input', { type: 'color', value: '#ff7a00' });
  custom.oninput = () => setColor(custom.value);
  colors.appendChild(h('label', { class: 'color custom', title: 'Custom color' }, custom));

  document.querySelectorAll('#size-pick button').forEach((b) => {
    b.onclick = () => setSize(Number(b.dataset.size));
  });
  syncToolbar();
}

function setTool(t) {
  closeTextEntry(true);
  state.tool = t;
  if (t !== 'select') state.lastDrawTool = t;
  const a = annotatorFor(activeScene());
  a.tool = t === 'select' ? state.lastDrawTool : t;
  if (t !== 'laser') a.hover(null);
  syncToolbar();
}
function setColor(c) { state.color = c; for (const a of annotators.values()) a.color = c; syncToolbar(); }
function setSize(s) { state.size = s; for (const a of annotators.values()) a.size = s; syncToolbar(); }

function syncToolbar() {
  document.querySelectorAll('#toolbar [data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === state.tool));
  document.querySelectorAll('#colors .color[data-color]').forEach((b) => b.classList.toggle('active', b.dataset.color === state.color));
  document.querySelectorAll('#size-pick button').forEach((b) => b.classList.toggle('active', Number(b.dataset.size) === state.size));
  const stage = $('stage');
  stage.className = `stage ${state.tool !== 'select' ? 'draw' : ''} tool-${state.tool}`;
}

// ================= dock: audio, record, live =================
function setupDock() {
  $('btn-pause').innerHTML = icon('pause');
  $('btn-mic').onclick = toggleMic;
  $('btn-voice').onclick = () => openSettings('audio');
  $('btn-desk').onclick = async () => {
    const on = !state.settings.desktopAudio;
    const ok = await audio.setDesktopAudio(on);
    if (on && !ok) {
      toast('Computer sound is not available here', {
        type: 'warn',
        sub: state.info.platform === 'darwin'
          ? 'macOS needs a loopback device (for example BlackHole). Pick it as your microphone in Settings › Audio.'
          : 'Your system did not allow capturing its audio output.',
        timeout: 8000,
      });
    }
    renderAudioUI();
    save();
  };
  $('btn-record').onclick = toggleRecord;
  $('btn-pause').onclick = () => recorder.togglePause();
  $('btn-live').onclick = toggleLive;
  $('btn-overlay').onclick = () => api.overlay.toggle(currentDisplayId());
  api.overlay.onState((on) => $('btn-overlay').classList.toggle('on', on));

  recorder.onState = renderRecordUI;
  streamer.onState = (st, err) => {
    renderLiveUI();
    if (err) toast('Live stream stopped', { type: 'err', sub: err, timeout: 9000 });
    if (st === 'live') toast('You are live!', { type: 'ok', sub: STREAM_SERVICES[state.settings.stream.service]?.name });
  };
  api.rec.onProgress((pct) => { if (savingToast) savingToast.progress(pct); });
}

function currentDisplayId() {
  // open the overlay on the screen this scene is sharing (primary display otherwise)
  const l = activeScene()?.layers.find((x) => x.type === 'display' && x.props.sourceId?.startsWith('screen'));
  return l && l.props.displayId ? l.props.displayId : undefined;
}

function toggleMic() {
  state.settings.micMuted = !state.settings.micMuted;
  audio.applyAll();
  renderAudioUI();
  save();
}

function renderMicName() {
  const d = state.devices.mics.find((m) => m.deviceId === state.settings.micId) || state.devices.mics.find((m) => m.deviceId === 'default') || state.devices.mics[0];
  $('mic-name').textContent = d ? d.label.replace(/^Default - /, '') || 'Microphone' : 'Microphone';
}

function renderAudioUI() {
  const s = state.settings;
  $('btn-mic').innerHTML = icon(s.micMuted ? 'mic-off' : 'mic');
  $('btn-mic').classList.toggle('muted', s.micMuted);
  const vp = VOICE_PRESETS[s.voice];
  const chip = $('btn-voice');
  const label = s.voice === 'off' ? (s.noise ? 'Noise removal' : 'Raw mic') : `${vp.label}${s.noise ? ' + Clean' : ''}`;
  chip.innerHTML = icon('sparkles') + `<span>${label}</span>`;
  chip.classList.toggle('off', s.voice === 'off' && !s.noise);
  $('btn-desk').innerHTML = icon(s.desktopAudio ? 'speaker' : 'speaker-off');
  $('btn-desk').classList.toggle('muted', !s.desktopAudio);
  $('desk-note').textContent = s.desktopAudio ? 'On' : 'Off';
}

function updateMeters() {
  if (!audio.ctx) return;
  const lv = audio.levels();
  $('meter-mic').style.transform = `scaleX(${state.settings.micMuted ? 0 : lv.mic})`;
  $('meter-desk').style.transform = `scaleX(${lv.desktop})`;
}

function updateTimers() {
  if (recorder.state === 'recording' || recorder.state === 'paused') {
    const t = fmtTime(recorder.elapsed);
    $('timer').textContent = t;
    $('rec-time').textContent = recorder.state === 'paused' ? `PAUSED ${t}` : t;
  }
  if (streamer.state === 'live') {
    $('live-time').textContent = fmtTime(streamer.elapsed, false);
    $('live-kbps').textContent = streamer.kbps ? `${Math.round(streamer.kbps)} kb/s` : '';
  }
}

function outputStream() {
  const v = $('program').captureStream(state.settings.fps).getVideoTracks()[0];
  const tracks = [v];
  if (audio.ctx) tracks.push(...audio.stream.getAudioTracks());
  return new MediaStream(tracks);
}

let savingToast = null;
async function toggleRecord() {
  if (recorder.state === 'idle') {
    try {
      if (audio.ctx && audio.ctx.state !== 'running') await audio.ctx.resume();
      await recorder.start(outputStream(), {
        format: state.settings.format,
        videoKbps: bitrateFor(state.settings),
        outDir: state.settings.outDir || state.info.outDir,
      });
    } catch (err) {
      toast('Could not start recording', { type: 'err', sub: String(err.message || err) });
    }
  } else if (recorder.state === 'recording' || recorder.state === 'paused') {
    savingToast = toast('Saving your recording…', { progress: true, timeout: 0, sub: 'Making a high quality file' });
    const res = await recorder.stop();
    savingToast.close();
    savingToast = null;
    if (res && res.ok) {
      toast(res.warning ? 'Recording saved (raw)' : 'Recording saved', {
        type: res.warning ? 'warn' : 'ok',
        sub: `${fmtTime(res.duration, false)} · ${res.path.split(/[\\/]/).pop()}`,
        timeout: 12000,
        actions: [{ label: 'Show file', fn: () => api.showInFolder(res.path) }],
      });
    } else {
      toast('Saving failed', { type: 'err', sub: res && res.error });
    }
  }
}

function renderRecordUI(st) {
  const btn = $('btn-record');
  const on = st === 'recording' || st === 'paused';
  btn.classList.toggle('on', on);
  btn.classList.toggle('saving', st === 'saving');
  $('rec-label').textContent = st === 'saving' ? 'Saving…' : on ? 'Stop' : 'Record';
  $('btn-pause').disabled = !on;
  $('btn-pause').classList.toggle('on', st === 'paused');
  $('btn-pause').innerHTML = icon(st === 'paused' ? 'play' : 'pause');
  $('btn-pause').title = st === 'paused' ? 'Resume (Ctrl+Alt+P)' : 'Pause (Ctrl+Alt+P)';
  $('pill-rec').hidden = !on;
  $('pill-rec').classList.toggle('paused', st === 'paused');
  $('timer').classList.toggle('on', on);
  if (!on && st !== 'saving') $('timer').textContent = '00:00:00';
}

async function toggleLive() {
  if (streamer.state === 'live' || streamer.state === 'connecting') {
    if (await confirmModal('End live stream?', 'Your viewers will see the stream end.', 'End stream', true)) await streamer.stop();
    return;
  }
  if (!state.streamKey && state.settings.stream.service !== 'custom') { openSettings('stream', true); return; }
  await goLive();
}

async function goLive() {
  const s = state.settings;
  const svc = s.stream.service;
  const url = svc === 'custom' ? s.stream.url : (s.stream.url || STREAM_SERVICES[svc].url);
  if (audio.ctx && audio.ctx.state !== 'running') await audio.ctx.resume();
  await streamer.start(outputStream(), { url, key: state.streamKey, fps: s.fps, videoKbps: s.stream.videoKbps, audioKbps: 160 });
}

function renderLiveUI() {
  const st = streamer.state;
  const btn = $('btn-live');
  btn.classList.toggle('on', st === 'live');
  btn.classList.toggle('connecting', st === 'connecting' || st === 'stopping');
  $('live-label').textContent = st === 'live' ? 'End stream' : st === 'connecting' ? 'Connecting…' : st === 'stopping' ? 'Ending…' : 'Go Live';
  $('pill-live').hidden = st !== 'live';
}

// ================= settings =================
async function openSettings(tab = 'output', liveAfter = false) {
  const s = state.settings;
  const tabs = h('div', { class: 'tabs' });
  const body = h('div');
  const tabList = [['output', 'Recording'], ['audio', 'Audio'], ['stream', 'Live stream']];
  const render = () => {
    tabs.innerHTML = '';
    for (const [k, label] of tabList) tabs.appendChild(h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; render(); } }, label));
    body.innerHTML = '';
    body.appendChild(tab === 'output' ? outputSettings() : tab === 'audio' ? audioSettings() : streamSettings());
    renderFoot();
  };
  const m = openModal({ title: 'Settings', tabs, body, foot: [h('span')] });
  const footEl = m.modal.querySelector('.modal-foot');
  const renderFoot = () => {
    footEl.innerHTML = '';
    if (tab === 'stream') {
      footEl.appendChild(h('button', { class: 'btn', onclick: closeModal }, 'Done'));
      footEl.appendChild(h('button', {
        class: 'btn primary',
        disabled: streamer.state !== 'idle',
        onclick: async () => { closeModal(); await goLive(); },
        html: icon('live') + '<span>Go Live now</span>',
      }));
    } else {
      footEl.appendChild(h('button', { class: 'btn primary', onclick: closeModal }, 'Done'));
    }
  };
  if (liveAfter) toast('Add your stream key to go live', { sub: 'Paste it below, then press Go Live now.' });

  function outputSettings() {
    const g = h('div', { class: 'set-grid' });
    const locked = busy();
    const res = [
      { value: '1280x720', label: '720p HD' }, { value: '1920x1080', label: '1080p Full HD' },
      { value: '2560x1440', label: '1440p QHD' }, { value: '3840x2160', label: '4K Ultra HD' },
    ];
    g.append(h('label', {}, 'Resolution'), select(res, `${s.width}x${s.height}`, (v) => {
      const [w, hh] = v.split('x').map(Number);
      s.width = w; s.height = hh;
      compositor.setResolution(w, hh);
      for (const a of annotators.values()) a.setScale(w / LW);
      updateResPill();
      save();
    }));
    g.append(h('label', {}, 'Frame rate'), seg([{ value: 30, label: '30 fps' }, { value: 60, label: '60 fps' }], s.fps, (v) => {
      s.fps = v; state.setTickRate(); updateResPill(); save();
    }));
    g.append(h('label', {}, 'Quality'), seg([
      { value: 'standard', label: 'Standard' }, { value: 'high', label: 'High' }, { value: 'ultra', label: 'Ultra' },
    ], s.quality, (v) => { s.quality = v; br.textContent = `About ${Math.round(bitrateFor(s) / 1000)} Mbps · ${Math.round(bitrateFor(s) * 0.45 / 1000) / 10} GB per hour`; save(); }));
    const br = h('div', { class: 'note' }, `About ${Math.round(bitrateFor(s) / 1000)} Mbps · ${Math.round(bitrateFor(s) * 0.45 / 1000) / 10} GB per hour`);
    g.append(br);
    g.append(h('label', {}, 'File format'), seg([{ value: 'mp4', label: 'MP4 (H.264)' }, { value: 'webm', label: 'WebM (VP9)' }], s.format, (v) => { s.format = v; save(); }));
    g.append(h('div', { class: 'note' }, 'MP4 plays everywhere and uploads to YouTube, Facebook and Google Drive directly.'));
    const folder = h('input', { type: 'text', value: s.outDir || state.info.outDir, readOnly: true });
    g.append(h('label', {}, 'Save to'), h('div', { style: { display: 'flex', gap: '8px' } }, folder,
      h('button', { class: 'btn sm', onclick: async () => { const p = await api.pickFolder(); if (p) { s.outDir = p; folder.value = p; save(); } } }, 'Change'),
      h('button', { class: 'btn sm', onclick: () => api.openPath(s.outDir || state.info.outDir) }, 'Open')));
    g.append(h('label', {}, 'Scene transition'), seg([{ value: 'fade', label: 'Smooth fade' }, { value: 'cut', label: 'Instant cut' }], s.transition, (v) => { s.transition = v; save(); }));
    const wrap = h('div', {}, g);
    if (locked) {
      wrap.prepend(h('div', { class: 'callout', style: { marginBottom: '14px' } }, 'Resolution and frame rate changes apply best when you are not recording or live.'));
    }
    return wrap;
  }

  function audioSettings() {
    const g = h('div', { class: 'set-grid' });
    const mics = state.devices.mics.length
      ? state.devices.mics.map((m2, i) => ({ value: m2.deviceId, label: m2.label || `Microphone ${i + 1}` }))
      : [{ value: 'default', label: 'Default microphone' }];
    g.append(h('label', {}, 'Microphone'), select(mics, s.micId, async (v) => {
      await audio.setMic(v); renderMicName(); save();
      if (audio.micError) toast(audio.micError, { type: 'warn' });
    }));
    const cards = h('div', { class: 'voice-cards' });
    const paintCards = () => {
      cards.innerHTML = '';
      for (const [k, v] of Object.entries(VOICE_PRESETS)) {
        cards.appendChild(h('div', { class: `voice-card ${s.voice === k ? 'on' : ''}`, onclick: () => { s.voice = k; audio.applyAll(); paintCards(); renderAudioUI(); save(); } },
          h('b', {}, v.label), h('small', {}, v.desc)));
      }
    };
    paintCards();
    g.append(h('label', {}, 'Voice style'), cards);
    g.append(h('div', { class: 'note' }, 'Podcast adds warmth, presence, a de-esser and studio compression so your voice sounds full and even.'));
    g.append(h('label', {}, 'AI noise removal'), h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
      toggle(s.noise, async (v) => { await audio.setNoise(v); renderAudioUI(); save(); }),
      h('span', { class: 'hint' }, audio.rnnoiseReady ? 'RNNoise neural suppression — removes fans, keyboards, traffic' : 'Using built-in noise suppression')));
    g.append(h('label', {}, 'Background gate'), slider({
      min: -80, max: -30, step: 1, value: s.gateDb, format: (v) => `${v} dB`,
      onInput: (v) => { s.gateDb = v; audio.applyAll(); save(); },
    }));
    g.append(h('div', { class: 'note' }, 'Quiets the room between words. Move right if you still hear background hiss.'));
    g.append(h('label', {}, 'Mic volume'), slider({
      min: -12, max: 18, step: 0.5, value: s.micGainDb, format: (v) => `${v > 0 ? '+' : ''}${v} dB`,
      onInput: (v) => { s.micGainDb = v; audio.applyAll(); save(); },
    }));
    g.append(h('label', {}, 'Listen to myself'), h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
      toggle(s.monitor, (v) => { s.monitor = v; audio.applyAll(); save(); }), h('span', { class: 'hint' }, 'Use headphones to avoid echo')));
    g.append(h('label', {}, 'Computer sound volume'), slider({
      min: -30, max: 6, step: 0.5, value: s.desktopGainDb, format: (v) => `${v > 0 ? '+' : ''}${v} dB`,
      onInput: (v) => { s.desktopGainDb = v; audio.applyAll(); save(); },
    }));
    return g;
  }

  function streamSettings() {
    const g = h('div', { class: 'set-grid' });
    const svcs = Object.entries(STREAM_SERVICES).map(([value, v]) => ({ value, label: v.name }));
    const url = h('input', { type: 'text', value: s.stream.service === 'custom' ? s.stream.url : (s.stream.url || STREAM_SERVICES[s.stream.service].url), placeholder: 'rtmp://…' });
    url.oninput = () => { s.stream.url = url.value.trim(); save(); };
    g.append(h('label', {}, 'Platform'), select(svcs, s.stream.service, (v) => {
      s.stream.service = v;
      s.stream.url = STREAM_SERVICES[v].url;
      url.value = s.stream.url;
      save();
    }));
    g.append(h('label', {}, 'Server'), url);
    const key = h('input', { type: 'password', value: state.streamKey, placeholder: 'Paste your stream key' });
    key.oninput = () => { state.streamKey = key.value.trim(); api.setSecret(state.streamKey); };
    const showKey = h('button', { class: 'btn sm', onclick: () => { key.type = key.type === 'password' ? 'text' : 'password'; } }, 'Show');
    g.append(h('label', {}, 'Stream key'), h('div', { style: { display: 'flex', gap: '8px' } }, key, showKey));
    g.append(h('div', { class: 'note' }, 'Find it in YouTube Studio › Go live › Stream, or Facebook Live Producer. It is stored encrypted on this computer.'));
    g.append(h('label', {}, 'Video bitrate'), seg([
      { value: 2500, label: '2.5 Mbps' }, { value: 4500, label: '4.5 Mbps' }, { value: 6000, label: '6 Mbps' }, { value: 9000, label: '9 Mbps' },
    ], s.stream.videoKbps, (v) => { s.stream.videoKbps = v; save(); }));
    g.append(h('div', { class: 'note' }, '4.5 Mbps suits 1080p30 on most connections. Use 9 Mbps for 1080p60 with fast upload.'));
    return g;
  }

  render();
}

function openShortcuts() {
  const mod = state.info.platform === 'darwin' ? ['⌘', '⌥'] : ['Ctrl', 'Alt'];
  const k = (...keys) => h('span', {}, keys.map((x) => h('kbd', {}, x)));
  const rowK = (label, keys) => h('div', { class: 'kb-row' }, h('span', {}, label), keys);
  const body = h('div', {},
    h('h3', { class: 'hint', style: { margin: '0 0 6px', textTransform: 'uppercase', letterSpacing: '1px', fontSize: '11px' } }, 'Work from any app'),
    h('div', { class: 'kb-grid' },
      rowK('Switch to scene 1–9', k(...mod, '1…9')),
      rowK('Next screen / window', k(...mod, 'S')),
      rowK('Add the window in front', k(...mod, 'W')),
      rowK('Start / stop recording', k(...mod, 'R')),
      rowK('Pause / resume', k(...mod, 'P')),
      rowK('Draw on screen', k(...mod, 'D')),
      rowK('Mute microphone', k(...mod, 'M')),
      rowK('Go live / end', k(...mod, 'L'))),
    h('h3', { class: 'hint', style: { margin: '18px 0 6px', textTransform: 'uppercase', letterSpacing: '1px', fontSize: '11px' } }, 'Inside the studio'),
    h('div', { class: 'kb-grid' },
      rowK('Scene 1–9', k('1…9')),
      rowK('Next / previous screen', k('S', 'Shift S')),
      rowK('Select & move', k('V')),
      rowK('Pen', k('P')),
      rowK('Highlighter', k('H')),
      rowK('Laser pointer', k('L')),
      rowK('Text', k('T')),
      rowK('Arrow / line', k('A', 'N')),
      rowK('Rectangle / ellipse', k('R', 'O')),
      rowK('Eraser', k('E')),
      rowK('Clear drawing', k('C')),
      rowK('Undo / redo', k(mod[0], 'Z')),
      rowK('Pen size', k('[', ']')),
      rowK('Ink colors', k('Shift', '1…7')),
      rowK('Delete source', k('Del'))),
    h('p', { class: 'hint', style: { marginTop: '16px' } }, 'Tablet tip: touching the preview with a pen always draws, even in Select mode. Flip the pen to erase.'));
  openModal({ title: 'Keyboard shortcuts', body });
}

// ================= hotkeys =================
function setupHotkeys() {
  api.onHotkey((action, data) => {
    if (action.startsWith('scene:')) {
      const sc = state.scenes[Number(action.slice(6)) - 1];
      if (sc) switchScene(sc.id);
    } else if (action === 'source:next') stepSource(1);
    else if (action === 'source:prev') stepSource(-1);
    else if (action === 'source:add' && data?.id) addToSwitch(srcEntry(data));
    else if (action === 'record:toggle') toggleRecord();
    else if (action === 'record:pause') recorder.togglePause();
    else if (action === 'mic:toggle') toggleMic();
    else if (action === 'stream:toggle') {
      if (streamer.state === 'live') streamer.stop(); else toggleLive();
    }
  });

  window.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
    if (modalOpen()) { if (e.key === 'Escape') closeModal(); return; }
    const k = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    const ann = annotatorFor(activeScene());
    if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) ann.redo(); else ann.undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); ann.redo(); return; }
    if (mod) return;
    if (e.shiftKey && /^Digit[1-7]$/.test(e.code)) { setColor(INK[Number(e.code.slice(5)) - 1]); return; }
    if (/^[1-9]$/.test(k)) {
      const sc = state.scenes[Number(k) - 1];
      if (sc) switchScene(sc.id);
      return;
    }
    if (k === 's') { stepSource(e.shiftKey ? -1 : 1); return; }
    const tools = { v: 'select', p: 'pen', h: 'highlighter', l: 'laser', t: 'text', a: 'arrow', n: 'line', r: 'rect', o: 'ellipse', e: 'eraser' };
    if (tools[k]) { setTool(tools[k]); return; }
    if (k === 'c') { ann.clear(); return; }
    if (k === '[' || k === ']') {
      const sizes = [3, 6, 10, 16];
      const i = sizes.indexOf(state.size);
      setSize(sizes[Math.max(0, Math.min(sizes.length - 1, (i < 0 ? 1 : i) + (k === ']' ? 1 : -1)))]);
      return;
    }
    if (k === 'escape') { if (state.tool !== 'select') setTool('select'); else selectLayer(null); return; }
    if ((k === 'delete' || k === 'backspace') && state.tool === 'select' && selectedLayer()) { removeLayer(selectedLayer()); return; }
    if (k === '?' || (e.shiftKey && k === '/')) { openShortcuts(); return; }
    // nudge selected layer with arrows
    const l = selectedLayer();
    if (l && state.tool === 'select' && k.startsWith('arrow')) {
      e.preventDefault();
      const d = e.shiftKey ? 20 : 2;
      if (k === 'arrowleft') l.x -= d;
      if (k === 'arrowright') l.x += d;
      if (k === 'arrowup') l.y -= d;
      if (k === 'arrowdown') l.y += d;
      save();
    }
  });
}

boot().catch((err) => {
  console.error(err);
  toast('Something went wrong while starting', { type: 'err', sub: String(err.message || err), timeout: 0 });
});

// for debugging in DevTools
window.__studio = { state, media, audio, recorder, streamer, newScene, toggleRecord, switchScene, setTool, annotatorFor, activeScene, openSettings, pickSource, addToSwitch, stepSource, srcEntry, annotators };
