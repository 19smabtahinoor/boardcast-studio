// Small DOM helpers: element builder, toasts, modals, popover menus, form controls.
import { icon } from './icons.js';

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return el;
}

export const ic = (name, cls) => h('span', { class: 'icw', html: icon(name, cls), style: { display: 'contents' } });

// ---------- toasts ----------
export function toast(message, { type = 'info', sub, actions = [], timeout = 4200, progress = false } = {}) {
  const bar = progress ? h('div', { class: 'bar' }, h('i')) : null;
  const msgEl = h('div', { class: 'msg' }, message, sub ? h('small', {}, sub) : null, bar);
  const el = h('div', { class: `toast ${type}` }, h('span', { class: 'dot' }), msgEl);
  for (const a of actions) {
    el.appendChild(h('button', { class: 'btn sm', onclick: () => { a.fn(); close(); } }, a.label));
  }
  el.appendChild(h('button', { class: 'icon-btn sm', html: icon('x'), onclick: () => close() }));
  document.getElementById('toasts').appendChild(el);
  let timer = timeout ? setTimeout(() => close(), timeout) : null;
  function close() { clearTimeout(timer); el.remove(); }
  return {
    close,
    progress(pct) { if (bar) bar.firstChild.style.width = `${pct}%`; },
    set(text) { msgEl.firstChild.textContent = text; },
  };
}

// ---------- modals ----------
let modalClose = null;
export function openModal({ title, sub, body, foot, cls = '', tabs, onClose }) {
  closeModal();
  const root = document.getElementById('modal-root');
  root.innerHTML = '';
  const closeBtn = h('button', { class: 'icon-btn', html: icon('x'), onclick: () => closeModal() });
  const modal = h('div', { class: `modal ${cls}` },
    h('div', { class: 'modal-head' }, h('div', {}, h('h2', {}, title), sub ? h('p', {}, sub) : null), closeBtn),
    tabs || null,
    h('div', { class: 'modal-body' }, body),
    foot && foot.length ? h('div', { class: 'modal-foot' }, foot) : null,
  );
  root.appendChild(modal);
  root.hidden = false;
  const onBg = (e) => { if (e.target === root) closeModal(); };
  root.addEventListener('pointerdown', onBg);
  modalClose = () => {
    root.removeEventListener('pointerdown', onBg);
    root.hidden = true;
    root.innerHTML = '';
    modalClose = null;
    if (onClose) onClose();
  };
  return { close: closeModal, modal, body: modal.querySelector('.modal-body') };
}
export function closeModal() { if (modalClose) modalClose(); }
export const modalOpen = () => !!modalClose;

export function confirmModal(title, text, okLabel = 'OK', danger = false) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } closeModal(); };
    openModal({
      title, cls: 'narrow',
      body: h('p', { style: { margin: 0, color: 'var(--text-2)' } }, text),
      foot: [
        h('button', { class: 'btn', onclick: () => finish(false) }, 'Cancel'),
        h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => finish(true) }, okLabel),
      ],
      onClose: () => { if (!done) { done = true; resolve(false); } },
    });
  });
}

// ---------- popover menu ----------
let menuEl = null;
export function popMenu(anchor, items) {
  closeMenu();
  const r = anchor.getBoundingClientRect();
  menuEl = h('div', { class: 'menu', style: { position: 'fixed', top: `${r.bottom + 4}px`, left: `${Math.min(r.left, window.innerWidth - 220)}px`, width: '200px' } },
    items.map((it) => h('button', { onclick: () => { closeMenu(); it.fn(); } },
      h('span', { html: icon(it.icon), style: { width: '26px', height: '26px', borderRadius: '8px' } }),
      h('div', {}, h('b', { style: it.danger ? { color: '#ff8a95' } : {} }, it.label)))));
  document.body.appendChild(menuEl);
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
}
function outside(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
export function closeMenu() {
  if (menuEl) { menuEl.remove(); menuEl = null; }
  document.removeEventListener('pointerdown', outside, true);
}

// ---------- form controls ----------
export function seg(options, value, onChange) {
  const el = h('div', { class: 'seg' });
  const render = (v) => {
    el.innerHTML = '';
    for (const o of options) {
      el.appendChild(h('button', {
        class: o.value === v ? 'on' : '',
        title: o.title || '',
        html: o.icon ? icon(o.icon) + (o.label ? `<span style="margin-left:5px">${o.label}</span>` : '') : undefined,
        onclick: () => { render(o.value); onChange(o.value); },
      }, o.icon ? undefined : o.label));
    }
  };
  render(value);
  return el;
}

export function slider({ min, max, step = 0.01, value, format = (v) => v, onInput }) {
  const input = h('input', { type: 'range', min, max, step, value });
  const val = h('span', { class: 'val' }, format(Number(value)));
  const paint = () => {
    const p = ((input.value - min) / (max - min)) * 100;
    input.style.setProperty('--p', `${p}%`);
    val.textContent = format(Number(input.value));
  };
  input.addEventListener('input', () => { paint(); onInput(Number(input.value)); });
  paint();
  const wrap = h('div', { class: 'grow', style: { display: 'flex', alignItems: 'center', gap: '8px' } }, input, val);
  wrap.setValue = (v) => { input.value = v; paint(); };
  return wrap;
}

export function toggle(checked, onChange) {
  const input = h('input', { type: 'checkbox', checked });
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'toggle' }, input, h('span'));
}

export function row(label, control) {
  return h('div', { class: 'row' }, h('label', {}, label), control);
}

export function select(options, value, onChange) {
  const el = h('select', { onchange: () => onChange(el.value) },
    options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
  return h('div', { class: 'grow' }, el);
}

export const fmtTime = (sec, hours = true) => {
  const s = Math.floor(sec);
  const hh = String(Math.floor(s / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return hours ? `${hh}:${mm}:${ss}` : (s >= 3600 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`);
};
