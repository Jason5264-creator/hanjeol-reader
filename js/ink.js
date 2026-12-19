// 형광펜·색연필 필기
// 획(stroke)은 구절 글상자 기준 0~1 비율 좌표로 저장 → 확대/축소해도 대략 같은 자리에 남음
// { tool: 'hl'|'pen', color, pts: [[x, y, pressure], ...], w?: 굵기 배율, a?: 형광펜 진하기(0~1) }
// w·a 가 없는 예전 획은 기본값으로 그린다

export const TOOLS = [
  { id: 'hl-yellow', tool: 'hl', color: '#f5d300', label: '노랑 형광펜' },
  { id: 'hl-green', tool: 'hl', color: '#3ddc84', label: '초록 형광펜' },
  { id: 'hl-pink', tool: 'hl', color: '#ff5fa2', label: '분홍 형광펜' },
  { id: 'hl-blue', tool: 'hl', color: '#4fc3f7', label: '하늘 형광펜' },
  { id: 'pen-red', tool: 'pen', color: '#ff5252', label: '빨강 색연필' },
  { id: 'pen-blue', tool: 'pen', color: '#64b5f6', label: '파랑 색연필' },
  { id: 'pen-white', tool: 'pen', color: '#f5f5f5', label: '흰색 색연필' },
  { id: 'eraser', tool: 'eraser', color: '#999', label: '지우개' },
];

export const HL_ALPHA = 0.42;   // 형광펜 기본 진하기
export const HL_W = 1.05;              // 형광펜 굵기 (글자 크기 배)
export const PEN_W = 0.09;             // 색연필 굵기 (글자 크기 배)
const ERASER_R = 0.6;           // 지우개 반지름 (글자 크기 배)

export class InkLayer {
  constructor(under, over) {
    this.under = under; // 형광펜: 글자 아래
    this.over = over;   // 색연필: 글자 위
    this.strokes = [];
    this.active = null;
    this.opts = { hlWidth: 1, hlAlpha: HL_ALPHA, penWidth: 1, eraserSize: 1, eraserMode: 'stroke' };
    this.box = null;    // 구절 글상자 (화면 좌표)
    this.em = 32;
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    for (const c of [this.under, this.over]) {
      const r = c.getBoundingClientRect();
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this.origin = this.under.getBoundingClientRect();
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
    const o = this.opts;
    this.active = tool.tool === 'hl'
      ? { tool: 'hl', color: tool.color, w: o.hlWidth, a: o.hlAlpha, pts: [] }
      : { tool: tool.tool, color: tool.color, w: o.penWidth, pts: [] };
    this.active.pts.push([...this.toNorm(x, y), pressure || 0.5]);
    this.redraw();
  }

  move(x, y, pressure) {
    if (!this.active) return;
    if (this.active.tool === 'eraser') {
      // 빠르게 문질러도 빈틈 없이: 지난 자리와 사이를 촘촘히
      const { x: px, y: py } = this.active;
      const step = Math.max(2, this.eraserRadius() / 2);
      const n = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / step));
      for (let i = 1; i <= n; i++) this.erase(px + (x - px) * i / n, py + (y - py) * i / n);
      this.active.x = x; this.active.y = y;
      this.redraw();
      return;
    }
    this.active.pts.push([...this.toNorm(x, y), pressure || 0.5]);
    this.redraw();
  }

  end() {
    const a = this.active;
    this.active = null;
    if (a && a.tool !== 'eraser' && a.pts.length) {
      this.snapshot();
      this._strokes = [...this._strokes, a];
      this.redraw();
      return a;
    }
    this.redraw();
    return null;
  }

  cancel() { this.active = null; this.redraw(); }

  eraserRadius() { return this.em * ERASER_R * (this.opts.eraserSize || 1); }

  // 'stroke': 닿은 획을 통째로 / 'part': 닿은 부분만 (획이 둘로 나뉠 수 있음)
  erase(x, y) {
    const r = this.eraserRadius();
    const o = this.origin;
    const hit = ([nx, ny]) => { const [sx, sy] = this.toScreen(nx, ny); return Math.hypot(sx + o.left - x, sy + o.top - y) < r; };
    let changed = false;
    const out = [];
    for (const s of this._strokes) {
      if (!s.pts.some(hit)) { out.push(s); continue; }
      changed = true;
      if (this.opts.eraserMode !== 'part') continue;
      let run = [];
      for (const pt of s.pts) {
        if (hit(pt)) { if (run.length) out.push({ ...s, pts: run }); run = []; }
        else run.push(pt);
      }
      if (run.length) out.push({ ...s, pts: run });
    }
    if (!changed) return;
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

  redraw() {
    this.clearCanvas();
    if (!this.box) return;
    const all = this.active && this.active.tool !== 'eraser' ? [...this.strokes, this.active] : this.strokes;
    for (const s of all) this.drawStroke(s);
    // 지우개 동그라미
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

  drawStroke(s) {
    const hl = s.tool === 'hl';
    const ctx = (hl ? this.under : this.over).getContext('2d');
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = s.color;
    if (hl) {
      // 한 획을 한 번에 그려야 겹친 부분이 진해지지 않는다
      ctx.globalAlpha = s.a ?? HL_ALPHA;
      ctx.lineWidth = this.em * HL_W * (s.w || 1);
      ctx.lineCap = 'butt';
      ctx.beginPath();
      s.pts.forEach(([nx, ny], i) => {
        const [x, y] = this.toScreen(nx, ny);
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      });
      if (s.pts.length === 1) { const [x, y] = this.toScreen(s.pts[0][0], s.pts[0][1]); ctx.lineTo(x + 0.5, y); }
      ctx.stroke();
    } else {
      // 색연필: 필압에 따라 굵기가 달라짐
      ctx.globalAlpha = 1;   // 반투명이면 마디마다 겹쳐 점이 보인다
      const base = Math.max(1, this.em * PEN_W * (s.w || 1));
      for (let i = 0; i < s.pts.length; i++) {
        const [nx, ny, p] = s.pts[i];
        const [x, y] = this.toScreen(nx, ny);
        const [px, py] = i ? this.toScreen(s.pts[i - 1][0], s.pts[i - 1][1]) : [x - 0.1, y];
        ctx.lineWidth = base * (0.5 + (p || 0.5));
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(x, y); ctx.stroke();
      }
    }
    ctx.restore();
  }
}
