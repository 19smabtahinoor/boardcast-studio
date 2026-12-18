// "Draw on screen" overlay: a transparent always-on-top window that you can
// draw on with a pen or mouse. Screen capture records it with everything else.
import { Annotator, eventPoints } from './annotator.js';
import { icon } from './icons.js';

const COLORS = ['#ff3b5c', '#ffb020', '#2fd27a', '#3aa0ff', '#b46bff', '#ffffff', '#111111'];
const canvas = document.getElementById('ink');
const ctx = canvas.getContext('2d');
const dpr = window.devicePixelRatio || 1;
const W = window.innerWidth;
const H = window.innerHeight;
canvas.width = W * dpr;
canvas.height = H * dpr;

const ann = new Annotator({ width: W, height: H, scale: dpr });
ann.size = 5;
let passthrough = false;

// toolbar icons
document.querySelectorAll('[data-tool]').forEach((b) => { b.innerHTML = icon(b.dataset.tool); });
document.querySelector('[data-mode="pass"]').innerHTML = icon('cursor');
document.getElementById('undo').innerHTML = icon('undo');
document.getElementById('clear').innerHTML = icon('clear');
document.getElementById('close').innerHTML = icon('x');

const sw = document.getElementById('swatches');
COLORS.forEach((c) => {
  const s = document.createElement('div');
  s.className = 'swatch';
  s.style.background = c;
  s.onclick = () => { ann.color = c; syncUI(); };
  sw.appendChild(s);
});

function setTool(t) { ann.tool = t; setPass(false); syncUI(); }
function setPass(on) {
  passthrough = on;
  document.body.classList.toggle('pass', on);
  document.body.classList.toggle('drawing', !on);
  window.studio.overlay.passthrough(on);
  syncUI();
}
function syncUI() {
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', !passthrough && b.dataset.tool === ann.tool));
  document.querySelector('[data-mode="pass"]').classList.toggle('active', passthrough);
  [...sw.children].forEach((s, i) => s.classList.toggle('active', COLORS[i] === ann.color));
}

document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
document.querySelector('[data-mode="pass"]').addEventListener('click', () => setPass(!passthrough));
document.getElementById('undo').onclick = () => ann.undo();
document.getElementById('clear').onclick = () => ann.clear();
document.getElementById('close').onclick = () => window.studio.overlay.close();

// While click-through is on, keep the toolbar clickable: the main process forwards
// mouse moves, so we toggle pass-through off when hovering the bar.
const bar = document.getElementById('bar');
bar.addEventListener('mouseenter', () => { if (passthrough) window.studio.overlay.passthrough(false); });
bar.addEventListener('mouseleave', () => { if (passthrough) window.studio.overlay.passthrough(true); });

// drag the toolbar
let drag = null;
document.getElementById('grip').addEventListener('pointerdown', (e) => {
  const r = bar.getBoundingClientRect();
  drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
  e.target.setPointerCapture(e.pointerId);
});
window.addEventListener('pointermove', (e) => {
  if (!drag) return;
  bar.style.left = `${e.clientX - drag.dx}px`;
  bar.style.top = `${e.clientY - drag.dy}px`;
  bar.style.bottom = 'auto';
  bar.style.transform = 'none';
});
window.addEventListener('pointerup', () => { drag = null; });

// drawing input
const map = (e) => ({ x: e.clientX, y: e.clientY });
let active = null;
canvas.addEventListener('pointerdown', (e) => {
  if (passthrough) return;
  const eraser = e.button === 5 || (e.buttons & 32) === 32;
  if (ann.pointerDown({ ...map(e), pressure: e.pressure, pointerType: e.pointerType }, { eraser })) {
    active = e.pointerId;
    canvas.setPointerCapture(e.pointerId);
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerId === active) ann.pointerMove(eventPoints(e, map));
  else ann.hover(map(e));
});
const end = (e) => { if (e.pointerId === active) { ann.pointerUp(); active = null; } };
canvas.addEventListener('pointerup', end);
canvas.addEventListener('pointercancel', end);
canvas.addEventListener('pointerleave', () => ann.hover(null));

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.shiftKey ? ann.redo() : ann.undo(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'y') { ann.redo(); return; }
  const map2 = { p: 'pen', h: 'highlighter', l: 'laser', a: 'arrow', r: 'rect', e: 'eraser' };
  if (map2[k]) setTool(map2[k]);
  else if (k === 'c') ann.clear();
  else if (k === 'escape') setPass(!passthrough);
  else if (k >= '1' && k <= '7') { ann.color = COLORS[Number(k) - 1]; syncUI(); }
});

function frame() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ann.drawTo(ctx);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
setPass(false);
syncUI();
