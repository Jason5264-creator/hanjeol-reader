// 문서 파일 → { kind, paragraphs: [{ text, page?, spans? }], pdf? }
// paragraphs[i].page : PDF 쪽 번호 / PPTX 슬라이드 번호 / HWP·HWPX 구역 번호 (1부터)
// paragraphs[i].spans: PDF 전용. [{ s, e, item }] 문단 글자 범위 ↔ pdf.js 텍스트 조각
// paragraphs[i].margin: PDF 전용. 쪽 위('top')·아래('bottom') 가장자리 글
// paragraphs[i].skip  : 'pagenum' 쪽 번호 / 'header' 머리말·꼬리말 / 'footnote' 각주·미주 내용 → 구절로 읽을 때 건너뜀(설정)
// paragraphs[i].notes : 본문 속 각주 번호 위치 [[시작, 끝], ...] (PDF 위첨자 숫자, DOCX 위첨자 등) → 읽을 때 뺌(설정)

import { tl } from './i18n.js';
import { isPageNumber } from './segment.js';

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
  for (let pn = 1; pn <= pdf.numPages; pn++) {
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
      if (!cur) cur = z === 'body' ? { text: '', page: pn, spans: [] } : { text: '', page: pn, spans: [], margin: z };
      // 각주 내용 판별용: 글자 크기, 쪽 안의 높이(아래=0 ~ 위=1)
      (cur._h ||= []).push(h);
      cur._y = (it.transform[5] - y0) / H;
      const st = cur.text.length;
      cur.text += it.str;
      cur.spans.push({ s: st, e: cur.text.length, item: i });
      prev = it;
    }
    flush();
    page.cleanup();
  }
  markPageFurniture(paragraphs, pdf.numPages);
  markPdfFootnotes(paragraphs);
  for (const p of paragraphs) { delete p._h; delete p._y; }
  return { kind: 'pdf', paragraphs, pdf, pageItems };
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

function xmlParagraphs(xml, page) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const out = [];
  for (const el of doc.getElementsByTagName('*')) {
    if (el.localName !== 'p') continue;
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
    out.push(para);
  }
  return out;
}

const byNumber = re => (a, b) => (+a.match(re)[1]) - (+b.match(re)[1]);

async function parseZipXml(buf, kind) {
  await loadScript('../vendor/jszip.min.js');
  const zip = await window.JSZip.loadAsync(buf);
  const names = Object.keys(zip.files);
  const paragraphs = [];
  if (kind === 'docx') {
    const f = zip.file('word/document.xml');
    if (!f) throw new Error(tl('docx 안에 word/document.xml 이 없습니다.'));
    paragraphs.push(...xmlParagraphs(await f.async('string')));
  } else if (kind === 'hwpx') {
    const re = /^Contents\/section(\d+)\.xml$/i;
    const secs = names.filter(n => re.test(n)).sort(byNumber(re));
    if (!secs.length) throw new Error(tl('hwpx 안에서 본문(Contents/section*.xml)을 찾지 못했습니다.'));
    for (const n of secs) paragraphs.push(...xmlParagraphs(await zip.file(n).async('string'), +n.match(re)[1] + 1));
  } else if (kind === 'pptx') {
    const re = /^ppt\/slides\/slide(\d+)\.xml$/i;
    const slides = names.filter(n => re.test(n)).sort(byNumber(re));
    for (const n of slides) paragraphs.push(...xmlParagraphs(await zip.file(n).async('string'), +n.match(re)[1]));
  }
  return { kind, paragraphs };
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

  const paragraphs = [];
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
    const flush = () => {
      if (text !== null) {
        const t = text.replace(/[ \t\u00a0]+/g, ' ').trim();
        if (t) paragraphs.push(paraSkip ? { text: t, page: secNo, skip: paraSkip } : { text: t, page: secNo });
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
      if (ctrlLevel >= 0 && level <= ctrlLevel) { ctrlLevel = -1; ctrlKind = null; }
      if (tag === HWPTAG_CTRL_HEADER && size >= 4 && ctrlLevel < 0) {
        const kind = HWP_SKIP_CTRL.get(dv.getUint32(off, true));
        if (kind) { ctrlLevel = level; ctrlKind = kind; }
      }
      if (tag === HWPTAG_PARA_HEADER) { flush(); text = ''; paraSkip = ctrlLevel >= 0 ? ctrlKind : null; }
      else if (tag === HWPTAG_PARA_TEXT) text = (text || '') + hwpParaText(u8, off, size);
      off += size;
    }
    flush();
  }
  return { kind: 'hwp', paragraphs };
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
