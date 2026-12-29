// ⭕ 올가미(선택): 자유곡선으로 그린 닫힌 루프 안의 낱말·문장을 찾는다
// 기하 판정과 글자 고르기는 화면(DOM) 없이도 도는 순수 함수로 두고,
// 그리는 동안의 앰버 점선/빛 경로만 LassoOverlay 가 캔버스에 그린다.
// 올가미는 필기 획으로 저장되지 않는다 (ink.js 의 획과 따로 움직임).

/* ---------- 순수 기하 ---------- */

export function polygonBounds(poly) {
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const p of poly) {
    const x = p[0], y = p[1];
    if (x < l) l = x;
    if (x > r) r = x;
    if (y < t) t = y;
    if (y > b) b = y;
  }
  return { l, t, r, b, w: r - l, h: b - t };
}

// 레이 캐스팅: 점 (x, y) 가 다각형 안이면 true (변 위는 안쪽으로 봄)
export function pointInPolygon(x, y, poly) {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const cross = (x - xi) * (yj - yi) - (y - yi) * (xj - xi);
    if (Math.abs(cross) < 1e-9 && x >= Math.min(xi, xj) - 1e-9 && x <= Math.max(xi, xj) + 1e-9
      && y >= Math.min(yi, yj) - 1e-9 && y <= Math.max(yi, yj) + 1e-9) return true;
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

export function pathLength(poly) {
  let len = 0;
  for (let i = 1; i < poly.length; i++) len += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
  return len;
}

// 신발끈 공식: 다각형 넓이 (절댓값)
export function polygonArea(poly) {
  const n = poly.length;
  if (n < 3) return 0;
  let s = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) s += (poly[j][0] * poly[i][1]) - (poly[i][0] * poly[j][1]);
  return Math.abs(s) / 2;
}

// 궤적 점들이 무게 중심 둘레를 돈 각도 (라디안, 감김 방향과 무관하게 절댓값)
// 닫힌 고리는 약 2π, 직선은 약 π 이하, 활 모양은 그 사이
export function sweepAngle(poly) {
  const n = poly.length;
  if (n < 3) return 0;
  let cx = 0, cy = 0;
  for (const p of poly) { cx += p[0]; cy += p[1]; }
  cx /= n; cy /= n;
  let prev = Math.atan2(poly[0][1] - cy, poly[0][0] - cx), total = 0;
  for (let i = 1; i < n; i++) {
    const a = Math.atan2(poly[i][1] - cy, poly[i][0] - cx);
    let d = a - prev;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    total += d;
    prev = a;
  }
  return Math.abs(total);
}

// 손을 뗀 궤적이 '글자를 감싼 닫힌 올가미'인지 판정한다
// 돌려줌: { ok, reason?, bbox, len, gap, sweep, area, closed }
export function assessLoop(poly, opt = {}) {
  const minW = opt.minW ?? 24;
  const minH = opt.minH ?? 16;
  const minLen = opt.minLen ?? 60;
  if (!poly || poly.length < 4) return { ok: false, reason: 'short' };
  const bb = polygonBounds(poly);
  const len = pathLength(poly);
  const gap = Math.hypot(poly[0][0] - poly[poly.length - 1][0], poly[0][1] - poly[poly.length - 1][1]);
  const sweep = sweepAngle(poly);
  const area = polygonArea(poly);
  const base = { bbox: bb, len, gap, sweep, area };
  if (bb.w < minW || bb.h < minH) return { ok: false, reason: 'small', ...base };
  if (len < minLen) return { ok: false, reason: 'short', ...base };
  const diag = Math.hypot(bb.w, bb.h) || 1;
  // 시작점과 끝점이 가깝거나(닫힘), 거의 한 바퀴(약 286°) 이상 돌았으면 닫힌 고리로 본다
  const closed = gap <= Math.max(28, diag * 0.30) || sweep >= 5.0;
  const out = { ...base, closed };
  if (!closed) return { ok: false, reason: 'open', ...out };
  if (sweep < 3.5) return { ok: false, reason: 'not-loop', ...out };     // 왕복·지그재그처럼 감김이 없는 궤적
  if (area < bb.w * bb.h * 0.12) return { ok: false, reason: 'flat', ...out };
  return { ok: true, ...out };
}

/* ---------- 순수 글자 고르기 ---------- */

// 낱말 경계: 한글·영문·숫자·가나·한자·키릴을 한 낱말로 묶는다 (낱말 안의 ' - ’ 는 포함)
const WORD_CH = '0-9A-Za-z\\u00C0-\\u024F\\u0400-\\u04FF\\u3040-\\u30FF\\u4E00-\\u9FFF\\uAC00-\\uD7A3\\u3131-\\u318E';
const WORD_RE = new RegExp(`[${WORD_CH}][${WORD_CH}'’-]*`, 'g');

export function segmentWords(text) {
  const out = [];
  if (!text) return out;
  WORD_RE.lastIndex = 0;
  let m;
  while ((m = WORD_RE.exec(text))) out.push([m.index, m.index + m[0].length]);
  return out;
}

// hits[i] = 글자 i 의 가운데가 올가미 안인지 (0/1, true/false)
// 낱말을 우선 고른다: 낱말 글자의 절반을 넘게(정확히 절반은 뺌: 이웃 낱말을 살짝 스친 것) 안에 있으면 낱말 전체를 고른다.
// 하나도 없으면 가장 많이 걸친 낱말(34% 이상) 하나 → 그래도 없으면 걸친 글자 이어짐.
// 돌려줌: { ok, start, end, text, mode: 'word'|'phrase'|'verse'|'run',
//          words: [[a,b]..], primaryIdx, primary, primaryStart, primaryEnd } 또는 null
export function pickFromHits(text, hits, opt = {}) {
  if (!text) return null;
  const words = opt.words || segmentWords(text);
  const centroid = opt.centroid;
  const charPos = opt.charPos;
  const ratio = opt.ratio ?? 0.5;
  const countIn = w => {
    let n = 0;
    for (let i = w[0]; i < w[1]; i++) if (hits[i]) n++;
    return n;
  };
  let picked = words.filter(w => {
    const n = countIn(w);
    return n > 0 && n / (w[1] - w[0]) > ratio;
  });
  if (!picked.length) {
    let best = null, bestR = 0;
    for (const w of words) {
      const r = countIn(w) / (w[1] - w[0]);
      if (r > bestR) { bestR = r; best = w; }
    }
    if (best && bestR >= 0.34) picked = [best];
  }
  if (!picked.length) {
    // 글자가 아닌 부분만 걸린 경우: 걸친 글자가 이어진 덩어리에서 앞뒤 공백을 덜어 낸다
    let best = null;
    for (let i = 0; i < text.length;) {
      if (!hits[i]) { i++; continue; }
      let j = i;
      while (j < text.length && hits[j]) j++;
      let a = i, b = j;
      i = j;
      while (a < b && /\s/.test(text[a])) a++;
      while (b > a && /\s/.test(text[b - 1])) b--;
      if (a >= b) continue;
      const sub = text.slice(a, b);
      if (!segmentWords(sub).length) continue;
      if (!best || b - a > best[1] - best[0]) best = [a, b, sub];
    }
    if (!best) return null;
    const [a, b, sub] = best;
    return {
      ok: true, start: a, end: b, text: sub.trim(), mode: 'run',
      words: [[a, b]], primaryIdx: 0, primary: sub.trim(), primaryStart: a, primaryEnd: b,
    };
  }
  picked.sort((x, y) => x[0] - y[0]);
  const start = picked[0][0], end = picked[picked.length - 1][1];
  const nonSpace = s => s.replace(/\s+/g, '').length;
  const total = nonSpace(text);
  const whole = picked.length === words.length
    || (total > 0 && nonSpace(text.slice(start, end)) / total >= 0.85);
  // 대표 낱말: 궤적 중심(centroid)에 가장 가까운 낱말. 자리를 모르면 가장 긴 낱말
  let primaryIdx = 0;
  if (picked.length > 1) {
    if (centroid && charPos) {
      let bd = Infinity;
      picked.forEach((w, k) => {
        let cx = 0, cy = 0, n = 0;
        for (let i = w[0]; i < w[1]; i++) {
          const p = charPos[i];
          if (p) { cx += p[0]; cy += p[1]; n++; }
        }
        if (!n) return;
        const d = Math.hypot(cx / n - centroid[0], cy / n - centroid[1]);
        if (d < bd) { bd = d; primaryIdx = k; }
      });
    } else {
      primaryIdx = picked.reduce((bi, w, k) => (w[1] - w[0] > picked[bi][1] - picked[bi][0] ? k : bi), 0);
    }
  }
  const pw = picked[primaryIdx];
  const selText = whole ? text.trim() : text.slice(start, end).trim();
  return {
    ok: true,
    start: whole ? (text.length - text.trimStart().length) : start,
    end: whole ? text.trimEnd().length : end,
    text: selText,
    mode: whole ? 'verse' : picked.length === 1 ? 'word' : 'phrase',
    words: picked,
    primaryIdx,
    primary: text.slice(pw[0], pw[1]),
    primaryStart: pw[0],
    primaryEnd: pw[1],
  };
}

/* ---------- 화면에 그리기 ---------- */

function hexA(hex, a) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// 화면 전체를 덮는 투명 캔버스에 올가미 궤적을 그린다 (pointer-events: none)
// 궤적은 화면(client) 좌표로 저장한다.
export class LassoOverlay {
  constructor(canvas) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.pts = [];
    this.frozen = null;
    this.active = false;
    this.dpr = 1;
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const w = window.innerWidth, h = window.innerHeight;
    this.dpr = dpr;
    this.c.width = Math.round(w * dpr);
    this.c.height = Math.round(h * dpr);
    this.c.style.width = w + 'px';
    this.c.style.height = h + 'px';
    if (this.ctx) this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.redraw();
  }

  accent() {
    try { return getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#eab35d'; } catch { return '#eab35d'; }
  }

  begin(x, y) {
    this.active = true;
    this.frozen = null;
    this.pts = [[x, y]];
    this.redraw();
  }

  move(x, y) {
    if (!this.active) return;
    const p = this.pts[this.pts.length - 1];
    if (!p || Math.hypot(x - p[0], y - p[1]) < 2.5) return;   // 촘촘한 점은 줄여 다각형을 가볍게
    this.pts.push([x, y]);
    this.redraw();
  }

  // 손을 떼면 궤적을 얼려 두고(닫힌 루프로) 점들을 돌려준다
  end() {
    if (!this.active) return [];
    this.active = false;
    const pts = this.pts.slice();
    if (pts.length) this.frozen = pts;
    this.pts = [];
    this.redraw();
    return pts;
  }

  cancel() {
    this.active = false;
    this.pts = [];
    this.frozen = null;
    this.redraw();
  }

  freeze(pts) {
    this.active = false;
    this.pts = [];
    this.frozen = pts && pts.length ? pts.slice() : null;
    this.redraw();
  }

  clear() {
    this.active = false;
    this.pts = [];
    this.frozen = null;
    this.redraw();
  }

  redraw() {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.c.width / (this.dpr || 1), h = this.c.height / (this.dpr || 1);
    ctx.clearRect(0, 0, w, h);
    const pts = this.active ? this.pts : this.frozen;
    if (!pts || pts.length < 2) return;
    const c = this.accent();
    const first = pts[0], last = pts[pts.length - 1];
    const bb = polygonBounds(pts);
    const diag = Math.hypot(bb.w, bb.h) || 1;
    const near = Math.hypot(last[0] - first[0], last[1] - first[1]) < Math.max(36, diag * 0.22);
    const trace = close => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      if (close) ctx.closePath();
    };
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    if ((near || !this.active) && pts.length >= 4) {
      // 닫히는 느낌: 안쪽에 은은한 앰버 빛
      trace(true);
      ctx.fillStyle = hexA(c, 0.09);
      ctx.fill();
    }
    // 번지는 빛 두 겹
    trace(false);
    ctx.strokeStyle = hexA(c, 0.20);
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.strokeStyle = hexA(c, 0.36);
    ctx.lineWidth = 5;
    ctx.stroke();
    // 앰버 점선 (손을 떼면 닫힌 고리로 이어 그린다)
    if (!this.active) trace(true);
    else {
      trace(false);
      if (near) { ctx.lineTo(pts[0][0], pts[0][1]); }
    }
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = c;
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.setLineDash([]);
    if (this.active) {
      ctx.beginPath();
      ctx.arc(last[0], last[1], 3.2, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    }
    ctx.restore();
  }
}
