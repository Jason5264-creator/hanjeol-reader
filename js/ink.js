// 형광펜 · 색연필 · 볼펜 · 만년필 필기
// 획(stroke)은 구절 글상자 기준 0~1 비율 좌표로 저장 → 확대/축소해도 대략 같은 자리에 남음
// { tool: 'hl'|'pen'|'ball'|'fountain', color, pts: [[x, y, pressure], ...],
//   w?: 굵기 배율, a?: 진하기(0~1), line?: 'solid'|'dashed'|'double' (일직선) }
// w·a·line 이 없는 예전 획은 기본값(자유선)으로 그린다
// color 'fg' = 지금 글자색 (밝은 배경·어두운 배경 어디서나 보이게)
import { tl } from './i18n.js';

export const TOOLS = [
  { id: 'hl-yellow', tool: 'hl', color: '#f5d300', label: tl('노랑 형광펜') },
  { id: 'hl-green', tool: 'hl', color: '#3ddc84', label: tl('초록 형광펜') },
  { id: 'hl-pink', tool: 'hl', color: '#ff5fa2', label: tl('분홍 형광펜') },
  { id: 'hl-blue', tool: 'hl', color: '#4fc3f7', label: tl('하늘 형광펜') },
  { id: 'pen-red', tool: 'pen', color: '#ff5252', label: tl('빨강 색연필') },
  { id: 'pen-blue', tool: 'pen', color: '#64b5f6', label: tl('파랑 색연필') },
  { id: 'pen-white', tool: 'pen', color: '#f5f5f5', label: tl('흰색 색연필') },
  { id: 'ball-fg', tool: 'ball', color: 'fg', label: tl('글자색 볼펜') },
  { id: 'ball-blue', tool: 'ball', color: '#4d8dff', label: tl('파랑 볼펜') },
  { id: 'ball-red', tool: 'ball', color: '#ff4d5e', label: tl('빨강 볼펜') },
  { id: 'fountain-fg', tool: 'fountain', color: 'fg', label: tl('글자색 만년필') },
  { id: 'fountain-blue', tool: 'fountain', color: '#6f8cff', label: tl('청색 만년필') },
  { id: 'eraser', tool: 'eraser', color: '#999', label: tl('지우개') },
  { id: 'lasso', tool: 'lasso', color: 'var(--accent)', label: tl('올가미 (선택)') },
];

export const KIND_NAMES = { hl: tl('형광펜'), pen: tl('색연필'), ball: tl('볼펜'), fountain: tl('만년필'), eraser: tl('지우개'), lasso: tl('올가미 (선택)') };

export const HL_ALPHA = 0.42;   // 형광펜 기본 진하기
const BASE_W = { hl: 1.05, pen: 0.09, ball: 0.045, fountain: 0.085 }; // 굵기 (글자 크기 배)
const ERASER_R = 0.6;           // 지우개 반지름 (글자 크기 배)
const NIB = -Math.PI / 4;       // 만년필 펜촉 각도
const SNAP = Math.tan(10 * Math.PI / 180); // 일직선: 10° 안쪽이면 수평으로

export const DEFAULT_OPTS = {
  hlWidth: 1, hlAlpha: HL_ALPHA, penWidth: 1, penAlpha: 1, ballWidth: 1, ballAlpha: 1,
  fountainWidth: 1, fountainAlpha: 1, eraserSize: 1, eraserMode: 'stroke', lineMode: 'free',
};

export class InkLayer {
  constructor(under, over) {
    this.under = under; // 형광펜: 글자 아래
    this.over = over;   // 펜 종류: 글자 위
    this.strokes = [];
    this.active = null;
    this.opts = { ...DEFAULT_OPTS };
    this.box = null;    // 구절 글상자 (화면 좌표)
    this.em = 32;
    this.scratch = document.createElement('canvas');
  }

  // 밖에서 획을 통째로 바꾸면(다른 구절로 옮김 등) 되돌리기 기록도 새로
  get strokes() { return this._strokes; }
  set strokes(v) { this._strokes = v; this.hist = []; }

  snapshot() {
    this.hist.push(this._strokes.slice());
    if (this.hist.length > 60) this.hist.shift();
  }

  undo() {
    if (!this.hist.length) return false;
    this._strokes = this.hist.pop();
    this.redraw();
    return true;
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    for (const c of [this.under, this.over]) {
      const r = c.getBoundingClientRect();
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this.dpr = dpr;
    this.scratch.width = this.over.width;
    this.scratch.height = this.over.height;
    this.origin = this.under.getBoundingClientRect();
  }

  setFrame(box, em) {
    this.box = box;
    this.em = em;
  }

  toNorm(x, y) {
    const b = this.box;
    return [(x - b.left) / b.width, (y - b.top) / b.height];
  }

  toScreen(nx, ny) {
    const b = this.box, o = this.origin;
    return [b.left + nx * b.width - o.left, b.top + ny * b.height - o.top];
  }

  begin(tool, x, y, pressure) {
    if (tool.tool === 'eraser') {
      this.active = { tool: 'eraser', saved: false, x, y };
      this.erase(x, y);
      this.redraw();
      return;
    }
    const o = this.opts, k = tool.tool;
    this.active = { tool: k, color: tool.color, w: o[k + 'Width'] ?? 1, a: o[k + 'Alpha'] ?? 1, pts: [] };
    if (o.lineMode && o.lineMode !== 'free') { this.active.line = o.lineMode; this.active.x0 = x; this.active.y0 = y; }
    this.active.pts.push([...this.toNorm(x, y), pressure || 0.5]);
    this.redraw();
  }

  move(x, y, pressure) {
    const a = this.active;
    if (!a) return;
    if (a.tool === 'eraser') {
      // 빠르게 문질러도 빈틈 없이: 지난 자리와 사이를 촘촘히
      const { x: px, y: py } = a;
      const step = Math.max(2, this.eraserRadius() / 2);
      const n = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / step));
      for (let i = 1; i <= n; i++) this.erase(px + (x - px) * i / n, py + (y - py) * i / n);
      a.x = x; a.y = y;
      this.redraw();
      return;
    }
    if (a.line) {
      // 일직선: 시작점과 지금 점 두 개만. 거의 수평이면 수평으로 맞춤 (밑줄)
      if (Math.abs(y - a.y0) < Math.abs(x - a.x0) * SNAP) y = a.y0;
      a.pts = [a.pts[0], [...this.toNorm(x, y), 0.5]];
    } else {
      a.pts.push([...this.toNorm(x, y), pressure || 0.5]);
    }
    this.redraw();
  }

  end() {
    const a = this.active;
    this.active = null;
    if (a && a.tool !== 'eraser' && a.pts.length) {
      delete a.x0; delete a.y0;
      if (a.line) {
        if (a.pts.length < 2) { this.redraw(); return null; }   // 톡 한 번은 선이 아님
        a.pts = this.densify(a.pts);
      }
      this.snapshot();
      this._strokes = [...this._strokes, a];
      this.redraw();
      return a;
    }
    this.redraw();
    return null;
  }

  // 일직선을 촘촘한 점으로: 지우개로 부분 지우기가 되도록
  densify([p0, p1]) {
    const [x0, y0] = this.toScreen(p0[0], p0[1]), [x1, y1] = this.toScreen(p1[0], p1[1]);
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(3, this.em * 0.2)));
    const out = [];
    for (let i = 0; i <= n; i++) out.push([p0[0] + (p1[0] - p0[0]) * i / n, p0[1] + (p1[1] - p0[1]) * i / n, 0.5]);
    return out;
  }

  cancel() { this.active = null; this.redraw(); }

  eraserRadius() { return this.em * ERASER_R * (this.opts.eraserSize || 1); }

  // 'stroke': 닿은 획을 통째로 / 'part': 닿은 부분만 (획이 둘로 나뉠 수 있음)
  // 바뀌면 새 배열, 안 바뀌면 null
  eraseFrom(strokes, x, y) {
    const r = this.eraserRadius();
    const o = this.origin;
    const hit = ([nx, ny]) => { const [sx, sy] = this.toScreen(nx, ny); return Math.hypot(sx + o.left - x, sy + o.top - y) < r; };
    let changed = false;
    const out = [];
    for (const s of strokes) {
      if (!s.pts.some(hit)) { out.push(s); continue; }
      changed = true;
      if (this.opts.eraserMode !== 'part') continue;
      let run = [];
      for (const pt of s.pts) {
        if (hit(pt)) { if (run.length > 1 || (run.length && !s.line)) out.push({ ...s, pts: run }); run = []; }
        else run.push(pt);
      }
      if (run.length > 1 || (run.length && !s.line)) out.push({ ...s, pts: run });
    }
    return changed ? out : null;
  }

  erase(x, y) {
    const out = this.eraseFrom(this._strokes, x, y);
    if (!out) return;
    if (this.active && !this.active.saved) { this.snapshot(); this.active.saved = true; }
    this._strokes = out;
    this.redraw();
    this.onErase?.();
  }

  clearCanvas() {
    for (const c of [this.under, this.over]) {
      const ctx = c.getContext('2d');
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height); ctx.restore();
    }
  }

  fgColor() {
    return getComputedStyle(document.body).getPropertyValue('--fg').trim() || '#ece8df';
  }

  redraw() {
    this.clearCanvas();
    if (!this.box) return;
    this._fg = null;
    const all = this.active && this.active.tool !== 'eraser' ? [...this._strokes, this.active] : this._strokes;
    for (const s of all) this.drawStroke(s);
    this.drawEraserRing();
  }

  drawEraserRing() {
    if (this.active?.tool === 'eraser') {
      const ctx = this.over.getContext('2d');
      const o = this.origin;
      ctx.save();
      ctx.beginPath();
      ctx.arc(this.active.x - o.left, this.active.y - o.top, this.eraserRadius(), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.setLineDash([4, 3]); ctx.stroke();
      ctx.restore();
    }
  }

  // 한 획을 따로 불투명하게 그린 뒤 진하기만큼 얹는다 → 겹친 마디가 진해지거나 점이 보이지 않음
  drawStroke(s) {
    const kind = BASE_W[s.tool] ? s.tool : 'pen';
    const target = (kind === 'hl' ? this.under : this.over).getContext('2d');
    const sc = this.scratch, ctx = sc.getContext('2d');
    if (sc.width !== this.over.width || sc.height !== this.over.height) { sc.width = this.over.width; sc.height = this.over.height; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, sc.width, sc.height);
    const dpr = this.dpr || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const color = s.color === 'fg' ? (this._fg ||= this.fgColor()) : s.color;
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pts = s.pts.map(([nx, ny, p]) => [...this.toScreen(nx, ny), p ?? 0.5]);
    if (pts.length === 1) pts.push([pts[0][0] + 0.5, pts[0][1], pts[0][2]]);
    const lw = this.em * BASE_W[kind] * (s.w || 1);
    const minW = kind === 'hl' ? 3 : 1;

    if (s.line || kind === 'hl' || kind === 'ball') {
      this.pathLine(ctx, pts, Math.max(minW, lw), s.line, kind);
    } else if (kind === 'pen') {
      // 색연필: 필압에 따라 굵기가 달라짐
      for (let i = 1; i < pts.length; i++) {
        const [x, y, p] = pts[i], [px, py] = pts[i - 1];
        ctx.lineWidth = Math.max(1, lw * (0.5 + p));
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(x, y); ctx.stroke();
      }
    } else {
      // 만년필: 펜촉 방향에 따라 굵고 가늘어짐 + 필압
      let prevW = null;
      for (let i = 1; i < pts.length; i++) {
        const [x, y, p] = pts[i], [px, py] = pts[i - 1];
        const ang = Math.atan2(y - py, x - px);
        let w = lw * (0.3 + 0.9 * Math.abs(Math.sin(ang - NIB))) * (0.6 + 0.8 * p);
        if (prevW != null) w = prevW * 0.55 + w * 0.45;   // 갑자기 바뀌지 않게
        prevW = w;
        ctx.lineWidth = Math.max(0.8, w);
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(x, y); ctx.stroke();
      }
    }

    target.save();
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.globalAlpha = s.a ?? (kind === 'hl' ? HL_ALPHA : 1);
    target.drawImage(sc, 0, 0);
    target.restore();
  }

  // 고른 굵기로 한 줄 (실선 · 점선 · 두 줄)
  pathLine(ctx, pts, lw, line, kind) {
    const trace = (dx = 0, dy = 0) => {
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x + dx, y + dy) : ctx.moveTo(x + dx, y + dy)));
      ctx.stroke();
    };
    if (kind === 'hl') ctx.lineCap = 'butt';
    if (line === 'double') {
      // 시작→끝 방향의 수직으로 두 줄
      const [x0, y0] = pts[0], [x1, y1] = pts[pts.length - 1];
      const len = Math.hypot(x1 - x0, y1 - y0) || 1;
      const nx = -(y1 - y0) / len, ny = (x1 - x0) / len;
      const each = kind === 'hl' ? lw * 0.3 : Math.max(1, lw * 0.8);
      const off = kind === 'hl' ? lw * 0.3 : each / 2 + Math.max(1.5, lw * 0.9);
      ctx.lineWidth = each;
      trace(nx * off, ny * off);
      trace(-nx * off, -ny * off);
      return;
    }
    ctx.lineWidth = lw;
    if (line === 'dashed') {
      ctx.lineCap = 'butt';
      const d = Math.max(4, lw * (kind === 'hl' ? 1.2 : 3));
      ctx.setLineDash([d, d * (kind === 'hl' ? 0.4 : 0.8)]);
    }
    trace();
    ctx.setLineDash([]);
  }
}

// 도구 모음 견본: 작은 캔버스에 지금 설정으로 한 획
export function drawSample(canvas, tool, opts) {
  const layer = new InkLayer(canvas, canvas);
  layer.resize();
  const r = canvas.getBoundingClientRect();
  layer.setFrame(r, 20);
  layer.opts = opts;
  if (tool.tool === 'eraser') {
    layer.strokes = [];
    layer.clearCanvas();
    const ctx = canvas.getContext('2d');
    const rad = Math.min(r.height / 2 - 1, 20 * ERASER_R * (opts.eraserSize || 1));
    ctx.beginPath(); ctx.arc(r.width / 2, r.height / 2, rad, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fill();
    ctx.setLineDash([3, 3]); ctx.strokeStyle = '#ccc'; ctx.lineWidth = 1.5; ctx.stroke();
    return;
  }
  if (tool.tool === 'lasso') {
    // 견본: 앰버 점선 올가미 고리
    layer.strokes = [];
    layer.clearCanvas();
    const ctx = canvas.getContext('2d');
    const c = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#eab35d';
    ctx.save();
    ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.setLineDash([4, 3]); ctx.lineCap = 'round';
    ctx.shadowColor = c; ctx.shadowBlur = 5;
    ctx.beginPath();
    ctx.ellipse(r.width / 2, r.height / 2, r.width * 0.34, r.height * 0.30, -0.18, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }
  const k = tool.tool;
  const line = opts.lineMode && opts.lineMode !== 'free' ? opts.lineMode : undefined;
  const pts = line
    ? [[0.1, 0.5, 0.5], [0.9, 0.5, 0.5]]
    : Array.from({ length: 17 }, (_, i) => [0.1 + 0.8 * i / 16, 0.5 + 0.22 * Math.sin(i / 16 * Math.PI * 2), 0.5]);
  layer.strokes = [{ tool: k, color: tool.color, w: opts[k + 'Width'] ?? 1, a: opts[k + 'Alpha'] ?? 1, line, pts }];
  layer.redraw();
}

// 화면가득 보기의 필기: 문단마다 따로, 문단 상자 기준 0~1 비율 좌표로 저장
// data = { 문단번호: [획...] }. 화면에 보이는 문단만 그린다 (캔버스는 화면 크기)
export class FlowInk extends InkLayer {
  constructor(under, over, visibleParas) {
    super(under, over);
    this.visibleParas = visibleParas;   // () => [{ p, rect }] (화면 좌표)
    this.data = {};
    this.fhist = [];
  }

  paraAt(y) {
    const list = this.visibleParas();
    let best = null, bd = Infinity;
    for (const it of list) {
      const d = y < it.rect.top ? it.rect.top - y : y > it.rect.bottom ? y - it.rect.bottom : 0;
      if (d < bd) { bd = d; best = it; }
    }
    return best;
  }

  begin(tool, x, y, pressure) {
    if (tool.tool === 'eraser') {
      this.active = { tool: 'eraser', saved: {}, x, y };
      this.eraseAll(x, y);
      this.redraw();
      return;
    }
    const at = this.paraAt(y);
    if (!at) return;
    this.ap = at.p;
    this.box = at.rect;
    super.begin(tool, x, y, pressure);
  }

  move(x, y, pressure) {
    const a = this.active;
    if (!a) return;
    if (a.tool === 'eraser') {
      const { x: px, y: py } = a;
      const step = Math.max(2, this.eraserRadius() / 2);
      const n = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / step));
      for (let i = 1; i <= n; i++) this.eraseAll(px + (x - px) * i / n, py + (y - py) * i / n);
      a.x = x; a.y = y;
      this.redraw();
      return;
    }
    this.box = this.paraBox(this.ap) || this.box;
    super.move(x, y, pressure);
  }

  end() {
    const a = this.active;
    if (!a || a.tool === 'eraser') { this.active = null; this.redraw(); return null; }
    this.box = this.paraBox(this.ap) || this.box;
    // super.end 은 this._strokes 에 붙이므로, 그 문단 획을 잠시 넣어 두고 돌려받는다
    const p = this.ap;
    const before = this.data[p] || [];
    this._strokes = before;
    this.hist = [];
    const s = super.end();
    if (s) {
      this.fhist.push({ p, prev: before });
      if (this.fhist.length > 60) this.fhist.shift();
      this.data[p] = this._strokes;
    }
    this._strokes = [];
    this.redraw();
    return s;
  }

  paraBox(p) { return this.visibleParas().find(it => it.p === p)?.rect; }

  eraseAll(x, y) {
    let any = false;
    for (const it of this.visibleParas()) {
      const cur = this.data[it.p];
      if (!cur?.length) continue;
      this.box = it.rect;
      const out = this.eraseFrom(cur, x, y);
      if (!out) continue;
      if (!this.active.saved[it.p]) { this.fhist.push({ p: it.p, prev: cur }); this.active.saved[it.p] = true; }
      if (out.length) this.data[it.p] = out; else delete this.data[it.p];
      any = true;
    }
    if (any) this.onErase?.();
  }

  undo() {
    const h = this.fhist.pop();
    if (!h) return false;
    if (h.prev.length) this.data[h.p] = h.prev; else delete this.data[h.p];
    this.redraw();
    return true;
  }

  redraw() {
    this.clearCanvas();
    this._fg = null;
    const list = this.visibleParas();
    for (const it of list) {
      const strokes = this.data[it.p];
      if (!strokes?.length) continue;
      this.box = it.rect;
      for (const s of strokes) this.drawStroke(s);
    }
    if (this.active && this.active.tool !== 'eraser') {
      this.box = this.paraBox(this.ap) || this.box;
      if (this.box) this.drawStroke(this.active);
    }
    this.drawEraserRing();
  }
}
