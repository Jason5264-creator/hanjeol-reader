// 문서 파일 → { kind, paragraphs: [{ text, page?, spans? }], pdf? }
// paragraphs[i].page : PDF 쪽 번호 / PPTX 슬라이드 번호 / HWP·HWPX 구역 번호 (1부터)
// paragraphs[i].spans: PDF 전용. [{ s, e, item }] 문단 글자 범위 ↔ pdf.js 텍스트 조각
// paragraphs[i].margin: PDF 전용. 쪽 위('top')·아래('bottom') 가장자리 글
// paragraphs[i].skip  : 'pagenum' 쪽 번호 / 'header' 머리말·꼬리말 / 'footnote' 각주·미주 내용 → 구절로 읽을 때 건너뜀(설정)
// paragraphs[i].notes : 본문 속 각주 번호 위치 [[시작, 끝], ...] (PDF 위첨자 숫자, DOCX 위첨자 등) → 읽을 때 뺌(설정)

import { tl } from './i18n.js';
import { isPageNumber } from './segment.js';
import { finalizeFigures } from './figures.js';

const PDFJS_BASE = new URL('../vendor/pdfjs/', import.meta.url).href;
let pdfjsLib = null;

async function loadPdfjs() {
  if (!pdfjsLib) {
    pdfjsLib = await import('../vendor/pdfjs/pdf.min.mjs');
    pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + 'pdf.worker.min.mjs';
  }
  return pdfjsLib;
}

let scriptPromises = {};
function loadScript(src) {
  if (!scriptPromises[src]) {
    scriptPromises[src] = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = new URL(src, import.meta.url).href;
      el.onload = resolve;
      el.onerror = () => reject(new Error(tl('스크립트를 불러오지 못했습니다: ') + src));
      document.head.appendChild(el);
    });
  }
  return scriptPromises[src];
}

export async function loadJSZip() {
  await loadScript('../vendor/jszip.min.js');
  return window.JSZip;
}

export function fileKind(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (ext === 'pdf') return 'pdf';
  if (ext === 'hwp') return 'hwp';
  if (ext === 'hwpx') return 'hwpx';
  if (ext === 'docx') return 'docx';
  if (ext === 'pptx') return 'pptx';
  if (['txt', 'md', 'text', 'csv', 'log'].includes(ext)) return 'txt';
  if (ext === 'doc' || ext === 'ppt') return 'old-office';
  return 'txt';
}

export async function parseFile(file) {
  const kind = fileKind(file.name);
  const buf = await file.arrayBuffer();
  switch (kind) {
    case 'pdf': return parsePdf(buf);
    case 'hwp': return parseHwp(buf);
    case 'hwpx': return parseZipXml(buf, 'hwpx');
    case 'docx': return parseZipXml(buf, 'docx');
    case 'pptx': return parseZipXml(buf, 'pptx');
    case 'old-office':
      throw new Error(tl('예전 형식(.doc / .ppt)은 아직 지원하지 않습니다. Word·PowerPoint에서 .docx / .pptx 로 저장한 뒤 열어 주세요.'));
    default: return parseTxt(buf);
  }
}

/* ---------------- TXT ---------------- */

export function decodeText(buf) {
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8);
  if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(u8);
  } catch {
    // 한국어 옛 텍스트 파일(EUC-KR / CP949)
    try { return new TextDecoder('euc-kr').decode(u8); } catch { return new TextDecoder().decode(u8); }
  }
}

export function textToParagraphs(text) {
  text = text.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
  const lines = text.split('\n');
  const blank = lines.filter(l => !l.trim()).length;
  let paras;
  if (blank > 0 && blank >= lines.length * 0.1) {
    // 빈 줄로 문단을 나눈 글: 문단 안의 줄바꿈은 공백으로
    paras = text.split(/\n\s*\n/).map(p => p.split('\n').map(s => s.trim()).join(' '));
  } else {
    paras = lines;
  }
  return paras.map(t => t.trim()).filter(Boolean).map(text => ({ text }));
}

function parseTxt(buf) {
  return { kind: 'txt', paragraphs: textToParagraphs(decodeText(buf)) };
}

/* ---------------- PDF ---------------- */

async function parsePdf(buf) {
  const lib = await loadPdfjs();
  const pdf = await lib.getDocument({
    data: new Uint8Array(buf),
    cMapUrl: PDFJS_BASE + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: PDFJS_BASE + 'standard_fonts/',
  }).promise;

  const paragraphs = [];
  const pageItems = [];
  const figures = [];
  for (let pn = 1; pn <= pdf.numPages; pn++) {
    const pageStart = paragraphs.length;
    const page = await pdf.getPage(pn);
    const tc = await page.getTextContent();
    const items = tc.items.filter(it => typeof it.str === 'string');
    pageItems[pn] = items;
    // 쪽의 위·아래 가장자리(쪽 번호, 머리말·꼬리말이 놓이는 곳)
    const vb = page.view; // [x0, y0, x1, y1]
    const y0 = vb[1], H = vb[3] - vb[1];
    const zone = it => {
      const y = it.transform[5] - y0;
      if (y < H * 0.075) return 'bottom';
      if (y > H * 0.915) return 'top';
      return 'body';
    };

    let cur = null;
    let prev = null; // 직전의 글자 있는 조각
    const flush = () => {
      if (cur && cur.text.trim()) paragraphs.push(cur);
      cur = null;
    };
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it.str.trim()) {
        // 띄어쓰기만 든 조각: 같은 문단 안이면 공백 하나로
        if (cur && it.str && !/\s$/.test(cur.text)) cur.text += ' ';
        continue;
      }
      const h = Math.abs(it.transform[3]) || it.height || 10;
      const z = zone(it);
      // 위첨자 각주 번호: 앞 글자보다 작고, 같은 줄에서 살짝 위에 있는 숫자·기호
      if (prev && cur && z === zone(prev) && NOTE_MARK.test(it.str)) {
        const ph = Math.abs(prev.transform[3]) || prev.height || 10;
        const raised = it.transform[5] - prev.transform[5];
        if (h < ph * 0.85 && raised > -ph * 0.15 && raised < ph * 0.9) {
          const st = cur.text.length;
          cur.text += it.str;
          cur.spans.push({ s: st, e: cur.text.length, item: i });
          (cur.notes ||= []).push([st, cur.text.length]);
          continue; // 줄·문단 판단은 본문 글자(prev) 기준으로 계속
        }
      }
      if (prev) {
        const ph = Math.abs(prev.transform[3]) || prev.height || 10;
        const dy = Math.abs(prev.transform[5] - it.transform[5]);
        // 가장자리 글은 본문과 섞지 않고, 줄마다 따로 문단으로
        if (z !== zone(prev) || (z !== 'body' && dy > Math.min(h, ph) * 0.5)) flush();
        else if (dy > Math.min(h, ph) * 0.5) {
          // 줄이 바뀜: 줄 간격이 넓거나 글자 크기가 달라지면(제목 ↔ 본문) 새 문단
          const sizeChange = Math.max(h, ph) / Math.min(h, ph) > 1.15;
          if (dy > Math.max(h, ph) * 1.9 || sizeChange) flush();
          else if (cur && !/[\s-]$/.test(cur.text)) cur.text += ' ';
        }
      }
      if (!cur) {
        cur = z === 'body' ? { text: '', page: pn, spans: [] } : { text: '', page: pn, spans: [], margin: z };
        cur._top = it.transform[5] + h;   // 문단 첫 줄 위쪽 (쪽 좌표, 아래가 0)
      }
      // 각주 내용 판별용: 글자 크기, 쪽 안의 높이(아래=0 ~ 위=1)
      (cur._h ||= []).push(h);
      cur._y = (it.transform[5] - y0) / H;
      const st = cur.text.length;
      cur.text += it.str;
      cur.spans.push({ s: st, e: cur.text.length, item: i });
      prev = it;
    }
    flush();
    // 쪽 속 그림: 그 그림 위쪽보다 아래에서 시작하는 첫 본문 문단 앞에
    if (pdf.numPages <= 400) {
      try {
        const W = vb[2] - vb[0];
        const rects = pdfImageRects(await page.getOperatorList(), lib.OPS)
          .filter(([x0, ry0, x1, y1]) => {
            const w = x1 - x0, h = y1 - ry0;
            return w >= W * 0.12 && h >= H * 0.06 && w * h < W * H * 0.85;
          })
          .sort((a, b) => b[3] - a[3]);
        for (const rect of rects) {
          let at = paragraphs.length;
          for (let k = pageStart; k < paragraphs.length; k++) {
            const q = paragraphs[k];
            if (!q.margin && q._top != null && q._top < rect[3] - 2) { at = k; break; }
          }
          figures.push({ kind: 'image', pdf: { page: pn, rect }, at, page: pn });
        }
      } catch { /* 그림 없이 */ }
    }
    page.cleanup();
  }
  markPageFurniture(paragraphs, pdf.numPages);
  markPdfFootnotes(paragraphs);
  for (const p of paragraphs) { delete p._h; delete p._y; delete p._top; }
  figures.sort((a, b) => a.at - b.at || a.page - b.page);
  return { kind: 'pdf', paragraphs, pdf, pageItems, figures: finalizeFigures(paragraphs, figures) };
}

// 쪽에 그려지는 그림들의 자리 [x0, y0, x1, y1] (쪽 좌표). 겹치는 것(잘게 나뉜 그림)은 하나로
function pdfImageRects(ops, OPS) {
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const rects = [];
  const paint = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintJpegXObject, OPS.paintImageXObjectRepeat].filter(x => x != null));
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], args = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = mul(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (Array.isArray(args?.[0]) && args[0].length === 6) ctm = mul(ctm, args[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (paint.has(fn)) {
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]);
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    }
  }
  const out = [];
  for (const r of rects) {
    const hit = out.find(o => r[0] < o[2] + 2 && r[2] > o[0] - 2 && r[1] < o[3] + 2 && r[3] > o[1] - 2);
    if (hit) { hit[0] = Math.min(hit[0], r[0]); hit[1] = Math.min(hit[1], r[1]); hit[2] = Math.max(hit[2], r[2]); hit[3] = Math.max(hit[3], r[3]); }
    else out.push([...r]);
  }
  return out;
}

// 쪽 가장자리 문단 중 쪽 번호 → skip:'pagenum', 여러 쪽에 되풀이되는 머리말·꼬리말 → skip:'header'
function markPageFurniture(paragraphs, numPages) {
  const margins = paragraphs.filter(p => p.margin);
  const pagesByKey = new Map();
  const keyOf = t => t.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  for (const p of margins) {
    if (isPageNumber(p.text, true)) { p.skip = 'pagenum'; continue; }
    const k = keyOf(p.text);
    if (!pagesByKey.has(k)) pagesByKey.set(k, new Set());
    pagesByKey.get(k).add(p.page);
  }
  const need = Math.max(3, Math.ceil(numPages * 0.3));
  for (const p of margins) {
    if (!p.skip && pagesByKey.get(keyOf(p.text))?.size >= need) p.skip = 'header';
  }
}

// PDF 각주 내용: 본문보다 작은 글씨로 쪽 아래쪽에 있고, 번호·기호로 시작하는 문단
// (그 문단에 이어지는 작은 글씨 문단도 같은 각주로 본다)
function markPdfFootnotes(paragraphs) {
  const median = a => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1] || 0; };
  // 본문 글자 크기 = 글자 수로 가중한 가장 흔한 크기
  const count = new Map();
  for (const p of paragraphs) {
    if (p.skip || !p._h) continue;
    const k = Math.round(median(p._h) * 2) / 2;
    count.set(k, (count.get(k) || 0) + p.text.length);
  }
  let body = 0, best = -1;
  for (const [k, n] of count) if (n > best) { best = n; body = k; }
  if (!body) return;
  let prevNote = null;
  for (const p of paragraphs) {
    if (p.skip || !p._h) { prevNote = null; continue; }
    const small = median(p._h) < body * 0.88;
    const low = p._y < 0.4;
    const startsWithMark = /^\s*(?:[\[(]?\d{1,3}[\])]?[.)]?|[*†‡§¹²³⁴⁵⁶⁷⁸⁹⁰]+)\s*\S/.test(p.text) || (p.notes && p.notes[0]?.[0] === 0);
    if (small && low && (startsWithMark || (prevNote && prevNote.page === p.page))) {
      p.skip = 'footnote';
      prevNote = p;
    } else prevNote = null;
  }
}

/* ---------------- DOCX / HWPX / PPTX (zip + XML) ---------------- */

// 한 문단 요소의 글자만 모은다 (안쪽에 들어 있는 다른 문단은 제외: 따로 처리됨)
// 각주 번호처럼 보이는 짧은 글: "1", "12", "1,2", "3-5", "*", "†", "(2)", "[3]"
const NOTE_MARK = /^\s*[\[(]?\s*(?:\d{1,3}(?:\s*[,\-–]\s*\d{1,3})*|[*†‡§]{1,3})\s*[\])]?\s*$/;

// 위첨자 글자 묶음인가 (docx: w:rPr/w:vertAlign w:val="superscript")
function isSuperscriptRun(r) {
  for (const c of r.children) {
    if (c.localName !== 'rPr') continue;
    for (const v of c.children) {
      if (v.localName === 'vertAlign' && /superscript/i.test(v.getAttribute('w:val') || v.getAttribute('val') || '')) return true;
    }
  }
  return false;
}

// 한 문단 요소의 글자만 모은다 (안쪽 문단은 제외: 따로 처리됨)
// notes 배열이 주어지면 위첨자 각주 번호의 위치를 담는다
function paraText(pEl, notes) {
  let out = '';
  const walk = (n, inT) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) {
        if (inT) out += c.nodeValue;
      } else if (c.nodeType === 1) {
        const ln = c.localName;
        if (ln === 'p' && c !== pEl) continue;
        if (ln === 'Fallback') continue; // docx: 같은 글상자가 두 번 들어 있는 경우
        if (ln === 'tab') out += '\t';
        else if (ln === 'br' || ln === 'lineBreak' || ln === 'cr') out += '\n';
        if (ln === 'r' && notes && isSuperscriptRun(c)) {
          const st = out.length;
          walk(c, inT);
          if (out.length > st && NOTE_MARK.test(out.slice(st))) notes.push([st, out.length]);
          continue;
        }
        walk(c, inT || ln === 't');
      }
    }
  };
  walk(pEl, false);
  return out;
}

// 각주·미주 안의 문단인가 (hwpx: hp:footNote / hp:endNote, docx 글상자 안 각주 등)
function inFootnote(el) {
  for (let n = el.parentNode; n && n.nodeType === 1; n = n.parentNode) {
    if (/^(footNote|endNote|footnote|endnote)$/.test(n.localName)) return true;
  }
  return false;
}

// 가장 바깥 표 (표 안의 표는 그 칸의 글로 본다)
function outerTable(el) {
  let t = null;
  for (let n = el.parentNode; n && n.nodeType === 1; n = n.parentNode) if (n.localName === 'tbl') t = n;
  return t;
}
const ownedBy = (el, tbl) => { for (let n = el.parentNode; n && n.nodeType === 1; n = n.parentNode) if (n.localName === 'tbl') return n === tbl; return false; };
const attrNum = (el, ...names) => { for (const a of names) { const v = el?.getAttribute(a); if (v != null && v !== '') return +v; } return null; };
const childByName = (el, name) => [...(el?.children || [])].find(c => c.localName === name);

// 표 → [[{ t, cs, rs }]] (docx · hwpx · pptx 모두 tr / tc)
function xmlTableRows(tbl, tcs) {
  const grid = [];
  const rows = [...tbl.getElementsByTagName('*')].filter(e => e.localName === 'tr' && ownedBy(e, tbl));
  const above = [];   // docx 세로 병합: 열 → 위 칸
  rows.forEach((tr, r) => {
    const row = [];
    let col = 0;
    for (const tc of [...tr.children].filter(c => c.localName === 'tc')) {
      const texts = [...tc.getElementsByTagName('*')].filter(e => e.localName === 'p').map(p => paraText(p).replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean);
      const t = texts.join('\n');
      const tcPr = childByName(tc, 'tcPr');
      const span = childByName(tc, 'cellSpan');      // hwpx
      const addr = childByName(tc, 'cellAddr');      // hwpx
      let cs = attrNum(childByName(tcPr, 'gridSpan'), 'w:val', 'val') || attrNum(span, 'colSpan') || attrNum(tc, 'gridSpan') || 1;
      let rs = attrNum(span, 'rowSpan') || attrNum(tc, 'rowSpan') || 1;
      if (tc.getAttribute('hMerge') === '1' || tc.getAttribute('vMerge') === '1') { col += cs; continue; }   // pptx 병합된 칸
      const vm = childByName(tcPr, 'vMerge');
      if (vm && !/restart/i.test(vm.getAttribute('w:val') || vm.getAttribute('val') || '')) {
        if (above[col]) above[col].rs = (above[col].rs || 1) + 1;   // docx: 위 칸에 합침
        col += cs; continue;
      }
      const cell = { t, cs, rs };
      tcs?.set(tc, cell);
      const c0 = addr ? attrNum(addr, 'colAddr') ?? col : col;
      const r0 = addr ? attrNum(addr, 'rowAddr') ?? r : r;
      (grid[r0] ||= []).push({ cell, c: c0 });
      if (vm) above[col] = cell;
      else above[col] = null;
      col += cs;
    }
  });
  // 칸 객체를 그대로 두어야 나중에 그림을 붙일 수 있다
  return grid.map(row => (row || []).sort((a, b) => a.c - b.c).map(x => { const c = x.cell; return c; }));
}

// figs 가 주어지면 그림·표를 모은다: 그림은 { kind:'image', ref, at }, 표는 { kind:'table', rows, paras, at }
function xmlParagraphs(xml, page, figs) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const out = [];
  const tables = new Map();
  for (const el of doc.getElementsByTagName('*')) {
    const ln = el.localName;
    if (figs && ln === 'tbl' && !outerTable(el)) {
      const tcs = new Map();
      const f = { kind: 'table', rows: xmlTableRows(el, tcs), paras: [], at: out.length, page, _tcs: tcs };
      tables.set(el, f);
      figs.push(f);
      continue;
    }
    if (figs && (ln === 'blip' || ln === 'img')) {
      const ref = el.getAttribute('r:embed') || el.getAttribute('binaryItemIDRef');
      let inPic = false, bad = false;
      for (let n = el.parentNode; n && n.nodeType === 1; n = n.parentNode) {
        if (n.localName === 'pic') inPic = true;
        if (n.localName === 'Fallback') bad = true;
      }
      if (!ref || !inPic || bad) continue;
      const tb = outerTable(el);
      if (tb) {
        // 표 칸 속 그림: 그 칸에 붙인다
        const f = tables.get(tb);
        let tc = null;
        for (let n = el.parentNode; n && n.nodeType === 1; n = n.parentNode) if (n.localName === 'tc' && f?._tcs.has(n)) { tc = n; break; }
        if (tc) (f._tcs.get(tc).refs ||= []).push(ref);
        continue;
      }
      figs.push({ kind: 'image', ref, at: out.length, page });
      continue;
    }
    if (ln !== 'p') continue;
    const notes = [];
    const raw = paraText(el, notes);
    // 공백 정리 (각주 번호 위치도 함께 옮김)
    let text = '', map = [];
    for (let i = 0; i < raw.length; i++) {
      const ch = /[ \t\u00a0]/.test(raw[i]) ? ' ' : raw[i];
      if (ch === ' ' && (text.endsWith(' ') || !text)) { map.push(text.length); continue; }
      map.push(text.length);
      text += ch;
    }
    map.push(text.length);
    const trimmed = text.trimEnd();
    if (!trimmed) continue;
    const para = page ? { text: trimmed, page } : { text: trimmed };
    if (notes.length) para.notes = notes.map(([a, b]) => [map[a], Math.min(map[b], trimmed.length)]).filter(([a, b]) => b > a);
    if (inFootnote(el)) para.skip = 'footnote';
    const tb = figs && outerTable(el);
    if (tb && tables.has(tb)) { tables.get(tb).paras.push(out.length); para.table = -1; }
    out.push(para);
  }
  return out;
}

const IMG_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };

// 그림 바이트 → 화면에 쓸 주소. 아주 작은 그림(글머리 기호·아이콘)과 열 수 없는 그림은 null
async function imageURL(bytes, ext, inCell = false) {
  const mime = IMG_TYPES[(ext || '').toLowerCase()] || sniffImage(bytes);
  if (!mime || bytes.length < 60) return null;
  const blob = new Blob([bytes], { type: mime });
  if (mime !== 'image/svg+xml') {
    try {
      const bm = await createImageBitmap(blob);
      const small = inCell ? Math.max(bm.width, bm.height) < 24 : Math.max(bm.width, bm.height) < 64 || bm.width * bm.height < 64 * 48;
      bm.close?.();
      if (small) return null;
    } catch { return null; }
  }
  return URL.createObjectURL(blob);
}

function sniffImage(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  return null;
}

function relsMap(xml, base) {
  const m = new Map();
  if (!xml) return m;
  const d = new DOMParser().parseFromString(xml, 'application/xml');
  for (const r of d.getElementsByTagName('*')) {
    if (r.localName !== 'Relationship') continue;
    const target = r.getAttribute('Target') || '';
    if (r.getAttribute('TargetMode') === 'External') continue;
    m.set(r.getAttribute('Id'), new URL(target, 'zip:/' + base).pathname.replace(/^\//, ''));
  }
  return m;
}

const byNumber = re => (a, b) => (+a.match(re)[1]) - (+b.match(re)[1]);

async function parseZipXml(buf, kind) {
  await loadScript('../vendor/jszip.min.js');
  const zip = await window.JSZip.loadAsync(buf);
  const names = Object.keys(zip.files);
  const paragraphs = [];
  const figures = [];
  const text = n => zip.file(n)?.async('string');
  // 한 부분(문서 · 구역 · 슬라이드)을 읽고, 그림 열쇠를 파일 경로로
  const addPart = async (xml, page, resolve) => {
    const figs = [];
    const paras = xmlParagraphs(xml, page, figs);
    for (const f of figs) {
      f.at += paragraphs.length;
      if (f.paras) f.paras = f.paras.map(p => p + paragraphs.length);
      if (f.kind === 'table') {
        for (const cell of f._tcs.values()) {
          for (const ref of cell.refs || []) {
            const path = resolve(ref), file = path && zip.file(path);
            if (!file) continue;
            try {
              const src = await imageURL(await file.async('uint8array'), path.split('.').pop(), true);
              if (src) (cell.imgs ||= []).push(src);
            } catch { /* 빼고 */ }
          }
          delete cell.refs;
        }
        delete f._tcs;
      }
      if (f.kind === 'image') {
        const path = resolve(f.ref);
        delete f.ref;
        const file = path && zip.file(path);
        if (!file) continue;
        try { f.src = await imageURL(await file.async('uint8array'), path.split('.').pop()); } catch { f.src = null; }
        if (!f.src) continue;
      }
      figures.push(f);
    }
    paragraphs.push(...paras);
  };
  if (kind === 'docx') {
    const f = zip.file('word/document.xml');
    if (!f) throw new Error(tl('docx 안에 word/document.xml 이 없습니다.'));
    const rels = relsMap(await text('word/_rels/document.xml.rels'), 'word/document.xml');
    await addPart(await f.async('string'), undefined, id => rels.get(id));
  } else if (kind === 'hwpx') {
    const re = /^Contents\/section(\d+)\.xml$/i;
    const secs = names.filter(n => re.test(n)).sort(byNumber(re));
    if (!secs.length) throw new Error(tl('hwpx 안에서 본문(Contents/section*.xml)을 찾지 못했습니다.'));
    // 그림 열쇠(image1) → BinData/image1.png : content.hpf 의 목록에서
    const items = new Map();
    const hpf = await text(names.find(n => /content\.hpf$/i.test(n)) || 'Contents/content.hpf');
    if (hpf) {
      const d = new DOMParser().parseFromString(hpf, 'application/xml');
      for (const it of d.getElementsByTagName('*')) if (it.localName === 'item') items.set(it.getAttribute('id'), it.getAttribute('href'));
    }
    const find = id => {
      const href = items.get(id);
      if (href && zip.file(href)) return href;
      return names.find(n => new RegExp(`^BinData/${id}\\.`, 'i').test(n)) || null;
    };
    for (const n of secs) await addPart(await zip.file(n).async('string'), +n.match(re)[1] + 1, find);
  } else if (kind === 'pptx') {
    const re = /^ppt\/slides\/slide(\d+)\.xml$/i;
    const slides = names.filter(n => re.test(n)).sort(byNumber(re));
    for (const n of slides) {
      const rels = relsMap(await text(n.replace(/slides\/(slide\d+\.xml)$/i, 'slides/_rels/$1.rels')), n);
      await addPart(await zip.file(n).async('string'), +n.match(re)[1], id => rels.get(id));
    }
  }
  return { kind, paragraphs, figures: finalizeFigures(paragraphs, figures) };
}

/* ---------------- HWP 5.x (한글 바이너리) ---------------- */

// HWP 본문 스트림은 압축 데이터 뒤에 여분 바이트가 붙어 있는 경우가 많아
// 브라우저 DecompressionStream 이 끝에서 오류를 낸다 → 오류 전까지 풀린 내용을 사용
async function inflateRaw(u8) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error(tl('이 브라우저는 HWP 압축 해제를 지원하지 않습니다. 최신 크롬·사파리·엣지에서 열어 주세요.'));
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(u8).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
  } catch (e) {
    // 압축 끝 뒤에 군더더기가 붙은 스트림: 브라우저가 남은 출력을 버리므로 순수 JS로 다시 푼다
    try {
      const r = window.CFB?.utils?._inflateRaw?.(u8);
      const o = r && (r.length != null && !Array.isArray(r) ? r : r[0]);
      if (o && o.length > total) return o instanceof Uint8Array ? o : new Uint8Array(o);
    } catch {}
    if (!total) throw new Error(tl('HWP 본문 압축을 풀지 못했습니다: ') + e.message);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

const HWPTAG_PARA_HEADER = 66;
const HWPTAG_PARA_TEXT = 67;
const HWPTAG_CTRL_HEADER = 71;
const HWPTAG_LIST_HEADER = 72;
const HWPTAG_SHAPE_PICTURE = 85;
const HWPTAG_BIN_DATA = 18;
const CTRL_TABLE = 0x74626c20;   // 'tbl '
const CTRL_GSO = 0x67736f20;     // 'gso ' 그리기 개체 (그림 포함)
// 그 안의 문단을 구절로 읽지 않을 컨트롤: 각주·미주 → 'footnote', 머리말·꼬리말 → 'header'
const HWP_SKIP_CTRL = new Map([
  [0x666e2020, 'footnote'], // 'fn  ' 각주
  [0x656e2020, 'footnote'], // 'en  ' 미주
  [0x68656164, 'header'],   // 'head' 머리말
  [0x666f6f74, 'header'],   // 'foot' 꼬리말
]);

function hwpParaText(u8, off, size) {
  const dv = new DataView(u8.buffer, u8.byteOffset + off, size);
  const n = size >> 1;
  let out = '';
  for (let i = 0; i < n;) {
    const c = dv.getUint16(i * 2, true);
    if (c >= 32) { out += String.fromCharCode(c); i++; continue; }
    // 제어 문자: 0,10,13,24~31 은 1글자 / 나머지는 8글자(16바이트) 크기
    if (c === 0 || c === 10 || c === 13 || c >= 24) {
      if (c === 10) out += '\n';
      else if (c === 30 || c === 31) out += ' ';
      else if (c === 24) out += '-';
      i++;
    } else {
      if (c === 9) out += '\t';
      i += 8;
    }
  }
  return out;
}

async function parseHwp(buf) {
  await loadScript('../vendor/cfb.min.js');
  const CFB = window.CFB;
  const cfb = CFB.read(new Uint8Array(buf), { type: 'array' });
  const streams = {};
  cfb.FullPaths.forEach((p, i) => { streams[p.replace(/^[^/]*\//, '')] = cfb.FileIndex[i]; });

  const header = streams['FileHeader'];
  if (!header) throw new Error(tl('HWP 파일 머리(FileHeader)를 찾지 못했습니다. HWP 5.0 이상 문서인지 확인해 주세요.'));
  const h = new Uint8Array(header.content);
  const sig = new TextDecoder('ascii').decode(h.slice(0, 17));
  if (sig !== 'HWP Document File') throw new Error(tl('HWP 5.0 형식이 아닙니다 (HWP 3.0 이하 문서는 지원하지 않습니다).'));
  const props = new DataView(h.buffer, h.byteOffset).getUint32(36, true);
  const compressed = !!(props & 1);
  if (props & 2) throw new Error(tl('암호가 걸린 HWP 문서는 열 수 없습니다.'));
  if (props & 4) throw new Error(tl('배포용(복사 방지) HWP 문서는 열 수 없습니다.'));

  const re = /^BodyText\/Section(\d+)$/;
  const secNames = Object.keys(streams).filter(n => re.test(n)).sort(byNumber(re));
  if (!secNames.length) throw new Error(tl('HWP 본문(BodyText)을 찾지 못했습니다.'));

  // 그림 파일 이름(BinData/BIN0001.jpg)의 확장자: DocInfo 의 BIN_DATA 목록에서
  const binExt = new Map();
  if (streams['DocInfo']) {
    try {
      let d = new Uint8Array(streams['DocInfo'].content);
      if (compressed) d = await inflateRaw(d);
      const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
      for (let o = 0; o + 4 <= d.length;) {
        const hd = v.getUint32(o, true); o += 4;
        let size = hd >>> 20;
        if (size === 0xfff) { size = v.getUint32(o, true); o += 4; }
        if ((hd & 0x3ff) === HWPTAG_BIN_DATA && size >= 6 && (v.getUint16(o, true) & 0xf) === 1) {
          const id = v.getUint16(o + 2, true), n = v.getUint16(o + 4, true);
          let ext = '';
          for (let k = 0; k < n && o + 6 + k * 2 + 1 < d.length; k++) ext += String.fromCharCode(v.getUint16(o + 6 + k * 2, true));
          binExt.set(id, ext);
        }
        o += size;
      }
    } catch { /* 그림 없이 */ }
  }

  const paragraphs = [];
  const figures = [];
  for (const name of secNames) {
    const secNo = +name.match(re)[1] + 1;
    let u8 = new Uint8Array(streams[name].content);
    if (compressed) u8 = await inflateRaw(u8);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let off = 0;
    let text = null;
    let ctrlLevel = -1;   // 각주·머리말 등 컨트롤의 레코드 깊이 (그 아래 문단들이 그 내용)
    let ctrlKind = null;
    let paraSkip = null;
    let tbl = null;       // 지금 읽는 표 { level, fig, cell }
    let pic = null;       // 그리기 개체(gso) 안에서 그림을 기다리는 중 { level }
    const flush = () => {
      if (text !== null) {
        const t = text.replace(/[ \t\u00a0]+/g, ' ').trim();
        if (t) {
          const para = paraSkip ? { text: t, page: secNo, skip: paraSkip } : { text: t, page: secNo };
          if (tbl) {
            para.table = -1;
            tbl.fig.paras.push(paragraphs.length);
            if (tbl.cell) tbl.cell.t += (tbl.cell.t ? '\n' : '') + t;
          }
          paragraphs.push(para);
        }
      }
      text = null;
    };
    while (off + 4 <= u8.length) {
      const hdr = dv.getUint32(off, true); off += 4;
      const tag = hdr & 0x3ff;
      let size = hdr >>> 20;
      if (size === 0xfff) { size = dv.getUint32(off, true); off += 4; }
      if (off + size > u8.length) break;
      const level = (hdr >>> 10) & 0x3ff;
      if (tbl && level <= tbl.level) { flush(); tbl = null; }
      if (pic && level <= pic.level) pic = null;
      if (ctrlLevel >= 0 && level <= ctrlLevel) { ctrlLevel = -1; ctrlKind = null; }
      if (tag === HWPTAG_CTRL_HEADER && size >= 4 && ctrlLevel < 0) {
        const id = dv.getUint32(off, true);
        const kind = HWP_SKIP_CTRL.get(id);
        if (kind) { ctrlLevel = level; ctrlKind = kind; }
        else if (id === CTRL_TABLE && !tbl) {
          flush();
          const fig = { kind: 'table', cells: [], paras: [], at: paragraphs.length, page: secNo };
          figures.push(fig);
          tbl = { level, fig, cell: null };
        } else if (id === CTRL_GSO && !pic) {
          if (tbl) pic = { level, cell: tbl.cell };   // 표 칸 속 그림
          else { flush(); pic = { level }; }
        }
      }
      if (tag === HWPTAG_LIST_HEADER && tbl && level === tbl.level + 1 && size >= 16) {
        flush();
        tbl.cell = { t: '', c: dv.getUint16(off + 8, true), r: dv.getUint16(off + 10, true), cs: dv.getUint16(off + 12, true) || 1, rs: dv.getUint16(off + 14, true) || 1 };
        tbl.fig.cells.push(tbl.cell);
      }
      if (tag === HWPTAG_SHAPE_PICTURE && pic && size >= 73) {
        const bin = dv.getUint16(off + 71, true);
        if (pic.cell) (pic.cell.bins ||= []).push(bin);
        else if (!tbl) figures.push({ kind: 'image', bin, at: paragraphs.length, page: secNo });
        pic = null;
      }
      if (tag === HWPTAG_PARA_HEADER) { flush(); text = ''; paraSkip = ctrlLevel >= 0 ? ctrlKind : null; }
      else if (tag === HWPTAG_PARA_TEXT) text = (text || '') + hwpParaText(u8, off, size);
      off += size;
    }
    flush();
  }
  // 그림 번호 → 주소
  const loadBin = async (bin, inCell) => {
    const hex = bin.toString(16).toUpperCase().padStart(4, '0');
    const ext = binExt.get(bin);
    const key = (ext && streams[`BinData/BIN${hex}.${ext}`] ? `BinData/BIN${hex}.${ext}` : null)
      || Object.keys(streams).find(n => new RegExp(`^BinData/BIN${hex}\\.`, 'i').test(n));
    if (!key) return null;
    let bytes = new Uint8Array(streams[key].content);
    try {
      if (!sniffImage(bytes)) bytes = await inflateRaw(bytes);
      return await imageURL(bytes, key.split('.').pop(), inCell);
    } catch { return null; }
  };
  // 표 칸 → 줄
  const out = [];
  for (const f of figures) {
    if (f.kind === 'table') {
      const rows = [];
      for (const c of f.cells) {
        for (const bin of c.bins || []) { const src = await loadBin(bin, true); if (src) (c.imgs ||= []).push(src); }
        (rows[c.r] ||= []).push(c);
      }
      f.rows = Array.from(rows, r => (r || []).sort((a, b) => a.c - b.c).map(({ t, cs, rs, imgs }) => (imgs ? { t, cs, rs, imgs } : { t, cs, rs })));
      delete f.cells;
      out.push(f);
      continue;
    }
    f.src = await loadBin(f.bin, false);
    delete f.bin;
    if (f.src) out.push(f);
  }
  return { kind: 'hwp', paragraphs, figures: finalizeFigures(paragraphs, out) };
}

/* ---------------- PDF 원본 보기용 도우미 ---------------- */

export async function renderPdfPage(doc, pn, canvas, cssWidth) {
  const page = await doc.pdf.getPage(pn);
  const base = page.getViewport({ scale: 1 });
  const scale = cssWidth / base.width;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const vp = page.getViewport({ scale: scale * dpr });
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  canvas.style.width = cssWidth + 'px';
  canvas.style.height = (base.height * scale) + 'px';
  if (canvas._task) { try { canvas._task.cancel(); } catch {} }
  const task = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
  canvas._task = task;
  try { await task.promise; } catch (e) { if (e?.name !== 'RenderingCancelledException') throw e; }
  return { viewport: page.getViewport({ scale }), Util: pdfjsLib.Util };
}

export async function pdfPageSize(doc, pn) {
  const page = await doc.pdf.getPage(pn);
  const v = page.getViewport({ scale: 1 });
  return { w: v.width, h: v.height };
}

// 문단 글자 범위 [s,e) 에 해당하는 사각형들 (CSS 픽셀, 쪽 왼쪽 위 기준)
export function pdfRangeRects(doc, para, s, e, viewport, Util) {
  const items = doc.pageItems[para.page];
  const rects = [];
  for (const sp of para.spans) {
    if (sp.e <= s || sp.s >= e) continue;
    const it = items[sp.item];
    const tx = Util.transform(viewport.transform, it.transform);
    const fh = Math.hypot(tx[2], tx[3]) || 10;
    const w = it.width * viewport.scale;
    const len = Math.max(1, sp.e - sp.s);
    const a = Math.max(0, s - sp.s) / len;
    const b = Math.min(len, e - sp.s) / len;
    rects.push({ x: tx[4] + w * a, y: tx[5] - fh, w: Math.max(2, w * (b - a)), h: fh * 1.15 });
  }
  return rects;
}

// 쪽 위 한 점 (CSS 픽셀) → { para, offset } 가장 가까운 글 조각
export function pdfHit(doc, pn, x, y, viewport, Util) {
  const items = doc.pageItems[pn];
  let best = null, bestD = Infinity;
  doc.paragraphs.forEach((para, pi) => {
    if (para.page !== pn) return;
    for (const sp of para.spans) {
      const it = items[sp.item];
      const tx = Util.transform(viewport.transform, it.transform);
      const fh = Math.hypot(tx[2], tx[3]) || 10;
      const w = it.width * viewport.scale;
      const dx = x < tx[4] ? tx[4] - x : x > tx[4] + w ? x - tx[4] - w : 0;
      const dy = y < tx[5] - fh ? tx[5] - fh - y : y > tx[5] ? y - tx[5] : 0;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        const frac = w > 0 ? Math.min(1, Math.max(0, (x - tx[4]) / w)) : 0;
        best = { para: pi, offset: sp.s + Math.round(frac * (sp.e - sp.s)) };
      }
    }
  });
  return bestD < 40 * 40 ? best : null;
}
