// 형광펜·색연필 필기
// 획(stroke)은 구절 글상자 기준 0~1 비율 좌표로 저장 → 확대/축소해도 대략 같은 자리에 남음
// { tool: 'hl'|'pen', color, pts: [[x, y, pressure], ...] }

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

export class InkLayer {
  constructor(under, over) {
    this.under = under; // 형광펜: 글자 아래
    this.over = over;   // 색연필: 글자 위
    this.strokes = [];
    this.active = null;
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
      this.active = { tool: 'eraser' };
      this.erase(x, y);
      return;
    }
    this.active = { tool: tool.tool, color: tool.color, pts: [[...this.toNorm(x, y), pressure || 0.5]] };
    this.redraw();
  }

  move(x, y, pressure) {
    if (!this.active) return;
    if (this.active.tool === 'eraser') { this.erase(x, y); return; }
    this.active.pts.push([...this.toNorm(x, y), pressure || 0.5]);
    this.redraw();
  }

  end() {
    const a = this.active;
    this.active = null;
    if (a && a.tool !== 'eraser' && a.pts.length) {
      this.strokes.push(a);
      this.redraw();
      return a;
    }
    this.redraw();
    return null;
  }

  cancel() { this.active = null; this.redraw(); }

  erase(x, y) {
    const r = this.em * 0.6;
    const before = this.strokes.length;
    this.strokes = this.strokes.filter(s => !s.pts.some(([nx, ny]) => {
      const [sx, sy] = this.toScreen(nx, ny);
      const o = this.origin;
      return Math.hypot(sx + o.left - x, sy + o.top - y) < r;
    }));
    if (this.strokes.length !== before) {
      this.redraw();
      this.onErase?.();
    }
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
      ctx.globalAlpha = 0.42;
      ctx.lineWidth = this.em * 1.05;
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
      ctx.globalAlpha = 0.95;
      const base = Math.max(1.5, this.em * 0.09);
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
