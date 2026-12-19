// 그림 · 사진 · 표를 한 장(한 구절)으로 보여 주기
// - 문서를 읽을 때 그림·표를 doc.figures 에 모은다: { id, kind:'image'|'table', at, page, ... }
//   at = 원래 자리 (이 번호의 문단 바로 앞). 문단 번호는 바뀌지 않으므로 예전 필기·책갈피가 그대로 맞는다
// - 표 안의 글 문단은 para.table = 표 번호, 그림·표 제목 문단은 para.caption = 번호 로 표시해 두고
//   한절 보기에서는 표·그림 한 장으로 대신 보여 준다
// - 본문이 "그림 3", "표 2", "Figure 1" 처럼 가리키면 그 문단이 끝난 바로 뒤에 그 그림·표를 보여 준다
import { tl } from './i18n.js';

export const FIG_S = 1000000;   // 그림 구절의 열쇠: "문단:1000000+번호" (글 구절과 겹치지 않게)

const TYPE_WORDS = '그림|표|사진|도표|도판|차트|Figure|Fig\\.?|Table|Photo|Chart|Exhibit|Plate|Image';
const NUM = '(\\d+(?:[-.‐–]\\d+)?)';
// 제목 꼴: "그림 1.", "<표 2>", "[그림 3-1]", "Figure 4:"
const CAP_RE = new RegExp(`^\\s*[<\\[(〈《【［]?\\s*(${TYPE_WORDS})\\s*\\.?\\s*${NUM}(?!\\d)\\s*([>\\])〉》】］.:：)]|\\s|$)`, 'i');
// 본문 속 가리킴 (앞이 다른 글자면 아님: "발표 3", "대표 2" 등)
const REF_RE = new RegExp(`(?<![가-힣A-Za-z])(${TYPE_WORDS})\\s*\\.?\\s*${NUM}(?![\\d])`, 'gi');

function typeClass(w) {
  w = w.toLowerCase().replace('.', '');
  if (w === '표' || w === 'table') return 'T';
  if (w === '사진' || w === 'photo') return 'P';
  if (w === '도표' || w === '차트' || w === 'chart' || w === 'exhibit') return 'C';
  return 'F';   // 그림, figure, fig, 도판, plate, image
}
const normNum = n => n.replace(/\s+/g, '').replace(/[.‐–]/g, '-');
const keyOf = (w, n) => typeClass(w) + normNum(n);

// "그림 1. 제목" → { key:'F1', word:'그림', num:'1' }
export function captionLabel(text) {
  const m = String(text || '').match(CAP_RE);
  if (!m) return null;
  return { key: keyOf(m[1], m[2]), word: m[1], num: normNum(m[2]) };
}

// 구절이 가리키는 그림·표 열쇠들 (차례·목록처럼 제목 꼴로 시작하는 줄은 가리킴으로 치지 않음)
export function figureRefs(text) {
  const t = String(text || '');
  const lead = t.match(CAP_RE);
  if (lead && /^[>\])〉》】］.:：]|^\s*$/.test(lead[3] || '')) return [];
  if (/\.{4,}|…{2,}|·{4,}/.test(t)) return [];
  const out = [];
  for (const m of t.matchAll(REF_RE)) {
    const k = keyOf(m[1], m[2]);
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

// 표가 진짜 표인지(글 상자처럼 생긴 틀 표는 글로 읽는 편이 낫다)
function isRealTable(rows) {
  const cells = rows.flat().filter(c => c);
  const nCols = Math.max(0, ...rows.map(r => r.reduce((s, c) => s + (c ? c.cs || 1 : 0), 0)));
  if (rows.length < 2 || nCols < 2) return false;   // 한 줄짜리·한 칸짜리는 제목 상자·글 상자인 경우가 많다
  const filled = cells.filter(c => c.t.trim() || c.imgs?.length);
  if (!filled.length) return false;
  // 칸이 몇 개 안 되는데 한 칸에 문단이 많으면 쪽을 나누는 틀
  if (cells.length <= 4 && cells.some(c => c.t.split('\n').length >= 5)) return false;
  if (filled.reduce((n, c) => n + c.t.length, 0) > 400 * Math.max(1, rows.length) / 2 && cells.length <= 6) return false;
  const avg = filled.reduce((s, c) => s + c.t.length, 0) / filled.length;
  if (avg > 160) return false;                   // 칸마다 긴 글: 쪽 꾸밈용 틀
  if (nCols < 2 && avg > 60) return false;       // 한 줄짜리 세로 틀
  return true;
}

// 문서를 다 읽은 뒤: 번호 붙이기, 틀 표 걸러 내기, 제목 문단 짝짓기
export function finalizeFigures(paragraphs, figures) {
  const out = [];
  for (const f of figures) {
    if (f.kind === 'table' && !isRealTable(f.rows)) {
      for (const p of f.paras || []) delete paragraphs[p]?.table;
      continue;
    }
    f.id = out.length;
    for (const p of f.paras || []) if (paragraphs[p]) paragraphs[p].table = f.id;
    out.push(f);
  }
  const used = new Set();
  for (const f of out) {
    const first = f.paras?.length ? f.paras[0] : f.at;
    const last = f.paras?.length ? f.paras[f.paras.length - 1] + 1 : f.at;
    const before = first - 1, after = last;
    const ok = p => {
      const para = paragraphs[p];
      if (!para || used.has(p) || para.table != null || para.skip) return null;
      if (para.text.length > 220) return null;
      if (f.page != null && para.page != null && para.page !== f.page) return null;
      const lab = captionLabel(para.text);
      if (!lab) return null;
      if (f.kind === 'table' ? lab.key[0] !== 'T' : lab.key[0] === 'T') return null;
      return lab;
    };
    // 표는 제목이 위에, 그림은 아래에 있는 경우가 많다
    const order = f.kind === 'table' ? [before, after] : [after, before];
    for (const p of order) {
      const lab = ok(p);
      if (!lab) continue;
      used.add(p);
      paragraphs[p].caption = f.id;
      f.capPara = p;
      f.caption = paragraphs[p].text.trim();
      f.label = lab;
      break;
    }
  }
  return out;
}

function figText(f) {
  if (f.caption) return f.caption;
  if (f.kind === 'table') {
    const head = (f.rows[0] || []).filter(Boolean).map(c => c.t.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' · ');
    return `[${tl('표')}] ${head}`.slice(0, 90).trim();
  }
  return `[${tl('그림')}]`;
}

// 글 구절 사이에 그림·표 구절을 넣는다. mode: 'ref' 가리킨 곳 / 'inline' 원래 자리
export function placeFigures(verses, figures, mode) {
  if (!figures?.length || mode === 'off') return verses;
  const byKey = new Map();
  for (const f of figures) if (f.label && !byKey.has(f.label.key)) byKey.set(f.label.key, f);
  const after = new Map();   // 글 구절 번호 i 뒤에 넣을 그림들
  const placed = new Set();
  if (mode === 'ref') {
    verses.forEach((v, i) => {
      for (const k of figureRefs(v.text)) {
        const f = byKey.get(k);
        if (!f || placed.has(f.id)) continue;
        // 그 구절이 든 문단이 끝나는 곳 뒤에
        let j = i;
        while (j + 1 < verses.length && verses[j + 1].p === v.p) j++;
        placed.add(f.id);
        if (!after.has(j)) after.set(j, []);
        after.get(j).push(f);
      }
    });
  }
  const before = new Map();  // 원래 자리: 글 구절 번호 i 앞에 (없으면 맨 끝)
  for (const f of figures) {
    if (placed.has(f.id)) continue;
    let i = verses.findIndex(v => v.p >= f.at);
    if (i < 0) i = verses.length;
    if (!before.has(i)) before.set(i, []);
    before.get(i).push(f);
  }
  const fv = f => ({ p: f.at, s: FIG_S + f.id, e: FIG_S + f.id, text: figText(f), fig: f });
  const out = [];
  for (let i = 0; i <= verses.length; i++) {
    for (const f of before.get(i) || []) out.push(fv(f));
    if (i === verses.length) break;
    out.push(verses[i]);
    for (const f of after.get(i) || []) out.push(fv(f));
  }
  return out;
}

/* ---------------- 보여 주기 ---------------- */

export function tableElement(f) {
  const t = document.createElement('table');
  t.className = 'fig-table';
  for (const row of f.rows) {
    const tr = document.createElement('tr');
    for (const c of row) {
      if (!c) continue;
      const td = document.createElement(row === f.rows[0] && f.rows.length > 1 ? 'th' : 'td');
      for (const src of c.imgs || []) {
        const im = document.createElement('img');
        im.className = 'cell-img';
        im.src = src;
        im.alt = '';
        im.draggable = false;
        td.appendChild(im);
      }
      if (c.t) td.appendChild(document.createTextNode(c.t));
      if (c.cs > 1) td.colSpan = c.cs;
      if (c.rs > 1) td.rowSpan = c.rs;
      tr.appendChild(td);
    }
    t.appendChild(tr);
  }
  return t;
}

// 그림의 주소 (PDF 는 그 쪽의 그 부분을 잘라 그린다)
export async function figureSrc(doc, f) {
  if (f.src) return f.src;
  if (!f.pdf || !doc?.pdf) return null;
  f._p ||= (async () => {
    const page = await doc.pdf.getPage(f.pdf.page);
    const [x0, y0, x1, y1] = f.pdf.rect;
    const w = x1 - x0, h = y1 - y0;
    const scale = Math.min(4, Math.max(1, 1400 / w));
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    // 쪽 좌표(아래가 0) → 화면 좌표(위가 0)
    const [vx, vy] = vp.convertToViewportPoint(x0, y1);
    await page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -vx, -vy] }).promise;
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    f.src = URL.createObjectURL(blob);
    return f.src;
  })();
  return f._p;
}

export function figureLabelText(f) {
  if (f.label) return `${f.label.word} ${f.label.num}`;
  return f.kind === 'table' ? tl('표') : tl('그림');
}

export { figText };
