// Renders scenes (background, layers, annotations) into the program canvas.
import { LW, LH } from './model.js';

const TRANSITION_MS = 320;

export class Compositor {
  constructor(canvas, { media, annotatorFor }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: false });
    this.media = media;
    this.annotatorFor = annotatorFor;
    this.scene = null;
    this.transition = null;
    this.patternCache = new Map();
    this.setResolution(1920, 1080);
  }

  setResolution(w, h) {
    this.canvas.width = w;
    this.canvas.height = h;
    this.scale = w / LW;
  }

  setScene(scene, animate = true) {
    if (this.scene && animate && this.scene !== scene) {
      this.transition = { from: this.scene, start: performance.now() };
    }
    this.scene = scene;
  }

  // Crossfade from whatever is on screen now (used when a scene's source switches).
  fadeFromCurrent() {
    if (!this.snap) this.snap = document.createElement('canvas');
    const c = this.snap;
    if (c.width !== this.canvas.width || c.height !== this.canvas.height) {
      c.width = this.canvas.width;
      c.height = this.canvas.height;
    }
    c.getContext('2d').drawImage(this.canvas, 0, 0);
    this.transition = { image: c, start: performance.now() };
  }

  render() {
    const ctx = this.ctx;
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.imageSmoothingQuality = 'high';
    if (!this.scene) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, LW, LH);
      return;
    }
    const tr = this.transition;
    if (tr) {
      const t = (performance.now() - tr.start) / TRANSITION_MS;
      if (t >= 1) {
        this.transition = null;
        this.drawScene(ctx, this.scene);
      } else {
        if (tr.image) ctx.drawImage(tr.image, 0, 0, LW, LH);
        else this.drawScene(ctx, tr.from);
        ctx.save();
        ctx.globalAlpha = easeInOut(t);
        this.drawScene(ctx, this.scene);
        ctx.restore();
      }
    } else {
      this.drawScene(ctx, this.scene);
    }
  }

  // Draw a scene in logical coordinates onto any context (also used for thumbnails).
  drawScene(ctx, scene, { annotations = true } = {}) {
    ctx.save();
    ctx.fillStyle = scene.background || '#000';
    ctx.fillRect(0, 0, LW, LH);
    this.drawPattern(ctx, scene);
    for (const layer of scene.layers) {
      if (layer.visible) this.drawLayer(ctx, layer);
    }
    if (annotations) {
      const ann = this.annotatorFor(scene, false);
      if (ann) ann.drawTo(ctx);
    }
    ctx.restore();
  }

  drawPattern(ctx, scene) {
    if (!scene.pattern || scene.pattern === 'none') return;
    const light = isLight(scene.background);
    const ink = light ? 'rgba(20,30,60,0.10)' : 'rgba(255,255,255,0.08)';
    ctx.save();
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    ctx.lineWidth = 1.5;
    const step = 54;
    if (scene.pattern === 'grid') {
      ctx.beginPath();
      for (let x = step; x < LW; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, LH); }
      for (let y = step; y < LH; y += step) { ctx.moveTo(0, y); ctx.lineTo(LW, y); }
      ctx.stroke();
    } else if (scene.pattern === 'lines') {
      ctx.beginPath();
      for (let y = step * 1.5; y < LH; y += step) { ctx.moveTo(0, y); ctx.lineTo(LW, y); }
      ctx.stroke();
      ctx.strokeStyle = light ? 'rgba(230,70,90,0.25)' : 'rgba(255,120,140,0.18)';
      ctx.beginPath(); ctx.moveTo(140, 0); ctx.lineTo(140, LH); ctx.stroke();
    } else if (scene.pattern === 'dots') {
      for (let x = step; x < LW; x += step) {
        for (let y = step; y < LH; y += step) {
          ctx.beginPath(); ctx.arc(x, y, 2.2, 0, Math.PI * 2); ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  drawLayer(ctx, layer) {
    const { x, y, w, h, props: p } = layer;
    ctx.save();
    ctx.globalAlpha *= layer.opacity ?? 1;

    switch (layer.type) {
      case 'color': {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, Math.min(p.radius || 0, w / 2, h / 2));
        ctx.fill();
        break;
      }
      case 'text': this.drawText(ctx, layer); break;
      case 'image':
      case 'display': {
        const m = this.media.get(layer);
        if (!m || !m.ready) { this.drawPlaceholder(ctx, layer, m); break; }
        const r = Math.min(p.radius || 0, w / 2, h / 2);
        if (r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.clip(); }
        drawFitted(ctx, m.el, m.w, m.h, x, y, w, h, p.fit || 'contain');
        break;
      }
      case 'camera': this.drawCamera(ctx, layer); break;
      default: break;
    }
    ctx.restore();
  }

  drawCamera(ctx, layer) {
    const { x, y, w, h, props: p } = layer;
    const m = this.media.get(layer);
    const shapePath = () => {
      ctx.beginPath();
      if (p.shape === 'circle') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      else ctx.roundRect(x, y, w, h, p.shape === 'rounded' ? Math.min(p.radius, w / 2, h / 2) : 0);
    };

    if (p.shadow) {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 40;
      ctx.shadowOffsetY = 14;
      ctx.fillStyle = '#000';
      shapePath();
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    shapePath();
    ctx.clip();
    if (!m || !m.ready) {
      ctx.fillStyle = '#1a1e28';
      ctx.fillRect(x, y, w, h);
      drawLabel(ctx, x, y, w, h, m && m.error ? m.error : 'Starting camera…');
    } else {
      const zoom = p.zoom || 1;
      const zx = x - (w * (zoom - 1)) / 2;
      const zy = y - (h * (zoom - 1)) / 2;
      const zw = w * zoom;
      const zh = h * zoom;
      if (p.mirror) {
        ctx.translate(x * 2 + w, 0);
        ctx.scale(-1, 1);
      }
      ctx.filter = `brightness(${p.brightness}) contrast(${p.contrast}) saturate(${p.saturation})`;
      drawFitted(ctx, m.el, m.w, m.h, zx, zy, zw, zh, 'cover');
      if (p.soften > 0) {
        ctx.globalAlpha = Math.min(0.6, p.soften * 0.55);
        ctx.filter = `brightness(${p.brightness * 1.04}) blur(${Math.max(2, w / 90)}px)`;
        drawFitted(ctx, m.el, m.w, m.h, zx, zy, zw, zh, 'cover');
        ctx.globalAlpha = 1;
      }
      ctx.filter = 'none';
      if (p.warmth) {
        ctx.globalCompositeOperation = 'soft-light';
        ctx.globalAlpha = Math.min(1, Math.abs(p.warmth)) * 0.55;
        ctx.fillStyle = p.warmth > 0 ? '#ff9a3c' : '#3c8cff';
        ctx.fillRect(x, y, w, h);
      }
    }
    ctx.restore();

    if (p.border > 0) {
      ctx.save();
      ctx.lineWidth = p.border;
      ctx.strokeStyle = p.borderColor || '#fff';
      shapePath();
      ctx.stroke();
      ctx.restore();
    }
  }

  drawText(ctx, layer) {
    const { x, y, w, h, props: p } = layer;
    ctx.save();
    if (p.bg && p.bg !== 'transparent') {
      ctx.fillStyle = p.bg;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 18);
      ctx.fill();
      ctx.fillStyle = p.accent || '#7c6cff';
      ctx.beginPath();
      ctx.roundRect(x, y, 10, h, [18, 0, 0, 18]);
      ctx.fill();
    }
    const pad = 34;
    const font = '"Segoe UI Variable Display", "Segoe UI", -apple-system, "SF Pro Display", "Noto Sans Bengali", system-ui, sans-serif';
    ctx.fillStyle = p.color || '#fff';
    ctx.textBaseline = 'alphabetic';
    const size = p.size || 44;
    const hasSub = !!(p.sub && p.sub.trim());
    ctx.font = `700 ${size}px ${font}`;
    const titleY = hasSub ? y + h / 2 - 2 : y + h / 2 + size * 0.35;
    ctx.fillText(p.text || '', x + pad, titleY, w - pad * 1.5);
    if (hasSub) {
      ctx.globalAlpha *= 0.75;
      ctx.font = `500 ${Math.round(size * 0.55)}px ${font}`;
      ctx.fillText(p.sub, x + pad, titleY + size * 0.82, w - pad * 1.5);
    }
    ctx.restore();
  }

  drawPlaceholder(ctx, layer, m) {
    const { x, y, w, h } = layer;
    ctx.save();
    ctx.fillStyle = 'rgba(124,108,255,0.06)';
    ctx.fillRect(x, y, w, h);
    ctx.setLineDash([14, 10]);
    ctx.strokeStyle = 'rgba(160,150,255,0.35)';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 6, y + 6, w - 12, h - 12);
    ctx.setLineDash([]);
    let msg;
    if (m && m.error) msg = m.error;
    else if (layer.type === 'display' && !layer.props.sourceId) msg = 'Choose a screen or window to share';
    else if (layer.type === 'image' && !layer.props.src) msg = 'Choose an image';
    else msg = 'Loading…';
    drawLabel(ctx, x, y, w, h, msg);
    ctx.restore();
  }
}

function drawLabel(ctx, x, y, w, h, text) {
  ctx.save();
  const size = Math.max(16, Math.min(34, w / 22));
  ctx.font = `600 ${size}px "Segoe UI", -apple-system, system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(220,224,240,0.75)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + w / 2, y + h / 2, w - 40);
  ctx.restore();
}

export function drawFitted(ctx, el, sw, sh, x, y, w, h, fit) {
  if (!sw || !sh) return;
  if (fit === 'stretch') { ctx.drawImage(el, x, y, w, h); return; }
  const sr = sw / sh;
  const r = w / h;
  if (fit === 'cover') {
    let cw = sw, ch = sh, cx = 0, cy = 0;
    if (sr > r) { cw = sh * r; cx = (sw - cw) / 2; } else { ch = sw / r; cy = (sh - ch) / 2; }
    ctx.drawImage(el, cx, cy, cw, ch, x, y, w, h);
  } else {
    let dw = w, dh = h;
    if (sr > r) dh = w / sr; else dw = h * sr;
    ctx.drawImage(el, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }
}

export function isLight(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (r * 299 + g * 587 + b * 114) / 1000 > 150;
}

const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

// ---------- hit testing / transform helpers for the editor ----------
export const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function handlePoints(l) {
  return {
    nw: [l.x, l.y], n: [l.x + l.w / 2, l.y], ne: [l.x + l.w, l.y], e: [l.x + l.w, l.y + l.h / 2],
    se: [l.x + l.w, l.y + l.h], s: [l.x + l.w / 2, l.y + l.h], sw: [l.x, l.y + l.h], w: [l.x, l.y + l.h / 2],
  };
}

export function hitLayer(scene, x, y) {
  for (let i = scene.layers.length - 1; i >= 0; i--) {
    const l = scene.layers[i];
    if (!l.visible || l.locked) continue;
    if (x >= l.x && x <= l.x + l.w && y >= l.y && y <= l.y + l.h) return l;
  }
  return null;
}
