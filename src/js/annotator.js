// Pen / tablet annotation engine. Works in a logical coordinate space and
// renders to pixel canvases at any scale. Shared by the studio and the overlay.

export const TOOLS = ['pen', 'highlighter', 'eraser', 'laser', 'line', 'arrow', 'rect', 'ellipse', 'text'];

const LASER_LIFE = 900; // ms a laser trail stays visible

export class Annotator {
  constructor({ width, height, scale = 1 }) {
    this.w = width;
    this.h = height;
    this.tool = 'pen';
    this.color = '#ff3b5c';
    this.size = 6;
    this.strokes = [];
    this.redoStack = [];
    this.current = null;
    this.laser = [];
    this.laserDown = false;
    this.lastPenTime = 0;
    this.onChange = null;
    this.onTextRequest = null;
    this.base = document.createElement('canvas');
    this.live = document.createElement('canvas');
    this.setScale(scale);
  }

  setScale(scale) {
    this.scale = scale;
    for (const c of [this.base, this.live]) {
      c.width = Math.round(this.w * scale);
      c.height = Math.round(this.h * scale);
    }
    this.bctx = this.base.getContext('2d');
    this.lctx = this.live.getContext('2d');
    this.redrawAll();
  }

  get isEmpty() { return this.strokes.length === 0; }

  // ---------- input ----------
  pointerDown(pt, opts = {}) {
    // Palm rejection: ignore touch shortly after a pen was used.
    if (pt.pointerType === 'pen') this.lastPenTime = performance.now();
    if (pt.pointerType === 'touch' && performance.now() - this.lastPenTime < 1500) return false;

    const tool = opts.eraser ? 'eraser' : this.tool;
    if (tool === 'laser') {
      this.laserDown = true;
      this.laser.push({ x: pt.x, y: pt.y, t: performance.now() });
      return true;
    }
    if (tool === 'text') {
      if (this.onTextRequest) this.onTextRequest({ x: pt.x, y: pt.y, color: this.color, size: this.textSize() });
      return false;
    }
    this.current = {
      tool,
      color: this.color,
      size: tool === 'highlighter' ? this.size * 3.2 : tool === 'eraser' ? Math.max(this.size * 4, 24) : this.size,
      pressureAware: pt.pointerType === 'pen',
      points: [this.point(pt)],
    };
    this.redoStack.length = 0;
    if (tool === 'eraser') this.eraseSegment(this.current, 0);
    return true;
  }

  pointerMove(pts) {
    if (this.laserDown) {
      const now = performance.now();
      for (const p of pts) this.laser.push({ x: p.x, y: p.y, t: now });
      return;
    }
    const s = this.current;
    if (!s) return;
    if (['line', 'arrow', 'rect', 'ellipse'].includes(s.tool)) {
      const p = this.point(pts[pts.length - 1]);
      s.points[1] = p;
      if (pts[pts.length - 1].shift) this.constrain(s);
      return;
    }
    for (const raw of pts) {
      const last = s.points[s.points.length - 1];
      const p = this.point(raw);
      // light stabilizer for smooth handwriting
      p.x = last.x + (p.x - last.x) * 0.62;
      p.y = last.y + (p.y - last.y) * 0.62;
      if (Math.hypot(p.x - last.x, p.y - last.y) < 0.6) continue;
      s.points.push(p);
      if (s.tool === 'eraser') this.eraseSegment(s, s.points.length - 1);
    }
  }

  pointerUp() {
    if (this.laserDown) { this.laserDown = false; return; }
    const s = this.current;
    if (!s) return;
    this.current = null;
    if (s.tool !== 'eraser') {
      if (s.points.length === 1 && ['line', 'arrow', 'rect', 'ellipse'].includes(s.tool)) return;
      renderStroke(this.bctx, s, this.scale);
    }
    this.strokes.push(s);
    this.changed();
  }

  hover(pt) {
    // Laser dot follows the pen even when not pressed
    if (this.tool === 'laser') this.laserHover = pt ? { x: pt.x, y: pt.y } : null;
  }

  commitText({ x, y, text, color, size }) {
    if (!text || !text.trim()) return;
    const s = { tool: 'text', x, y, text, color, size };
    this.strokes.push(s);
    this.redoStack.length = 0;
    renderStroke(this.bctx, s, this.scale);
    this.changed();
  }

  textSize() { return Math.round(18 + this.size * 4); }

  point(pt) {
    let p = 1;
    if (pt.pointerType === 'pen') p = pt.pressure > 0 ? pt.pressure : 0.5;
    return { x: pt.x, y: pt.y, p };
  }

  constrain(s) {
    const [a, b] = s.points;
    if (s.tool === 'rect' || s.tool === 'ellipse') {
      const d = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      b.x = a.x + Math.sign(b.x - a.x || 1) * d;
      b.y = a.y + Math.sign(b.y - a.y || 1) * d;
    } else {
      const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      b.x = a.x + Math.cos(ang) * len;
      b.y = a.y + Math.sin(ang) * len;
    }
  }

  eraseSegment(s, i) {
    const ctx = this.bctx;
    ctx.save();
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = s.size;
    ctx.beginPath();
    const a = s.points[Math.max(0, i - 1)];
    const b = s.points[i];
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x + 0.01, b.y);
    ctx.stroke();
    ctx.restore();
  }

  // ---------- history ----------
  undo() {
    if (!this.strokes.length) return;
    this.redoStack.push(this.strokes.pop());
    this.redrawAll();
    this.changed();
  }

  redo() {
    if (!this.redoStack.length) return;
    this.strokes.push(this.redoStack.pop());
    this.redrawAll();
    this.changed();
  }

  clear() {
    if (!this.strokes.length) return;
    this.redoStack = [...this.strokes].reverse();
    this.strokes = [];
    this.redrawAll();
    this.changed();
  }

  redrawAll() {
    const ctx = this.bctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.base.width, this.base.height);
    for (const s of this.strokes) {
      if (s.tool === 'eraser') {
        for (let i = 0; i < s.points.length; i++) this.eraseSegment(s, i);
      } else {
        renderStroke(ctx, s, this.scale);
      }
    }
  }

  changed() { if (this.onChange) this.onChange(); }

  // ---------- output ----------
  // Draws the annotation layer onto ctx, which is already in logical coordinates.
  drawTo(ctx) {
    ctx.drawImage(this.base, 0, 0, this.w, this.h);
    if (this.current && this.current.tool !== 'eraser') {
      const l = this.lctx;
      l.setTransform(1, 0, 0, 1, 0, 0);
      l.clearRect(0, 0, this.live.width, this.live.height);
      renderStroke(l, this.current, this.scale);
      ctx.drawImage(this.live, 0, 0, this.w, this.h);
    }
    this.drawLaser(ctx);
  }

  get hasLiveContent() {
    return !!this.current || this.laser.length > 0 || !!this.laserHover;
  }

  drawLaser(ctx) {
    const now = performance.now();
    this.laser = this.laser.filter((p) => now - p.t < LASER_LIFE);
    const pts = this.laser;
    const color = this.color;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (pts.length > 1) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 18;
      for (let i = 1; i < pts.length; i++) {
        const age = (now - pts[i].t) / LASER_LIFE;
        if (pts[i].t - pts[i - 1].t > 120) continue; // separate strokes
        ctx.globalAlpha = Math.max(0, 1 - age);
        ctx.strokeStyle = color;
        ctx.lineWidth = 7 * (1 - age * 0.6);
        ctx.beginPath();
        ctx.moveTo(pts[i - 1].x, pts[i - 1].y);
        ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      }
    }
    const dot = this.laserDown && pts.length ? pts[pts.length - 1] : this.laserHover;
    if (dot) {
      ctx.globalAlpha = 1;
      ctx.shadowColor = color;
      ctx.shadowBlur = 24;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

// ---------- stroke rendering ----------
export function renderStroke(ctx, s, scale = 1) {
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;

  switch (s.tool) {
    case 'pen': drawPen(ctx, s); break;
    case 'highlighter': {
      ctx.globalAlpha = 0.34;
      ctx.lineWidth = s.size;
      ctx.lineCap = 'square';
      pathThrough(ctx, s.points);
      ctx.stroke();
      break;
    }
    case 'line':
    case 'arrow': {
      const [a, b] = s.points;
      if (!b) break;
      ctx.lineWidth = s.size;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      if (s.tool === 'arrow') {
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        const head = Math.max(16, s.size * 3.6);
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(b.x - head * Math.cos(ang - 0.45), b.y - head * Math.sin(ang - 0.45));
        ctx.lineTo(b.x - head * Math.cos(ang + 0.45), b.y - head * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'rect': {
      const [a, b] = s.points;
      if (!b) break;
      ctx.lineWidth = s.size;
      const r = Math.min(10, Math.abs(b.x - a.x) / 4, Math.abs(b.y - a.y) / 4);
      ctx.beginPath();
      ctx.roundRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y), r);
      ctx.stroke();
      break;
    }
    case 'ellipse': {
      const [a, b] = s.points;
      if (!b) break;
      ctx.lineWidth = s.size;
      ctx.beginPath();
      ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'text': {
      ctx.font = `600 ${s.size}px "Segoe UI", -apple-system, "SF Pro Text", "Noto Sans Bengali", system-ui, sans-serif`;
      ctx.textBaseline = 'top';
      const lines = String(s.text).split('\n');
      lines.forEach((ln, i) => ctx.fillText(ln, s.x, s.y + i * s.size * 1.25));
      break;
    }
    default: break;
  }
  ctx.restore();
}

function pathThrough(ctx, pts) {
  ctx.beginPath();
  if (pts.length === 1) {
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[0].x + 0.01, pts[0].y);
    return;
  }
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
}

function drawPen(ctx, s) {
  const pts = s.points;
  if (!s.pressureAware) {
    ctx.lineWidth = s.size;
    pathThrough(ctx, pts);
    ctx.stroke();
    return;
  }
  // Pressure-sensitive: variable width, smoothed between midpoints.
  const width = (p) => s.size * (0.22 + 1.0 * Math.pow(p, 0.8));
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, width(pts[0].p) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  let prevMid = pts[0];
  let prevW = width(pts[0].p);
  for (let i = 1; i < pts.length; i++) {
    const cur = pts[i];
    const next = pts[i + 1];
    const mid = next ? { x: (cur.x + next.x) / 2, y: (cur.y + next.y) / 2 } : cur;
    const w = width(cur.p);
    ctx.lineWidth = (prevW + w) / 2;
    ctx.beginPath();
    ctx.moveTo(prevMid.x, prevMid.y);
    ctx.quadraticCurveTo(cur.x, cur.y, mid.x, mid.y);
    ctx.stroke();
    prevMid = mid;
    prevW = w;
  }
}

// Collect coalesced pointer events (smooth tablet input) mapped through `map`.
export function eventPoints(e, map) {
  const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
  const evs = list.length ? list : [e];
  return evs.map((ev) => {
    const { x, y } = map(ev);
    return { x, y, pressure: ev.pressure, pointerType: ev.pointerType || e.pointerType, shift: e.shiftKey };
  });
}
