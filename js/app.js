import { tl, isEn, locale, enOf, translateDOM, resolveLang } from './i18n.js';
import { parseFile, loadJSZip, textToParagraphs, renderPdfPage, pdfPageSize, pdfRangeRects, pdfHit } from './parsers.js';
import { segmentDocument, isSkippedPara } from './segment.js';
import { InkLayer, FlowInk, TOOLS, KIND_NAMES, DEFAULT_OPTS as INK_DEFAULTS, drawSample } from './ink.js';
import { LassoOverlay, assessLoop, pointInPolygon, polygonBounds, pickFromHits } from './lasso.js';
import * as store from './storage.js';
import { lookup, cleanWord, wordLang, externalLinks } from './dict.js';
import * as wb from './wordbook.js';
import { parseCSV } from './csv.js';
import { exportOriginalPdf } from './pdfexport.js';
import { FIG_S, tableElement, figureSrc, figureRefs, figureLabelText } from './figures.js';
import * as sp from './speech.js';
import { VerseRecorder, recSupported, fmtTime, fileExt } from './recorder.js';
import { translate, TRANS_LANGS, autoTarget, papagoURL, googleURL } from './translate.js';

const $ = id => document.getElementById(id);

const SAMPLE_TEXT = `한절 리더에 오신 것을 환영합니다.

이 앱은 문서를 한 구절씩 끊어서 어두운 화면에 보여 줍니다. 화면을 한 번 톡 치거나 오른쪽·아래로 밀면 다음 구절, 왼쪽·위로 밀면 이전 구절입니다.

두 번 톡톡 치면 원본 문서가 나와서, 지금 읽던 자리가 어디인지 보여 줍니다. 오른쪽 아래의 ⋯ 를 누르면 기능키 줄이 나옵니다. 손가락 동작마다 무엇을 할지는 설정의 손가락 동작에서 바꿀 수 있습니다.

마음에 드는 구절에는 책갈피를 꽂거나 포스트잇을 붙이고, 복사하거나 다른 사람에게 보낼 수 있습니다.

두 손가락을 벌리거나 오므리면 글자가 커지고 작아집니다. 눈이 편한 크기를 찾아 보세요.

손가락이나 펜을 화면에 잠시 대고 있으면 형광펜과 색연필 도구가 나타납니다. 손을 떼지 않고 그대로 움직이면 바로 칠해집니다. 도구 모음의 넘기기 버튼을 누르면 다시 읽기로 돌아갑니다.

필기한 내용은 이 기기에 저장되므로, 같은 문서를 다시 열면 그대로 남아 있습니다. 이제 메뉴에서 다른 문서 열기를 눌러 PDF나 한글 문서를 열어 보세요.`;

const SAMPLE_TEXT_EN = `Welcome to Hanjeol Reader.

This app breaks a document into verses and shows them one at a time on a dark screen. Tap once or swipe right or down for the next verse; swipe left or up for the previous one.

Double tap to see the original document and where you are in it. Press ⋯ at the bottom right to show the function bar. You can choose what each gesture does under Gestures in the settings.

You can bookmark a verse you like, attach a sticky note to it, copy it, or send it to someone.

Spread or pinch two fingers to make the text bigger or smaller. Find a size that is easy on your eyes.

Rest a finger or a pen on the screen for a moment and the highlighter and colored pencil tools appear. Keep moving without lifting and you draw right away. Press the next button on the toolbar to go back to reading.

Your ink is saved on this device, so it is still there when you open the same document again. Now choose Open another document in the menu and try a PDF, Word or HWP file.`;

const APP_VERSION = '0.21.0';   // sw.js 의 VERSION 과 같이 바꾼다

const DEFAULTS = {
  fontScale: 1, theme: 'black', bgColor: '#101820', fgColor: '#ece8df', bgLight: 0,
  photo: false, photoOpacity: 25, photoBlur: 0, photoFit: 'cover', photoSize: 45, font: 'sans', align: 'center', seg: 'sentence',
  gestures: { tap: 'next', double: 'original', left: 'next', right: 'prev', up: 'prev', down: 'next', long: 'draw' },
  penDraws: true, context: false, fnAutoHide: true, edgeNav: true, tool: 'hl-yellow', origZoom: 1,
  flowScale: 1, flowFull: true,   // 화면가득 보기: 글자 크기 · 전체 화면
  ink: {},   // 필기 도구 굵기·투명도·선 모양 (ink.js DEFAULT_OPTS 위에 덮어씀) dimPdf: true,
  dict: { koWikt: !isEn, freeDict: true, enWikt: true },
  lang: 'auto',
  ttsRate: 1, voice: { ko: '', en: '' }, ttsWordHL: true, micAuto: true, micLang: 'auto', micRecord: false, skipPageNums: true, skipNoteMarks: true, skipNotes: true, figMode: 'ref', transTo: 'auto',
};
const settings = { ...DEFAULTS, ...store.load('settings', {}) };
settings.dict = { ...DEFAULTS.dict, ...settings.dict };
settings.voice = { ...DEFAULTS.voice, ...settings.voice };
if (!settings.gestures && settings.swipe === 'left-next') settings.gestures = { left: 'next', right: 'prev' };  // 예전 '밀기 방향' 설정 옮기기
settings.gestures = { ...DEFAULTS.gestures, ...settings.gestures };
delete settings.swipe;
// v0.18.2: 가로 밀기 기본값을 책장 넘기듯(왼쪽으로 밀기 = 다음)으로 바꿈. 예전 기본값 그대로인 사람만 옮긴다
if (!settings.gestBook) {
  if (settings.gestures.left === 'prev' && settings.gestures.right === 'next') Object.assign(settings.gestures, { left: 'next', right: 'prev' });
  settings.gestBook = true;
  store.save('settings', settings);
}
const saveSettings = () => store.save('settings', settings);

const state = {
  doc: null, id: null, name: '', verses: [], idx: 0,
  ink: {},          // { "p:s": [strokes] }
  marks: {},        // 책갈피 { "p:s": { time } }
  notes: {},        // 포스트잇 { "p:s": { text, color, time } }
  decos: {},        // 표시 { "p:s": { line, lineColor, color, icon } }
  undo: [],         // 되돌리기용: 획을 넣은 구절 키
  drawMode: false,
  fnbar: false,     // 기능키 줄
  dictMode: false,  // 사전 모드
  transText: null,  // 올가미로 고른 글을 번역할 때 (null 이면 지금 구절)
  screen: 'home',
};

const ink = new InkLayer($('inkUnder'), $('inkOver'));
const flowInk = new FlowInk($('flowUnder'), $('flowOver'), () => visibleFlowParas());
flowInk.onErase = () => persistFlowInk();
// 원본 보기 필기: PDF 는 쪽마다(g쪽번호), 글 문서는 문단마다(p문단번호). 형광펜도 쪽 그림 위에 그려야 보이므로 한 캔버스
const origInk = new FlowInk($('origInk'), $('origInk'), () => visibleOrigAnchors());
origInk.onErase = () => persistOrigInk();
ink.onErase = () => persistInk();

// ⭕ 올가미(선택): 필기 획과 따로 움직이는 투명 캔버스 · 고른 결과
const lassoLayer = new LassoOverlay($('lassoLayer'));
const lasso = { active: false, sel: null };

/* ================= 공통 ================= */

let toastTimer;
function toast(msg, ms = 1600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

function busy(on, text) {
  $('busy').hidden = !on;
  if (text) $('busyText').textContent = text;
}

function show(screen) {
  if (screen !== state.screen) { clearLassoSelection(); closeDict(); closeTrans(); if (screen !== 'reader' && state.dictMode) setDictMode(false); }
  if (screen !== 'reader' && speech.mode) stopSpeech();
  state.screen = screen;
  for (const s of ['home', 'reader', 'original', 'wordbook']) $(s).hidden = s !== screen;
  syncDictChip();
  syncBackGuard();
}

/* ================= 휴대폰 뒤로 가기 ================= */
// 처음 화면이 아닐 때는 방문 기록에 표시를 하나 쌓아 둔다. 뒤로 가기를 누르면 그 표시가 빠지면서
// popstate 가 오고, 앱은 한 단계씩 되돌아간다(창 닫기 → 원본에서 읽기로 → 문서 닫기).
// 처음 화면에서는 표시가 없으므로 뒤로 가기를 누르면 앱을 나간다.
let ignorePops = 0;

function syncBackGuard() {
  const need = state.screen !== 'home' || !!$('helpDialog')?.open;
  const has = history.state?.hanjeol === true;
  if (need && !has) history.pushState({ hanjeol: true }, '');
  else if (!need && has) { ignorePops++; history.back(); }   // 버튼으로 처음 화면에 왔으면 표시를 치운다
}

function backStep() {
  for (const d of ['figView', 'helpDialog', 'menu', 'noteDialog', 'marksDialog', 'decoDialog', 'inkDialog', 'recDialog']) if ($(d).open) { $(d).close(); return; }
  if (!$('lassoSheet').hidden) { clearLassoSelection(); return; }
  if (!$('dictSheet').hidden || state.dictMode) { setDictMode(false); closeDict(); clearWordHL(); return; }
  if (!$('transSheet').hidden) { closeTrans(); return; }
  if (state.drawMode) { setDrawMode(false); return; }
  if (state.screen === 'reader' && state.flow && !state.fnbar) { setFlow(false); return; }
  if (state.screen === 'original') { closeOriginal(); return; }
  if (state.screen === 'wordbook') {
    if (!$('review').hidden) { $('review').hidden = true; renderWordbook(); return; }
    closeWordbook(); return;
  }
  if (state.screen === 'reader') {
    if (state.fnbar) { showFnBar(false); return; }
    exitDocument();
  }
}

window.addEventListener('popstate', () => {
  if (ignorePops > 0) { ignorePops--; return; }
  backStep();
  syncBackGuard();
});

// 빨리 고르기 색: [배경, 글자, 이름]
const SWATCHES = [
  ['#000000', '#e9e6df', tl('검정')], ['#1c1c1e', '#e6e4de', tl('짙은 회색')], ['#0b1220', '#dfe6f0', tl('짙은 남색')],
  ['#1a140d', '#e8d9bf', tl('어두운 갈색')], ['#0e1a13', '#d9e8dc', tl('짙은 초록')], ['#1b1020', '#eadcef', tl('짙은 보라')],
  ['#3a3f44', '#f1f1ee', tl('회색')], ['#f4ecd8', '#3b3024', tl('종이')], ['#ffffff', '#1d1d1f', tl('흰색')],
];
const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const rgbHex = c => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const luminance = h => {
  const [r, g, b] = hexRgb(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
// 밝기 조절: 양수면 흰색 쪽, 음수면 검정 쪽으로 섞는다 (-60 ~ 60 %)
function lighten(hex, pct) {
  const t = Math.abs(pct) / 100, to = pct > 0 ? 255 : 0;
  return rgbHex(hexRgb(hex).map(v => v + (to - v) * t));
}
function customColors() {
  const bg = lighten(settings.bgColor, settings.bgLight || 0);
  let fg = settings.fgColor;
  if (contrast(bg, fg) < 3) fg = luminance(bg) > 0.18 ? '#1d1d1f' : '#ece8df';   // 글자가 안 보이면 자동으로 바꿈
  return { bg, fg };
}

function applySettings() {
  document.body.dataset.theme = settings.theme;
  const bs = document.body.style;
  if (settings.theme === 'custom') {
    const { bg, fg } = customColors();
    bs.setProperty('--bg', bg); bs.setProperty('--fg', fg);
    document.body.classList.toggle('light-bg', luminance(bg) > 0.18);
  } else {
    bs.removeProperty('--bg'); bs.removeProperty('--fg');
    document.body.classList.remove('light-bg');
  }
  document.body.dataset.font = settings.font;
  document.body.dataset.align = settings.align;
  document.body.classList.toggle('dim-pdf', settings.dimPdf);
  applyPhoto();
  const bg = getComputedStyle(document.body).getPropertyValue('--bg').trim();
  document.querySelector('meta[name=theme-color]').content = bg || '#000';
}

const verseKey = v => `${v.p}:${v.s}`;

/* ================= 문서 열기 ================= */

async function openFile(file, fromRecent = false) {
  if (state.flow) setFlow(false);
  busy(true, tl('"{0}" 여는 중…', [file.name]));
  try {
    const doc = await parseFile(file);
    if (!doc.paragraphs.length) {
      throw new Error(doc.kind === 'pdf'
        ? tl('이 PDF에서 글자를 찾지 못했습니다. 스캔한 이미지 PDF는 글자 인식(OCR)이 필요합니다.')
        : tl('문서에서 글자를 찾지 못했습니다.'));
    }
    const id = await store.docId(file);
    startDoc(doc, id, file.name);
    if (!fromRecent) store.addRecent(id, file).then(renderRecent);
  } catch (e) {
    console.error(e);
    toast(e.message || tl('문서를 열지 못했습니다.'), 4000);
  } finally {
    busy(false);
  }
}

function openSample() {
  startDoc({ kind: 'txt', paragraphs: textToParagraphs(isEn ? SAMPLE_TEXT_EN : SAMPLE_TEXT) }, 'sample', tl('예시 글'));
}

function startDoc(doc, id, name) {
  if (state.doc?.pdf && state.doc !== doc) state.doc.pdf.destroy?.();
  state.doc = doc;
  state.id = id;
  state.name = name;
  state.ink = store.load('ink:' + id, {});
  state.flowInk = store.load('flowInk:' + id, {});
  state.origInk = store.load('origInk:' + id, {});
  state.marks = store.load('marks:' + id, {});
  state.notes = store.load('notes:' + id, {});
  state.decos = store.load('decos:' + id, {});
  rec.keys = new Set();
  store.recordingKeys(id).then(keys => { if (state.id === id) { rec.keys = keys; updateMyVoiceChip(); } });
  state.undo = [];
  origBuiltFor = null;
  resegment();
  const pos = store.load('pos:' + id, null);
  const i = pos ? findVerse(pos.p, pos.s) : 0;
  show('reader');
  ink.resize();
  showVerse(i, 0);
  document.title = tl('{0} · 한절 리더', [name]);
}

function resegment() {
  state.verses = segmentDocument(state.doc.paragraphs, settings.seg, segOpts());
}

function segOpts() {
  return { skipPageNums: settings.skipPageNums, skipNoteMarks: settings.skipNoteMarks, skipNotes: settings.skipNotes,
    figures: state.doc?.figures, figMode: settings.figMode };
}

// 문단 p 의 글자 위치 off 를 담은 구절 번호
function findVerse(p, off) {
  const vs = state.verses;
  const exact = vs.findIndex(v => v.p === p && v.s === off);
  if (exact >= 0) return exact;
  let best = 0;
  for (let i = 0; i < vs.length; i++) {
    const v = vs[i];
    if (v.fig) continue;   // 그림·표는 자리를 옮겨 놓았을 수 있으므로 글 구절로만 찾는다
    if (v.p < p || (v.p === p && v.s <= off)) best = i;
    else if (v.p > p) break;
  }
  return best;
}

/* ================= 구절 보기 ================= */

let animTimer;
function showVerse(i, dir = 0) {
  const n = state.verses.length;
  if (!n) return;
  i = Math.max(0, Math.min(n - 1, i));
  const el = $('verse');
  const render = () => {
    state.idx = i;
    clearLassoSelection();
    const v = state.verses[i];
    el.classList.toggle('is-fig', !!v.fig);
    if (v.fig) renderFigure(el, v);
    else renderVerseText(el, v.text);
    applyVerseDeco();
    renderContext();
    $('scroller').scrollTop = 0;
    $('count').textContent = `${i + 1} / ${n}`;
    $('bar').style.width = `${((i + 1) / n) * 100}%`;
    applyFont();
    clearWordHL();
    ink.strokes = state.ink[verseKey(v)] ? [...state.ink[verseKey(v)]] : [];
    syncInkFrame();
    store.save('pos:' + state.id, { p: v.p, s: v.s, i, n });
    updateMarkBadges();
    updateFigRefs();
    if (!$('transSheet').hidden) { state.transText = null; runTrans(); }   // 번역 창이 열려 있으면 넘긴 구절도 번역
    onVerseShown();
  };
  clearTimeout(animTimer);
  if (dir) {
    el.classList.remove('no-anim');
    el.classList.add(dir > 0 ? 'out-next' : 'out-prev');
    animTimer = setTimeout(() => {
      el.classList.add('no-anim');
      el.classList.remove('out-next', 'out-prev');
      el.classList.add(dir > 0 ? 'out-prev' : 'out-next');
      render();
      void el.offsetWidth;
      el.classList.remove('no-anim', 'out-next', 'out-prev');
    }, 110);
  } else {
    render();
  }
}

// 구절 글자 넣기: 단어장에 있는 낱말은 밑줄
function renderVerseText(el, text) {
  el.textContent = '';
  let pos = 0;
  for (const [a, b] of wb.savedRanges(text)) {
    if (a < pos) continue;
    if (a > pos) el.appendChild(document.createTextNode(text.slice(pos, a)));
    const sp = document.createElement('span');
    sp.className = 'saved';
    sp.textContent = text.slice(a, b);
    el.appendChild(sp);
    pos = b;
  }
  if (pos < text.length) el.appendChild(document.createTextNode(text.slice(pos)));
}

/* ---------- 그림 · 표 한 장 ---------- */

function figureCard(f, label) {
  const box = document.createElement('figure');
  box.className = 'fig-card ' + f.kind;
  if (f.kind === 'table') {
    const w = document.createElement('div');
    w.className = 'fig-tbl';
    w.appendChild(tableElement(f));
    box.appendChild(w);
  } else {
    const img = new Image();
    img.className = 'fig-img';
    img.alt = label;
    img.draggable = false;
    img.onload = () => { if (state.screen === 'reader') syncInkFrame(); };
    figureSrc(state.doc, f).then(src => { if (src) img.src = src; });
    box.appendChild(img);
  }
  const cap = document.createElement('figcaption');
  cap.textContent = f.caption || figureLabelText(f);
  box.appendChild(cap);
  return box;
}

function renderFigure(el, v) {
  el.textContent = '';
  const box = figureCard(v.fig, v.text);
  const z = document.createElement('button');
  z.type = 'button';
  z.className = 'fig-zoom';
  z.textContent = '⤢';
  z.setAttribute('aria-label', tl('크게 보기'));
  z.title = tl('크게 보기');
  box.appendChild(z);
  el.appendChild(box);
}

// 크게 보기: 손가락으로 밀어 보고, 두 손가락이나 − + 로 키우고 줄이기
let figViewZoom = 1, figViewFig = null;
function openFigView(f) {
  if (!f) return;
  figViewFig = f;
  figViewZoom = 1;
  $('figViewTitle').textContent = f.caption || figureLabelText(f);
  const body = $('figViewBody');
  body.textContent = '';
  body.appendChild(figureCard(f, f.caption || figureLabelText(f)));
  body.querySelector('figcaption')?.remove();
  applyFigViewZoom();
  $('figView').showModal();
  syncBackGuard();
  body.scrollTo(0, 0);
}
function applyFigViewZoom(cx, cy) {
  const body = $('figViewBody');
  const card = body.querySelector('.fig-card');
  if (!card) return;
  const ox = cx != null ? (body.scrollLeft + cx) / (body.scrollWidth || 1) : 0;
  const oy = cy != null ? (body.scrollTop + cy) / (body.scrollHeight || 1) : 0;
  card.style.width = (figViewZoom * 100) + '%';
  card.style.fontSize = (figViewFig?.kind === 'table' ? 15 * figViewZoom : 16) + 'px';
  if (figViewFig?.kind === 'table') card.style.width = figViewZoom > 1 ? (figViewZoom * 100) + '%' : '';
  $('figViewPct').textContent = Math.round(figViewZoom * 100) + '%';
  if (cx != null) { body.scrollLeft = ox * body.scrollWidth - cx; body.scrollTop = oy * body.scrollHeight - cy; }
}
function zoomFigView(k, cx, cy) {
  figViewZoom = Math.min(6, Math.max(1, figViewZoom * k));
  applyFigViewZoom(cx, cy);
}
function bindFigView() {
  $('figViewClose').onclick = () => $('figView').close();
  $('figViewIn').onclick = () => zoomFigView(1.4);
  $('figViewOut').onclick = () => zoomFigView(1 / 1.4);
  $('figViewFit').onclick = () => { figViewZoom = 1; applyFigViewZoom(); };
  $('figView').addEventListener('close', () => { if (history.state?.hanjeol && state.screen === 'home') syncBackGuard(); });
  const body = $('figViewBody');
  const pts = new Map();
  let pinch = null;
  body.addEventListener('pointerdown', e => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: figViewZoom };
    }
  });
  body.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()];
      const r = body.getBoundingClientRect();
      figViewZoom = Math.min(6, Math.max(1, pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
      applyFigViewZoom((a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
    }
  });
  const up = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; };
  body.addEventListener('pointerup', up);
  body.addEventListener('pointercancel', up);
  // 두 번 톡 = 2배 ↔ 맞춤
  let last = 0;
  body.addEventListener('click', e => {
    const now = performance.now();
    if (now - last < 320) {
      const r = body.getBoundingClientRect();
      figViewZoom = figViewZoom > 1.05 ? 1 : 2.2;
      applyFigViewZoom(e.clientX - r.left, e.clientY - r.top);
      last = 0;
    } else last = now;
  });
}

// 본문이 가리키는 그림·표: 왼쪽 아래 단추로 바로 볼 수 있게
function updateFigRefs() {
  const box = $('figRefs');
  box.textContent = '';
  const v = curVerse();
  const figs = state.doc?.figures;
  if (!v || v.fig || !figs?.length || settings.figMode === 'off' || state.screen !== 'reader') { box.hidden = true; return; }
  for (const k of figureRefs(v.text)) {
    const f = figs.find(x => x.label?.key === k);
    if (!f) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = (f.kind === 'table' ? '▦ ' : '🖼 ') + figureLabelText(f);
    b.onclick = () => openFigView(f);
    box.appendChild(b);
  }
  box.hidden = !box.children.length;
}

function renderContext() {
  const wrap = $('verseWrap');
  wrap.querySelectorAll('.ctx').forEach(e => e.remove());
  if (!settings.context) return;
  const prev = state.verses[state.idx - 1], next = state.verses[state.idx + 1];
  const em = baseFont() * settings.fontScale;
  if (prev) {
    const d = document.createElement('div');
    d.className = 'ctx before'; d.textContent = prev.text; d.style.fontSize = em + 'px';
    wrap.insertBefore(d, $('verse'));
  }
  if (next) {
    const d = document.createElement('div');
    d.className = 'ctx after'; d.textContent = next.text; d.style.fontSize = em + 'px';
    wrap.appendChild(d);
  }
}

function baseFont() {
  return Math.max(22, Math.min(44, Math.min(innerWidth, innerHeight * 1.2) * 0.05));
}

function applyFont() {
  const em = baseFont() * settings.fontScale;
  $('verse').style.fontSize = em + 'px';
  $('verse').style.setProperty('--figz', Math.max(0.5, settings.fontScale));
  document.querySelectorAll('#verseWrap .ctx').forEach(d => { d.style.fontSize = em + 'px'; });
  return em;
}

function syncInkFrame() {
  const em = parseFloat($('verse').style.fontSize) || 32;
  ink.setFrame($('verse').getBoundingClientRect(), em);
  ink.redraw();
  drawSpeechHL();
  drawDecoHL();
}

/* ================= 읽어주기 · 내가 읽기 ================= */

const speech = {
  mode: null,          // 'tts' 읽어주기 | 'mic' 내가 읽기
  paused: false,
  tts: null,
  listener: null,
  listening: false,
  heardFull: '',       // 지금까지 들은 말 (압축)
  consumed: 0,         // 앞 구절들에 쓰인 만큼
  autoAdvance: false,  // 다음 구절로 넘어간 것이 자동인지
  pending: false,
  hl: null,            // { start, end, cls }
};

// 구절 글자 위치 [start, end) → Range (밑줄 span 때문에 글자 조각이 여러 개일 수 있음)
function rangeFor(el, start, end) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let pos = 0, node, r = document.createRange(), started = false;
  while ((node = walker.nextNode())) {
    const len = node.nodeValue.length;
    if (!started && start <= pos + len) { r.setStart(node, Math.max(0, start - pos)); started = true; }
    if (started && end <= pos + len) { r.setEnd(node, Math.max(0, end - pos)); return r; }
    pos += len;
  }
  if (started && node === null) { r.setEndAfter(el.lastChild || el); return r; }
  return null;
}

function setSpeechHL(start, end, cls) {
  if (curVerse()?.fig) start = end = 0;   // 그림·표 구절은 글자 위치가 없다
  speech.hl = start < end ? { start, end, cls } : null;
  drawSpeechHL();
}

function drawSpeechHL() {
  const box = $('speechHL');
  box.innerHTML = '';
  if (!speech.hl || state.screen !== 'reader') return;
  const r = rangeFor($('verse'), speech.hl.start, speech.hl.end);
  if (!r) return;
  const o = $('stage').getBoundingClientRect();
  for (const q of r.getClientRects()) {
    if (q.width < 1) continue;
    const d = document.createElement('div');
    d.className = speech.hl.cls;
    Object.assign(d.style, { left: (q.left - o.left - 2) + 'px', top: (q.top - o.top) + 'px', width: (q.width + 4) + 'px', height: q.height + 'px' });
    box.appendChild(d);
  }
}

function updateSpeechBar(progress) {
  const bar = $('speechBar');
  bar.hidden = !speech.mode;
  $('fnTts').classList.toggle('on', speech.mode === 'tts');
  $('fnMic').classList.toggle('on', speech.mode === 'mic');
  $('fnRec').classList.toggle('on', speech.mode === 'rec');
  $('heard').hidden = speech.mode !== 'mic' || !$('heard').textContent;
  updateMyVoiceChip();
  for (const id of ['sbLevel', 'sbRecStop', 'sbRecDone']) $(id).hidden = true;
  if (!speech.mode) return;
  if (speech.mode === 'rec') { updateRecBar(); return; }
  $('sbSkip').hidden = false;
  const tts = speech.mode === 'tts';
  $('sbIcon').textContent = tts ? '🔊' : '🎤';
  $('sbIcon').classList.toggle('live', tts ? !speech.paused : speech.listening);
  $('sbText').textContent = tts ? (speech.paused ? tl('멈춤') : tl('읽어 주는 중')) : (speech.listening ? tl('듣는 중') : tl('마이크 연결 중…'));
  $('sbPlay').hidden = !tts;
  $('sbPlay').textContent = speech.paused ? '▶' : '⏸';
  $('sbPlay').setAttribute('aria-label', speech.paused ? tl('계속 읽기') : tl('멈춤'));
  $('sbRateBox').hidden = !tts;
  $('sbRate').textContent = settings.ttsRate.toFixed(1) + '×';
  $('sbProg').hidden = tts;
  if (progress != null) $('sbProg').firstChild.style.width = Math.round(progress * 100) + '%';
}

function stopSpeech() {
  stopPlayback();
  if (rec.recorder) {
    const r = rec.recorder;
    finishClip().finally(() => { if (rec.recorder === r) closeRecorder(); });
  }
  speech.recStopped = false;
  speech.tts?.cancel();
  speech.tts = null;
  speech.listener?.stop();
  speech.listener = null;
  speech.mode = null;
  speech.paused = false;
  speech.listening = false;
  speech.pending = false;
  clearTimeout(speech.advTimer);
  setSpeechHL(0, 0);
  $('heard').textContent = '';
  sp.keepAwake(false);
  updateSpeechBar();
}

/* ----- 읽어주기 ----- */

function startTts() {
  if (!sp.ttsSupported) { toast(tl('이 브라우저는 읽어주기를 지원하지 않습니다'), 3000); return; }
  if (speech.mode) stopSpeech();
  speech.mode = 'tts';
  speech.paused = false;
  sp.keepAwake(true);
  updateSpeechBar();
  speakCurrent();
}

function speakCurrent() {
  const v = state.verses[state.idx];
  if (!v || speech.mode !== 'tts') return;
  setSpeechHL(0, 0);
  const myIdx = state.idx;
  const lang = sp.verseLang(v.text);
  speech.tts?.cancel();
  speech.tts = sp.speakVerse(v.text, {
    lang,
    rate: settings.ttsRate,
    voiceURI: settings.voice[lang],
    onWord: (a, b) => { if (state.idx === myIdx && settings.ttsWordHL && speech.mode === 'tts') setSpeechHL(a, b, 'tts'); },
    onEnd: ok => {
      if (!ok || speech.mode !== 'tts' || speech.paused || state.idx !== myIdx) return;
      setSpeechHL(0, 0);
      if (state.idx >= state.verses.length - 1) { stopSpeech(); toast(tl('끝까지 읽었습니다')); return; }
      speech.autoAdvance = true;
      showVerse(state.idx + 1, 1);
    },
  });
}

function toggleTtsPause() {
  if (speech.mode !== 'tts') return;
  speech.paused = !speech.paused;
  if (speech.paused) { speech.tts?.cancel(); setSpeechHL(0, 0); }
  else speakCurrent();
  updateSpeechBar();
}

function changeRate(d) {
  settings.ttsRate = Math.round(Math.max(0.5, Math.min(2, settings.ttsRate + d)) * 10) / 10;
  saveSettings();
  updateSpeechBar();
  if (speech.mode === 'tts' && !speech.paused) speakCurrent();
}

/* ----- 내가 읽기 ----- */

function micLang() {
  const v = state.verses[state.idx];
  return settings.micLang === 'auto' ? sp.verseLang(v?.text || '') : settings.micLang;
}

function startMic() {
  if (!sp.sttSupported) {
    toast(tl('이 브라우저는 음성 인식을 지원하지 않습니다. 크롬·사파리·삼성 인터넷 최신 버전에서 써 주세요.'), 4000);
    return;
  }
  if (speech.mode) stopSpeech();
  speech.mode = 'mic';
  speech.heardFull = '';
  speech.consumed = 0;
  speech.pending = false;
  speech.listener = new sp.Listener({
    onText: (full, raw) => {
      speech.heardFull = full;
      $('heard').textContent = raw ? tl('들은 말: ') + raw : '';
      $('heard').hidden = !raw;
      checkMic();
    },
    onState: st => { speech.listening = st === 'listening'; updateSpeechBar(); },
    onError: msg => { toast(msg, 4000); if (!speech.listener?.active) stopSpeech(); },
  });
  speech.listener.start(micLang());
  if (settings.micRecord && recSupported) {
    openRecorder().then(() => { if (speech.mode === 'mic') startClip(); else closeRecorder(); })
      .catch(e => toast(tl('녹음은 하지 못했습니다: ') + e.message, 3500));
  }
  sp.keepAwake(true);
  setSpeechHL(0, 0);
  updateSpeechBar(0);
  toast(tl('구절을 소리 내어 읽어 보세요'), 1600);
}

function checkMic() {
  const v = state.verses[state.idx];
  if (!v || v.fig || speech.mode !== 'mic' || speech.pending) return;
  const { s: V, map } = sp.compress(v.text);
  const R = speech.heardFull.slice(speech.consumed);
  if (!R) { setSpeechHL(0, 0); updateSpeechBar(0); return; }
  const a = sp.alignProgress(V, R);
  const done = sp.verseComplete(V, a);
  const j = done ? V.length : a.j;
  setSpeechHL(0, j ? map[j - 1] + 1 : 0, 'mic');
  updateSpeechBar(V.length ? j / V.length : 1);
  if (!done) return;
  if (!settings.micAuto) return;
  speech.pending = true;
  speech.consumed += a.i;
  if (state.idx >= state.verses.length - 1) {
    setTimeout(() => { stopSpeech(); toast(tl('끝까지 읽었습니다 👏'), 2500); }, 500);
    return;
  }
  clearTimeout(speech.advTimer);
  speech.advTimer = setTimeout(() => {
    speech.autoAdvance = true;
    speech.pending = false;
    showVerse(state.idx + 1, 1);
  }, 450);
}

// 구절이 바뀔 때마다 (자동 넘김이든 손으로 넘겼든)
function onVerseShown() {
  stopPlayback();
  updateMyVoiceChip();
  // 녹음 중이면 앞 구절 토막을 저장하고 이 구절 토막을 새로 시작
  if (rec.recorder?.recording) {
    finishClip().then(() => {
      if ((speech.mode === 'rec' && !speech.recStopped) || (speech.mode === 'mic' && settings.micRecord)) startClip();
    });
  }
  if (speech.mode === 'rec') { loadRecInfo(); return; }
  if (!speech.mode) return;
  const auto = speech.autoAdvance;
  speech.autoAdvance = false;
  if (speech.mode === 'tts') {
    if (!speech.paused) speakCurrent();
    return;
  }
  // 내가 읽기: 손으로 넘겼으면 지금까지 들은 말은 버림, 자동이면 남은 말을 다음 구절에
  clearTimeout(speech.advTimer);
  speech.pending = false;
  if (!auto) speech.consumed = speech.heardFull.length;
  speech.listener?.setLang(micLang());
  setSpeechHL(0, 0);
  updateSpeechBar(0);
  if (state.verses[state.idx]?.fig) {
    // 그림·표는 읽을 글이 없으니 잠깐 보여 주고 넘어간다
    const at = state.idx;
    speech.advTimer = setTimeout(() => {
      if (speech.mode !== 'mic' || state.idx !== at || at >= state.verses.length - 1) return;
      speech.autoAdvance = true;
      showVerse(at + 1, 1);
    }, 2500);
    return;
  }
  checkMic();
}

/* ----- 녹음 · 내 목소리 다시 듣기 ----- */

const rec = { recorder: null, keys: new Set(), audio: null, tts: null, timer: null, playing: null };

function recMeta() {
  const v = state.verses[state.idx];
  return v && { docId: state.id, key: verseKey(v), doc: state.name, text: v.text, idx: state.idx };
}

async function openRecorder() {
  if (!rec.recorder) rec.recorder = new VerseRecorder();
  await rec.recorder.open();
}

function closeRecorder() {
  rec.recorder?.close();
  rec.recorder = null;
  clearInterval(rec.timer);
}

function startClip() {
  const m = recMeta();
  if (!m || !rec.recorder?.stream) return;
  rec.recorder.start(m, () => {
    // 한 토막이 너무 길어지면: 녹음 모드는 멈추고, 내가 읽기는 새 토막으로
    if (speech.mode === 'rec') stopRecording();
    else finishClip().then(startClip);
  });
  clearInterval(rec.timer);
  rec.timer = setInterval(() => { if (speech.mode === 'rec') updateRecBar(); }, 200);
  updateSpeechBar();
}

async function finishClip() {
  if (!rec.recorder?.recording) return null;
  const clip = await rec.recorder.stop();
  if (!clip) return null;
  try {
    await store.saveRecording({ ...clip.meta, blob: clip.blob, mime: clip.mime, duration: clip.duration });
    rec.keys.add(clip.meta.key);
  } catch (e) { toast(tl('녹음을 저장하지 못했습니다 (저장 공간 부족?)'), 3000); }
  updateMyVoiceChip();
  return clip;
}

async function startRecording() {
  if (!recSupported) { toast(tl('이 브라우저는 녹음을 지원하지 않습니다'), 3000); return; }
  if (speech.mode) stopSpeech();
  speech.mode = 'rec';
  speech.recStopped = false;
  speech.recInfo = null;
  updateSpeechBar();
  try { await openRecorder(); }
  catch (e) { toast(e.message, 4000); stopSpeech(); return; }
  if (speech.mode !== 'rec') { closeRecorder(); return; }
  startClip();
  sp.keepAwake(true);
  toast(tl('녹음 중 · 톡 치면 다음 구절로 넘어가며 계속 녹음합니다'), 2400);
}

async function stopRecording() {
  if (speech.mode !== 'rec') return;
  speech.recStopped = true;
  clearInterval(rec.timer);
  const clip = await finishClip();
  closeRecorder();
  sp.keepAwake(false);
  if (!clip) toast(tl('녹음이 너무 짧아 저장하지 않았습니다'));
  await loadRecInfo();
}

async function redoRecording() {
  stopPlayback();
  speech.recStopped = false;
  updateSpeechBar();
  try { await openRecorder(); } catch (e) { toast(e.message, 4000); speech.recStopped = true; updateSpeechBar(); return; }
  startClip();
  sp.keepAwake(true);
}

async function loadRecInfo() {
  const v = state.verses[state.idx];
  speech.recInfo = v && rec.keys.has(verseKey(v)) ? await store.getRecording(state.id, verseKey(v)).catch(() => null) : null;
  updateSpeechBar();
}

function updateRecBar() {
  const recording = !!rec.recorder?.recording;
  $('sbIcon').textContent = recording ? '🔴' : '🎙';
  $('sbIcon').classList.toggle('live', recording);
  for (const id of ['sbPlay', 'sbRateBox', 'sbProg']) $(id).hidden = true;
  $('sbSkip').hidden = !recording;
  $('sbLevel').hidden = !recording;
  $('sbRecStop').hidden = !recording;
  $('sbRecDone').hidden = recording || speech.recStopped !== true;
  if (recording) {
    $('sbText').textContent = tl('녹음 중 ') + fmtTime(rec.recorder.elapsed());
    $('sbLevel').firstChild.style.width = Math.round(rec.recorder.level() * 100) + '%';
  } else if (speech.recStopped) {
    const info = speech.recInfo;
    $('sbText').textContent = info ? tl('구절 {0} 녹음 {1}', [state.idx + 1, fmtTime(info.duration)]) : tl('이 구절은 녹음 없음');
    for (const id of ['sbMine', 'sbBoth', 'sbDown', 'sbDel']) $(id).hidden = !info;
    $('sbRedo').textContent = info ? tl('⏺ 다시') : tl('⏺ 녹음');
    $('sbMine').classList.toggle('playing', rec.playing === 'mine');
    $('sbOrig').classList.toggle('playing', rec.playing === 'orig');
  } else {
    $('sbText').textContent = tl('마이크 여는 중…');
  }
}

function updateMyVoiceChip() {
  const v = state.verses[state.idx];
  const has = !!v && rec.keys.has(verseKey(v));
  const busyRec = !!rec.recorder?.recording || speech.mode === 'mic';
  $('myVoice').hidden = !has || busyRec || state.screen !== 'reader' || (speech.mode === 'rec' && speech.recStopped);
  $('myVoice').textContent = rec.playing === 'mine' ? tl('⏸ 내 목소리') : tl('🎧 내 목소리');
  $('myVoice').classList.toggle('playing', rec.playing === 'mine');
}

function stopPlayback() {
  if (rec.audio) { rec.audio.pause(); URL.revokeObjectURL(rec.audio.src); rec.audio = null; }
  if (rec.tts) { rec.tts.cancel(); rec.tts = null; }
  clearTimeout(rec.chain);
  if (rec.playing) { rec.playing = null; updateMyVoiceChip(); if (speech.mode === 'rec') updateRecBar(); }
}

function setPlaying(what) {
  rec.playing = what;
  updateMyVoiceChip();
  if (speech.mode === 'rec') updateRecBar();
}

async function playMine(after) {
  const v = state.verses[state.idx];
  const r = v && await store.getRecording(state.id, verseKey(v)).catch(() => null);
  if (!r) { toast(tl('이 구절은 녹음이 없습니다')); return; }
  stopPlayback();
  const a = new Audio(URL.createObjectURL(r.blob));
  rec.audio = a;
  a.onended = () => {
    if (rec.audio !== a) return;
    URL.revokeObjectURL(a.src); rec.audio = null; setPlaying(null);
    after?.();
  };
  setPlaying('mine');
  a.play().catch(() => { toast(tl('재생하지 못했습니다')); rec.audio = null; setPlaying(null); });
}

function playOriginal(after) {
  const v = state.verses[state.idx];
  if (!v) return;
  if (!sp.ttsSupported) { toast(tl('이 브라우저는 읽어주기를 지원하지 않습니다')); return; }
  stopPlayback();
  const lang = sp.verseLang(v.text);
  setPlaying('orig');
  rec.tts = sp.speakVerse(v.text, {
    lang, rate: settings.ttsRate, voiceURI: settings.voice[lang],
    onEnd: ok => { rec.tts = null; setPlaying(null); if (ok) after?.(); },
  });
}

// 원래 소리 → 내 목소리 이어 듣기
function playCompare() {
  playOriginal(() => { rec.chain = setTimeout(() => playMine(), 350); });
}

async function downloadRecording() {
  const v = state.verses[state.idx];
  const r = v && await store.getRecording(state.id, verseKey(v)).catch(() => null);
  if (!r) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(r.blob);
  a.download = tl('{0}-구절{1}.{2}', [state.name.replace(/\.[^.]+$/, ''), state.idx + 1, fileExt(r.mime)]);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function deleteRecording() {
  const v = state.verses[state.idx];
  if (!v || !confirm(tl('이 구절의 녹음을 지울까요?'))) return;
  stopPlayback();
  await store.removeRecording(state.id, verseKey(v));
  rec.keys.delete(verseKey(v));
  await loadRecInfo();
}

function fillVoiceSelects() {
  for (const [id, lang] of [['sVoiceKo', 'ko'], ['sVoiceEn', 'en']]) {
    const sel = $(id);
    sel.innerHTML = '';
    const def = el('option', null, tl('기본'));
    def.value = '';
    sel.appendChild(def);
    for (const v of sp.voicesFor(lang)) {
      const o = el('option', null, v.name + (v.localService ? '' : tl(' (온라인)')));
      o.value = v.voiceURI;
      sel.appendChild(o);
    }
    sel.value = settings.voice[lang] || '';
    sel.disabled = !sp.ttsSupported;
  }
}

function next() {
  if (state.idx >= state.verses.length - 1) { toast(tl('마지막 구절입니다')); return; }
  showVerse(state.idx + 1, 1);
}

function prev() {
  if (state.idx <= 0) { toast(tl('첫 구절입니다')); return; }
  showVerse(state.idx - 1, -1);
}

function setFontScale(s, persist = true) {
  settings.fontScale = Math.max(0.5, Math.min(3, s));
  applyFont();
  syncInkFrame();
  if (persist) saveSettings();
}

/* ================= 필기 ================= */

function currentTool() {
  return TOOLS.find(t => t.id === settings.tool) || TOOLS[0];
}

function buildToolbar() {
  const box = $('tools');
  box.innerHTML = '';
  for (const t of TOOLS) {
    const b = document.createElement('button');
    b.className = `tool ${t.tool}`;
    b.style.setProperty('--c', t.color === 'fg' ? 'var(--ink-fg)' : t.color);
    b.title = t.label;
    b.setAttribute('aria-label', t.label);
    b.dataset.id = t.id;
    b.onclick = () => {
      // 접힌 도구 모음에서 도구를 누르면 펼치기만 한다
      if ($('toolbar').classList.contains('mini')) { setTbMini(false); return; }
      settings.tool = t.id; saveSettings(); markTool();
      setTbMini(true);   // 고르면 접어서 글자를 가리지 않게
    };
    box.appendChild(b);
  }
  markTool();
}

// 도구 모음 접기·펼치기: 접히면 고른 도구 · 되돌리기 · 앞뒤 · ▲ · 넘기기만 한 줄로
function setTbMini(on) {
  $('toolbar').classList.toggle('mini', on);
  $('tbMore').textContent = on ? '▲' : '▼';
  $('tbMore').setAttribute('aria-label', on ? tl('도구 펼치기') : tl('도구 접기'));
  $('tbMore').title = $('tbMore').getAttribute('aria-label');
}

function markTool() {
  if (settings.tool !== 'lasso') clearLassoSelection();
  document.querySelectorAll('#tools .tool').forEach(b => b.classList.toggle('sel', b.dataset.id === settings.tool));
  syncInkOpts();
}

// 도구 모음 둘째 줄: 고른 도구에 맞는 굵기 · 투명도 · 선 모양 · 지우개
// [굵기 열쇠, 굵기 범위, 투명도 열쇠, 투명도(=1-진하기) 범위]
const INK_KINDS = {
  hl: ['hlWidth', [0.3, 2, 0.05], 'hlAlpha', [0.1, 0.9]],
  pen: ['penWidth', [0.4, 4, 0.1], 'penAlpha', [0, 0.9]],
  ball: ['ballWidth', [0.5, 4, 0.1], 'ballAlpha', [0, 0.9]],
  fountain: ['fountainWidth', [0.5, 3, 0.1], 'fountainAlpha', [0, 0.9]],
  eraser: ['eraserSize', [0.4, 3, 0.1]],
};

function inkOpts() {
  return { ...INK_DEFAULTS, ...settings.ink };
}

function syncInkOpts() {
  const t = currentTool(), o = inkOpts();
  ink.opts = o;
  flowInk.opts = o;
  origInk.opts = o;
  const kind = t.tool;
  if (kind === 'lasso') {
    // 올가미는 굵기·투명도·선 모양이 없다: 견본과 짧은 안내만
    $('tbOpts').dataset.kind = kind;
    $('tbKind').textContent = KIND_NAMES.lasso;
    if (!$('toolbar').hidden) drawSample($('tbPreview'), t, o);
    return;
  }
  const [wKey, wRange, aKey, aRange] = INK_KINDS[kind] || INK_KINDS.pen;
  $('tbOpts').dataset.kind = kind;
  const w = $('tbWidth');
  [w.min, w.max, w.step] = wRange;
  w.value = o[wKey];
  $('tbWidthLabel').textContent = kind === 'eraser' ? tl('크기') : tl('굵기');
  $('tbWidthVal').textContent = `${Math.round(o[wKey] * 100)}%`;
  if (aKey) {
    const al = $('tbAlpha');
    [al.min, al.max] = aRange;
    al.value = +(1 - o[aKey]).toFixed(2);
    $('tbAlphaVal').textContent = `${Math.round((1 - o[aKey]) * 100)}%`;
  }
  document.querySelectorAll('#tbEraseMode button').forEach(b => b.classList.toggle('sel', b.dataset.em === o.eraserMode));
  document.querySelectorAll('#tbLineMode button').forEach(b => b.classList.toggle('sel', b.dataset.lm === (o.lineMode || 'free')));
  $('tbKind').textContent = KIND_NAMES[kind] || '';
  if (!$('toolbar').hidden) drawSample($('tbPreview'), t, o);
}

function setInkOpt(k, v) {
  settings.ink = { ...inkOpts(), [k]: v };
  saveSettings();
  syncInkOpts();
}

function bindInkOpts() {
  $('tbWidth').oninput = e => setInkOpt((INK_KINDS[currentTool().tool] || INK_KINDS.pen)[0], +e.target.value);
  $('tbAlpha').oninput = e => {
    const aKey = (INK_KINDS[currentTool().tool] || INK_KINDS.pen)[2];
    if (aKey) setInkOpt(aKey, +(1 - e.target.value).toFixed(2));
  };
  document.querySelectorAll('#tbEraseMode button').forEach(b => { b.onclick = () => setInkOpt('eraserMode', b.dataset.em); });
  document.querySelectorAll('#tbLineMode button').forEach(b => { b.onclick = () => setInkOpt('lineMode', b.dataset.lm); });
}

function setDrawMode(on) {
  state.drawMode = on;
  if (!on) clearLassoSelection();
  $('flow').classList.toggle('drawing', on && !!state.flow);
  const inOrig = on && state.screen === 'original';
  $('origScroll').classList.toggle('drawing', inOrig);
  // 도구 모음은 지금 화면으로 옮겨 단다
  const host = inOrig ? $('original') : $('reader');
  if ($('toolbar').parentElement !== host) host.appendChild($('toolbar'));
  $('toolbar').hidden = !on;
  if (on) { setTbMini(false); setDictMode(false); closeDict(); syncInkOpts(); }
  $('fnbar').hidden = on || !state.fnbar;
}

/* ================= 기능키 줄 ================= */

function showFnBar(on) {
  state.fnbar = on;
  $('fnbar').hidden = !on || state.drawMode;
  syncDictChip();
}

// 사전 켜짐 표시: 기능키 줄이 닫혀 있어도 사전이 켜진 것을 알리고, 눌러서 끌 수 있게
function syncDictChip() {
  $('dictChip').hidden = !(state.dictMode && state.screen === 'reader' && !state.fnbar);
}

/* ================= 사전 ================= */

const wordSeg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('ko', { granularity: 'word' }) : null;
let picked = null;      // { word, rects }
let dictTimer = null;
let dictShownFor = null;
let dictReq = 0;

function setDictMode(on) {
  state.dictMode = on;
  document.body.classList.toggle('dict-mode', on);
  $('fnDict').classList.toggle('on', on);
  syncDictChip();
  if (!on) { clearWordHL(); closeDict(); }
  else toast(tl('낱말 위에 손가락을 대 보세요'), 1400);
}

function caretAt(x, y) {
  if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(x, y);
    return p && { node: p.offsetNode, offset: p.offset };
  }
  if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    return r && { node: r.startContainer, offset: r.startOffset };
  }
  return null;
}

// 화면 (x, y) 아래의 낱말 → { word, rects }
function wordAt(x, y) {
  const verse = $('verse');
  const c = caretAt(x, y);
  if (!c || c.node.nodeType !== 3 || !verse.contains(c.node)) return null;
  const text = c.node.nodeValue;
  const ranges = [];
  if (wordSeg) {
    for (const sg of wordSeg.segment(text)) if (sg.isWordLike) ranges.push([sg.index, sg.index + sg.segment.length]);
  } else {
    const re = /[\p{L}\p{N}'’-]+/gu; let m;
    while ((m = re.exec(text))) ranges.push([m.index, m.index + m[0].length]);
  }
  for (const off of [c.offset, c.offset - 1]) {
    const hit = ranges.find(([a, b]) => off >= a && off < b);
    if (!hit) continue;
    const r = document.createRange();
    r.setStart(c.node, hit[0]); r.setEnd(c.node, hit[1]);
    const rects = [...r.getClientRects()];
    const pad = 14;
    if (!rects.some(q => x >= q.left - pad && x <= q.right + pad && y >= q.top - pad && y <= q.bottom + pad)) continue;
    const word = cleanWord(text.slice(hit[0], hit[1]));
    if (word) return { word, rects, start: hit[0] };
  }
  return null;
}

function clearWordHL() { $('wordHL').innerHTML = ''; picked = null; }

function showWordHL(p) {
  const box = $('wordHL');
  box.innerHTML = '';
  const o = $('stage').getBoundingClientRect();
  for (const q of p.rects) {
    const d = document.createElement('div');
    Object.assign(d.style, { left: (q.left - o.left - 3) + 'px', top: (q.top - o.top - 2) + 'px', width: (q.width + 6) + 'px', height: (q.height + 4) + 'px' });
    box.appendChild(d);
  }
}

// 손가락이 낱말 위에 있을 때마다 호출: 같은 낱말에 잠시 머무르면 사전을 띄운다
function dictPoint(x, y, immediate) {
  const p = wordAt(x, y);
  if (!p) return;
  const same = picked && picked.word === p.word && picked.start === p.start;
  picked = p;
  showWordHL(p);
  clearTimeout(dictTimer);
  if (immediate) openDict(p);
  else if (!same || dictShownFor !== p) dictTimer = setTimeout(() => openDict(p), 350);
}

function closeDict() {
  $('dictSheet').hidden = true;
  dictShownFor = null;
  dictReq++;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function openDict(p) {
  if (dictShownFor && dictShownFor.word === p.word && !$('dictSheet').hidden) return;
  dictShownFor = p;
  const req = ++dictReq;
  const sheet = $('dictSheet');
  const word = p.word;
  const lang = wordLang(word);
  // 낱말이 화면 아래쪽에 있으면 결과 창을 위쪽에
  // 결과 창은 낱말을 가리지 않도록 낱말 반대쪽에
  const rects = p.rects || [];
  const bar = state.screen === 'reader' && state.fnbar;
  if (rects.length) {
    const top = Math.min(...rects.map(q => q.top)), bottom = Math.max(...rects.map(q => q.bottom));
    const atTop = (top + bottom) / 2 > innerHeight / 2;
    sheet.classList.toggle('top', atTop);
    const room = atTop ? top - 24 : innerHeight - bottom - (bar ? 100 : 24);
    sheet.style.maxHeight = Math.max(180, Math.min(room, innerHeight * 0.6)) + 'px';
    sheet.style.bottom = atTop ? '' : (bar ? '' : '16px');
  } else {
    sheet.classList.remove('top');
    sheet.style.maxHeight = innerHeight * 0.6 + 'px';
    sheet.style.bottom = '16px';
  }
  sheet.hidden = false;
  $('dictWord').textContent = word;
  $('dictPhon').textContent = '';
  $('dictSpeak').hidden = !('speechSynthesis' in window);
  $('dictSpeak').onclick = () => speak(word, lang);

  // 단어장 저장 (☆ / ★)
  const parts = [];
  let base = word;
  const ctx = p.context || readerContext();
  const saveBtn = $('dictSave');
  const markSaved = () => {
    const w = wb.findAny(word, base, lang);
    saveBtn.textContent = w ? '★' : '☆';
    saveBtn.classList.toggle('on', !!w);
    saveBtn.title = w ? tl('단어장에서 빼기') : tl('단어장에 저장');
    return w;
  };
  markSaved();
  saveBtn.onclick = () => {
    const w = wb.findAny(word, base, lang);
    if (w) { wb.remove(w.id); toast(tl('단어장에서 뺐습니다')); }
    else {
      wb.add({ word, base, lang, meaning: meaningFrom(parts), ...ctx });
      toast(tl('단어장에 저장했습니다'));
    }
    markSaved();
    refreshVerseText();
  };
  const body = $('dictBody');
  body.innerHTML = '';
  body.scrollTop = 0;
  const enabled = settings.dict;
  if (!enabled.koWikt && !enabled.freeDict && !enabled.enWikt) {
    body.appendChild(el('p', 'none', tl('설정에서 사전을 하나 이상 켜 주세요.')));
  } else {
    body.appendChild(el('p', 'loading', tl('찾는 중…')));
  }
  const links = $('dictLinks');
  links.innerHTML = '';
  for (const [label, href] of externalLinks(word, lang)) {
    const a = el('a', null, label + ' ↗');
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    links.appendChild(a);
  }

  let found = 0, done = 0;
  lookup(word, enabled, part => {
    if (req !== dictReq) return;
    body.querySelector('.loading')?.remove();
    done++;
    parts.push(part);
    if (part.result?.word && (part.id === 'koWikt' || base === word)) base = part.result.word;
    // 저장해 둔 낱말인데 뜻이 비어 있으면 채워 넣기
    const saved = markSaved();
    if (saved && !saved.meaning) { const m = meaningFrom(parts); if (m) wb.update(saved.id, { meaning: m }); }
    const sec = el('div', 'dsec');
    const src = el('div', 'dsrc');
    src.appendChild(el('span', null, part.label));
    if (part.result?.link) {
      const a = el('a', null, tl('원문 ↗')); a.href = part.result.link; a.target = '_blank'; a.rel = 'noopener noreferrer';
      src.appendChild(a);
    }
    sec.appendChild(src);
    if (part.error) sec.appendChild(el('p', 'err', part.error));
    else if (!part.result) sec.appendChild(el('p', 'none', tl('이 사전에는 없습니다.')));
    else {
      found++;
      const res = part.result;
      if (res.word && res.word.toLowerCase() !== word.toLowerCase()) {
        sec.appendChild(el('p', 'base', tl('→ 기본형 "{0}"', [res.word])));
        $('dictWord').textContent = `${word} (${res.word})`;
      }
      if (res.phonetic) $('dictPhon').textContent = res.phonetic;
      let ol = null;
      for (const it of res.items) {
        if (it.head) { sec.appendChild(el('h4', it.lang ? 'lang' : null, it.head)); ol = null; continue; }
        if (!ol) { ol = el('ol'); sec.appendChild(ol); }
        const li = el('li', it.small ? 'small' : null, it.text);
        if (it.example) { li.appendChild(document.createElement('br')); li.appendChild(el('span', 'ex', it.example)); }
        ol.appendChild(li);
      }
    }
    // 순서: 찾은 결과 먼저, 그 안에서는 영한·국어 → 영영 → 한영
    const order = { koWikt: 0, freeDict: 1, enWikt: 2 }[part.id] ?? 3;
    sec.dataset.rank = (part.result ? 0 : 10) + order;
    const after = [...body.querySelectorAll('.dsec')].find(x => +x.dataset.rank > +sec.dataset.rank);
    body.insertBefore(sec, after || null);
  }).then(() => {
    if (req !== dictReq) return;
    body.querySelector('.loading')?.remove();
    if (!done) body.appendChild(el('p', 'none', tl('찾을 수 없습니다.')));
  });
}

// 사전 결과에서 짧은 뜻 뽑기 (단어장용): 영한·국어 → 영영 → 한영 순으로 앞의 뜻 두세 개
function meaningFrom(parts) {
  const order = ['koWikt', 'freeDict', 'enWikt'];
  for (const id of order) {
    const r = parts.find(x => x.id === id)?.result;
    if (!r) continue;
    const texts = r.items.filter(i => i.text && !i.small && !/^(IPA|발음|\[|\/)/.test(i.text) && !/[•]/.test(i.text)).map(i => i.text);
    if (texts.length) {
      let m = texts.slice(0, 3).join(' / ');
      if (m.length > 160) m = m.slice(0, 157) + '…';
      return m;
    }
  }
  return '';
}

// 읽기 화면에서 저장할 때 함께 남기는 문장·문서 정보
function readerContext() {
  const v = state.verses[state.idx];
  if (state.screen !== 'reader' || !v) return {};
  return { sentence: v.text, doc: state.name, docId: state.id, key: verseKey(v) };
}

function refreshVerseText() {
  const v = state.verses[state.idx];
  if (state.screen === 'reader' && v) { renderVerseText($('verse'), v.text); applyVerseDeco(); syncInkFrame(); }
}

/* ================= ⭕ 올가미 (선택) ================= */
// 필기 도구 모음의 올가미를 고른 동안에만: 자유곡선으로 감싼 글자를 골라
// 사전 · 번역 · 단어장 · 복사 · AI 질문으로 이어 준다. 올가미는 필기로 저장되지 않는다.

const LASSO_KIND = { word: () => tl('낱말'), phrase: () => tl('문장'), verse: () => tl('구절 전체'), multi: () => tl('여러 구절') };

function isLasso() { return currentTool().tool === 'lasso'; }

function lassoBegin(x, y) {
  clearLassoSelection();
  lasso.active = true;
  lassoLayer.begin(x, y);
}

function lassoMove(x, y) { if (lasso.active) lassoLayer.move(x, y); }

function lassoCancel() {
  if (!lasso.active) return;
  lasso.active = false;
  lassoLayer.cancel();
}

function lassoEnd() {
  if (!lasso.active) return;
  lasso.active = false;
  const pts = lassoLayer.end();
  lassoFinish(pts);
}

function clearLassoSelection() {
  const sh = $('lassoSheet');
  if (sh && !sh.hidden) sh.hidden = true;
  const hl = $('lassoHL');
  if (hl) hl.textContent = '';
  lasso.sel = null;
  lassoLayer.clear();
}

// 글자마다 화면 사각형(Range)과 가운데 좌표를 잰다
function measureChars(el) {
  const text = el.textContent || '';
  const rects = new Array(text.length).fill(null);
  const pos = new Array(text.length).fill(null);
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const r = document.createRange();
  let node, base = 0;
  while ((node = walker.nextNode())) {
    const s = node.nodeValue || '';
    for (let i = 0; i < s.length; i++) {
      r.setStart(node, i);
      r.setEnd(node, i + 1);
      const q = r.getBoundingClientRect();
      if (q.width > 0.1 && q.height > 0.1) {
        rects[base + i] = q;
        pos[base + i] = [(q.left + q.right) / 2, (q.top + q.bottom) / 2];
      }
    }
    base += s.length;
  }
  return { text, rects, pos };
}

function pickInElement(el, verseIdx, poly, centroid) {
  const m = measureChars(el);
  if (!m.text.trim()) return null;
  const hits = new Uint8Array(m.text.length);
  for (let i = 0; i < hits.length; i++) {
    const p = m.pos[i];
    if (p && pointInPolygon(p[0], p[1], poly)) hits[i] = 1;
  }
  const pick = pickFromHits(m.text, hits, { centroid, charPos: m.pos });
  if (!pick) return null;
  const selRects = [], wordRects = [];
  for (let i = pick.start; i < pick.end; i++) if (m.rects[i]) selRects.push(m.rects[i]);
  const w = pick.words[pick.primaryIdx] || [pick.start, pick.end];
  for (let i = w[0]; i < w[1]; i++) if (m.rects[i]) wordRects.push(m.rects[i]);
  const v = state.verses[verseIdx];
  const nonSpace = m.text.replace(/\s+/g, '').length;
  const selLen = pick.text.replace(/\s+/g, '').length;
  const coverage = nonSpace ? selLen / nonSpace : 1;
  return { ...pick, verseIdx, verseText: v?.text || m.text, hlRects: selRects, primaryRects: wordRects, coverage };
}

const rectsCenter = rs => {
  if (!rs || !rs.length) return null;
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const q of rs) { l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom); }
  return [(l + r) / 2, (t + b) / 2];
};

// 여러 구절에서 고른 조각들을 하나의 선택으로 묶는다
function finalizeSel(parts) {
  if (!parts || !parts.length) return null;
  parts.sort((a, b) => a.verseIdx - b.verseIdx);
  let main = parts[0];
  if (parts.length > 1) {
    let bd = Infinity;
    for (const p of parts) {
      const c = rectsCenter(p.primaryRects);
      if (!c) continue;
      const d = Math.hypot(c[0] - p.centroidX, c[1] - p.centroidY);
      if (d < bd) { bd = d; main = p; }
    }
  }
  let text = parts[0].text;
  for (let i = 1; i < parts.length; i++) {
    const sameP = state.verses[parts[i].verseIdx]?.p === state.verses[parts[i - 1].verseIdx]?.p;
    text += (sameP ? ' ' : '\n') + parts[i].text;
  }
  const allWhole = parts.every(p => p.mode === 'verse');
  const kind = parts.length > 1 ? 'multi' : allWhole ? 'verse' : (parts[0].mode === 'word' ? 'word' : 'phrase');
  return {
    text, kind, parts,
    verseIdx: main.verseIdx,
    verseText: main.verseText,
    primaryWord: main.primary || '',
    primaryRects: main.primaryRects || [],
    hlRects: parts.flatMap(p => p.hlRects || []),
  };
}

function lassoSelectVerse(poly, centroid) {
  const v = curVerse();
  if (!v || v.fig) return null;
  const pick = pickInElement($('verse'), state.idx, poly, centroid);
  if (!pick) return null;
  pick.centroidX = centroid[0]; pick.centroidY = centroid[1];
  return finalizeSel([pick]);
}

function lassoSelectSpans(root, selector, poly, centroid) {
  if (!root) return null;
  const bb = polygonBounds(poly);
  const parts = [];
  for (const sp of root.querySelectorAll(selector)) {
    if (!sp.textContent.trim()) continue;
    const r = sp.getBoundingClientRect();
    if (r.right < bb.l - 10 || r.left > bb.r + 10 || r.bottom < bb.t - 10 || r.top > bb.b + 10) continue;
    const i = +sp.dataset.i;
    if (!Number.isFinite(i) || !state.verses[i]) continue;
    const pick = pickInElement(sp, i, poly, centroid);
    if (pick) { pick.centroidX = centroid[0]; pick.centroidY = centroid[1]; parts.push(pick); }
  }
  // 여러 구절이 걸렸을 때, 옆 구절의 첫 글자만 스친 조각은 버린다
  let kept = parts;
  if (parts.length > 1) {
    const strong = parts.filter(p => (p.coverage ?? 1) >= 0.08 && (p.mode !== 'run' || p.text.length >= 2));
    if (strong.length) kept = strong;
  }
  return finalizeSel(kept);
}

// PDF 원본 보기: 글자가 캔버스에 그려지므로 구절 조각(pdfVerseRects)이 올가미 안에 들어온 구절을 고른다
function lassoSelectPdf(poly, centroid) {
  const bb = polygonBounds(poly);
  const parts = [];
  for (const pg of pdfPages) {
    if (!pg || !pg.vp) continue;
    const pr = pg.el.getBoundingClientRect();
    if (pr.right < bb.l - 4 || pr.left > bb.r + 4 || pr.bottom < bb.t - 4 || pr.top > bb.b + 4) continue;
    state.verses.forEach((v, i) => {
      if (v.fig) return;
      const para = state.doc.paragraphs[v.p];
      if (!para || para.page !== pg.pn) return;
      const rects = pdfVerseRects(v, pg);
      if (!rects.length) return;
      const hl = [];
      for (const r of rects) {
        const L = pr.left + r.x, T = pr.top + r.y;
        const q = { left: L, top: T, right: L + r.w, bottom: T + r.h };
        if (q.right < bb.l || q.left > bb.r || q.bottom < bb.t || q.top > bb.b) continue;
        // 구절 조각 안의 3x3 점 가운데 4곳 이상이 올가미 안이면 그 조각을 고른 것으로 본다
        let inside = 0;
        for (let gy = 0; gy < 3; gy++) for (let gx = 0; gx < 3; gx++) {
          const x = L + r.w * (gx === 0 ? 0.15 : gx === 1 ? 0.5 : 0.85);
          const y = T + r.h * (gy === 0 ? 0.2 : gy === 1 ? 0.5 : 0.8);
          if (pointInPolygon(x, y, poly)) inside++;
        }
        if (inside >= 4) hl.push(q);
      }
      if (!hl.length) return;
      parts.push({
        text: v.text, mode: 'verse', verseIdx: i, verseText: v.text,
        primary: '', primaryRects: [], hlRects: hl, centroidX: centroid[0], centroidY: centroid[1],
      });
    });
  }
  return finalizeSel(parts);
}

// 같은 줄의 글자 사각형들을 가로로 이어 하나의 밝은 상자로
function mergeRects(rects) {
  const list = [];
  for (const q of rects || []) {
    if (!q || q.width < 0.5 || q.height < 0.5) continue;
    list.push({ l: q.left, t: q.top, r: q.right, b: q.bottom });
  }
  list.sort((a, b) => a.t - b.t || a.l - b.l);
  const out = [];
  for (const q of list) {
    let hit = null;
    for (const o of out) {
      if (Math.abs(o.t - q.t) < 5 && Math.abs(o.b - q.b) < 5 && q.l <= o.r + 3 && q.r >= o.l - 3) { hit = o; break; }
    }
    if (hit) { hit.l = Math.min(hit.l, q.l); hit.r = Math.max(hit.r, q.r); hit.t = Math.min(hit.t, q.t); hit.b = Math.max(hit.b, q.b); }
    else out.push({ ...q });
  }
  return out;
}

function drawLassoHL(sel) {
  const box = $('lassoHL');
  box.textContent = '';
  const pm = mergeRects(sel.primaryRects);
  for (const q of mergeRects(sel.hlRects)) {
    const d = document.createElement('div');
    if (pm.some(p => q.l <= p.r + 2 && q.r >= p.l - 2 && q.t <= p.b + 2 && q.b >= p.t - 2)) d.className = 'primary';
    Object.assign(d.style, { left: (q.l - 2) + 'px', top: (q.t - 1) + 'px', width: (q.r - q.l + 4) + 'px', height: (q.b - q.t + 3) + 'px' });
    box.appendChild(d);
  }
}

function lassoContext(sel) {
  const v = state.verses[sel.verseIdx];
  return { sentence: sel.verseText || v?.text || sel.text, doc: state.name, docId: state.id, key: v ? verseKey(v) : null };
}

function lassoWbWord(sel) {
  const pw = cleanWord(sel.primaryWord || '');
  return pw || sel.text.trim();
}

function updateLassoWbBtn() {
  const sel = lasso.sel;
  if (!sel) return;
  const w = lassoWbWord(sel);
  const have = w ? wb.findAny(w, w, wordLang(w)) : null;
  const b = $('lassoWordbook');
  b.textContent = have ? tl('★ 단어장에 있음') : tl('🗂 단어장');
  b.classList.toggle('on', !!have);
}

function aiQuestion(sel) {
  const name = docTitle();
  const whole = sel.kind === 'verse' || sel.kind === 'multi';
  const q = whole
    ? tl('다음 글의 뜻과 배경을 설명해 주세요:') + '\n\n' + sel.text
    : tl('다음 문장에서 "{0}" 부분이 무슨 뜻인지 설명해 주세요:', [sel.text]) + '\n\n'
      + (sel.parts.length > 1 ? sel.parts.map(p => p.verseText || p.text).join(' ') : (sel.verseText || sel.text));
  return name ? q + '\n— ' + name : q;
}

function showLassoSheet(sel) {
  lasso.sel = sel;
  drawLassoHL(sel);
  $('lassoTitle').textContent = '⭕ ' + tl('선택');
  $('lassoKind').textContent = (LASSO_KIND[sel.kind] || (() => ''))();
  $('lassoText').textContent = sel.text;
  const word = cleanWord(sel.primaryWord || '');
  $('lassoDict').hidden = !word;
  $('lassoDictWord').textContent = word && word !== sel.text.trim() ? '· ' + word : '';
  const hint = $('lassoHint');
  if (word && sel.kind !== 'word') { hint.textContent = tl('대표 낱말: {0}', [word]); hint.hidden = false; }
  else { hint.textContent = ''; hint.hidden = true; }
  updateLassoWbBtn();
  $('lassoSheet').hidden = false;
}

function lassoFinish(pts) {
  const res = assessLoop(pts);
  if (!res.ok) {
    lassoLayer.clear();
    toast(res.reason === 'open' ? tl('동그라미를 닫아 주세요')
      : (res.reason === 'small' || res.reason === 'short') ? tl('조금 더 크게 동그라미를 그려 보세요')
      : tl('동그라미를 그려 보세요'));
    return;
  }
  const bb = res.bbox;
  const center = [(bb.l + bb.r) / 2, (bb.t + bb.b) / 2];
  let sel = null;
  if (state.screen === 'original') {
    sel = state.doc?.kind === 'pdf'
      ? lassoSelectPdf(pts, center)
      : lassoSelectSpans($('origContent'), '#origContent .s[data-i]:not(.ofig)', pts, center);
  } else if (state.flow) {
    sel = lassoSelectSpans($('flowText'), '#flowText .fv[data-i]:not(.fig)', pts, center);
  } else if (state.screen === 'reader') {
    sel = lassoSelectVerse(pts, center);
  }
  if (!sel) {
    lassoLayer.clear();
    toast(tl('올가미 안에 낱말이 없습니다'));
    return;
  }
  lassoLayer.freeze(pts);
  showLassoSheet(sel);
}

function bindLasso() {
  $('lassoClose').onclick = () => clearLassoSelection();
  $('lassoDict').onclick = () => {
    const sel = lasso.sel;
    if (!sel) return;
    const word = cleanWord(sel.primaryWord || '');
    if (!word) return;
    const rects = (sel.primaryRects && sel.primaryRects.length) ? sel.primaryRects : sel.hlRects;
    const ctx = lassoContext(sel);
    clearLassoSelection();
    openDict({ word, rects, context: ctx });
  };
  $('lassoTrans').onclick = () => {
    const sel = lasso.sel;
    if (!sel) return;
    const text = sel.text;
    clearLassoSelection();
    openTransFor(text);
  };
  $('lassoWordbook').onclick = () => {
    const sel = lasso.sel;
    if (!sel) return;
    const w = lassoWbWord(sel);
    if (!w) return;
    const lang = wordLang(w);
    const have = wb.findAny(w, w, lang);
    if (have) { wb.remove(have.id); toast(tl('단어장에서 뺐습니다')); }
    else {
      wb.add({ word: w, base: w, lang, meaning: '', ...lassoContext(sel) });
      toast(tl('단어장에 저장했습니다'));
    }
    updateLassoWbBtn();
    refreshVerseText();
  };
  $('lassoCopy').onclick = async () => {
    const sel = lasso.sel;
    if (!sel) return;
    toast((await copyText(sel.text)) ? tl('📋 복사했습니다') : tl('복사하지 못했습니다'));
  };
  $('lassoAi').onclick = async () => {
    const sel = lasso.sel;
    if (!sel) return;
    toast((await copyText(aiQuestion(sel))) ? tl('🤖 AI 질문을 복사했습니다') : tl('복사하지 못했습니다'));
  };
}

/* ================= 단어장 화면 ================= */

let wbReturn = 'home';

function openWordbook() {
  if (state.screen !== 'wordbook') wbReturn = state.screen === 'original' ? 'reader' : state.screen;
  setDictMode(false);
  show('wordbook');
  $('wbScope').disabled = !state.doc;
  if (!state.doc) $('wbScope').value = 'all';
  renderWordbook();
}

function closeWordbook() {
  $('review').hidden = true;
  $('wbMenu').hidden = true;
  if (wbReturn === 'reader' && state.doc) { show('reader'); ink.resize(); refreshVerseText(); }
  else goHome();
}

function boxDots(w) {
  if (w.mastered) return tl('✓ 외움');
  return '●'.repeat(w.box) + '○'.repeat(wb.MAX_BOX - w.box);
}

function sentenceWithMark(container, w) {
  const s = w.sentence || '';
  const forms = [w.word, w.base].filter(Boolean);
  let idx = -1, len = 0;
  for (const f of forms) {
    const i = w.lang === 'en' ? s.toLowerCase().indexOf(f.toLowerCase()) : s.indexOf(f);
    if (i >= 0) { idx = i; len = f.length; break; }
  }
  container.textContent = '';
  if (idx < 0) { container.textContent = s; return; }
  container.append(s.slice(0, idx), el('mark', null, s.slice(idx, idx + len)), s.slice(idx + len));
}

function renderWordbook() {
  const q = $('wbSearch').value.trim().toLowerCase();
  const filter = $('wbFilter').value, scope = $('wbScope').value, sort = $('wbSort').value;
  let list = wb.all().slice();
  const total = list.length;
  if (scope === 'doc' && state.id) list = list.filter(w => w.docId === state.id);
  if (filter === 'learning') list = list.filter(w => !w.mastered);
  else if (filter === 'mastered') list = list.filter(w => w.mastered);
  if (q) list = list.filter(w => [w.word, w.base, w.meaning, w.sentence].some(x => (x || '').toLowerCase().includes(q)));
  if (sort === 'alpha') list.sort((a, b) => a.base.localeCompare(b.base, 'ko'));
  else if (sort === 'due') list.sort((a, b) => (a.mastered - b.mastered) || a.due - b.due);
  else list.sort((a, b) => b.added - a.added);

  const due = wb.dueList().length;
  $('wbTitle').textContent = tl('단어장 ({0})', [total]);
  $('wbReview').textContent = due ? tl('복습 {0}', [due]) : tl('복습');
  $('wbSummary').textContent = total ? tl('{0}개 보는 중 · 오늘 복습할 낱말 {1}개', [list.length, due]) : '';
  $('wbEmpty').hidden = total > 0;

  const ul = $('wbList');
  ul.innerHTML = '';
  for (const w of list.slice(0, 500)) {
    const li = el('li');
    const head = el('div', 'wb-w');
    head.appendChild(el('strong', null, w.word));
    if (w.base && w.base !== w.word) head.appendChild(el('span', 'b', `(${w.base})`));
    head.appendChild(el('span', 'boxes' + (w.mastered ? ' done' : ''), boxDots(w)));
    li.appendChild(head);
    li.appendChild(el('div', 'wb-m' + (w.meaning ? '' : ' empty'), w.meaning || tl('뜻이 비어 있습니다 (📖 사전 또는 ✎ 로 채우기)')));
    if (w.sentence) { const s = el('div', 'wb-s'); sentenceWithMark(s, w); li.appendChild(s); }
    li.appendChild(el('div', 'wb-meta', [w.doc, new Date(w.added).toLocaleDateString(locale)].filter(Boolean).join(' · ')));
    const act = el('div', 'wb-act');
    const btn = (label, fn) => { const b = el('button', null, label); b.onclick = fn; act.appendChild(b); };
    btn(tl('📖 사전'), () => openDict({ word: w.base || w.word, context: { sentence: w.sentence, doc: w.doc, docId: w.docId, key: w.key } }));
    btn('🔊', () => speak(w.base || w.word, w.lang));
    if (w.key && w.docId) btn(tl('↪ 문장으로'), () => goToSentence(w));
    btn(tl('✎ 뜻'), () => {
      const m = prompt(tl('"{0}" 의 뜻', [w.word]), w.meaning || '');
      if (m !== null) { wb.update(w.id, { meaning: m.trim() }); renderWordbook(); }
    });
    btn(w.mastered ? tl('↺ 다시 외우기') : tl('✓ 외웠음'), () => {
      wb.update(w.id, w.mastered ? { mastered: false, box: 0, due: Date.now() } : { mastered: true });
      renderWordbook();
    });
    btn('🗑', () => { if (confirm(tl('"{0}" 를 단어장에서 뺄까요?', [w.word]))) { wb.remove(w.id); renderWordbook(); } });
    li.appendChild(act);
    ul.appendChild(li);
  }
}

async function goToSentence(w) {
  const [p, sOff] = w.key.split(':').map(Number);
  if (w.docId !== state.id) {
    const rec = await store.getRecent(w.docId);
    if (!rec) { toast(tl('"{0}" 문서를 다시 열어 주세요 (최근 문서에 없습니다)', [w.doc]), 3000); return; }
    await openFile(new File([rec.blob], rec.name), true);
    if (w.docId !== state.id) return;
  }
  show('reader');
  ink.resize();
  showVerse(findVerse(p, sOff));
}

/* ---------- 복습 카드 ---------- */

let rvQueue = [], rvPos = 0, rvShown = false, rvDone = { yes: 0, no: 0 };

function startReview() {
  let list = wb.dueList();
  if (!list.length) {
    list = wb.learningList();
    if (!list.length) { toast(wb.all().length ? tl('외우는 중인 낱말이 없습니다') : tl('저장한 낱말이 없습니다')); return; }
    if (!confirm(tl('오늘 복습할 낱말은 다 했습니다. 외우는 중인 낱말을 미리 복습할까요?'))) return;
  }
  rvQueue = list.slice(0, 50);
  rvPos = 0;
  rvDone = { yes: 0, no: 0 };
  $('review').hidden = false;
  showCard();
}

function showCard() {
  if (rvPos >= rvQueue.length) {
    $('review').hidden = true;
    toast(tl('복습 끝! 알아요 {0} · 몰라요 {1}', [rvDone.yes, rvDone.no]), 2500);
    renderWordbook();
    return;
  }
  const w = rvQueue[rvPos];
  rvShown = false;
  $('rvCount').textContent = `${rvPos + 1} / ${rvQueue.length}`;
  $('rvWord').textContent = w.word;
  sentenceWithMark($('rvSentence'), w);
  $('rvMeaning').hidden = true;
  $('rvMeaning').textContent = (w.base && w.base !== w.word ? `(${w.base}) ` : '') + (w.meaning || tl('뜻이 저장되어 있지 않습니다'));
  $('rvHint').hidden = false;
}

function revealCard() {
  rvShown = true;
  $('rvMeaning').hidden = false;
  $('rvHint').hidden = true;
}

function gradeCard(known) {
  const w = rvQueue[rvPos];
  if (!w) return;
  if (!rvShown) { revealCard(); return; }
  wb.grade(w.id, known);
  rvDone[known ? 'yes' : 'no']++;
  // 몰라요 → 이번 복습 끝에 한 번 더
  if (!known && !rvQueue.slice(rvPos + 1).includes(w)) rvQueue.push(w);
  rvPos++;
  showCard();
}

function speak(word, lang) {
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(word);
    u.lang = lang === 'ko' ? 'ko-KR' : lang === 'en' ? 'en-US' : '';
    speechSynthesis.speak(u);
  } catch {}
}

function persistInk() {
  const v = state.verses[state.idx];
  if (!v) return;
  const k = verseKey(v);
  if (ink.strokes.length) state.ink[k] = [...ink.strokes];
  else delete state.ink[k];
  store.save('ink:' + state.id, state.ink);
}

function undoStroke() {
  if (state.screen === 'original') {
    if (!origInk.undo()) toast(tl('되돌릴 필기가 없습니다'));
    else persistOrigInk();
    return;
  }
  if (state.flow) {
    if (!flowInk.undo()) toast(tl('되돌릴 필기가 없습니다'));
    else persistFlowInk();
    return;
  }
  const v = state.verses[state.idx];
  if (!v || !ink.undo()) { toast(tl('되돌릴 필기가 없습니다')); return; }
  persistInk();
}

/* ================= 손가락·펜 동작 ================= */

const stage = $('stage');
const ptrs = new Map();
let g = null;            // 진행 중인 동작
let longTimer = null;
let tapTimer = null;
let lastTap = null;

const LONG_MS = 450;
const MOVE_TOL = 12;
const DOUBLE_MS = 350;   // 손가락으로 두 번 치는 간격은 300ms 가 넘기도 한다

/* ---------- 가장자리 넘기기: 오른쪽 가장자리 → 다음, 왼쪽 가장자리 → 이전 ---------- */
function edgeWidth() { return Math.round(Math.min(120, Math.max(56, innerWidth * 0.18))); }
function edgeAt(x) {
  if (!settings.edgeNav || state.flow || state.screen !== 'reader') return null;
  const w = edgeWidth();
  return x < w ? 'L' : x > innerWidth - w ? 'R' : null;
}
let edgeHintTimer = null;
function edgeHint(side, mode) {   // mode: 'on'(누르는 중) · 'go'(넘김) · null(끄기)
  clearTimeout(edgeHintTimer);
  document.documentElement.style.setProperty('--edge-w', edgeWidth() + 'px');
  for (const k of ['L', 'R']) {
    const el = $('edge' + k);
    el.classList.toggle('on', k === side && mode === 'on');
    el.classList.toggle('go', k === side && mode === 'go');
  }
  if (mode === 'go') edgeHintTimer = setTimeout(() => edgeHint(null, null), 220);
}
function edgeGo(side) {
  edgeHint(side, 'go');
  if (side === 'R') next(); else prev();
}

function pinchDist() {
  const [a, b] = [...ptrs.values()];
  return Math.hypot(a.x - b.x, a.y - b.y);
}

stage.addEventListener('pointerdown', e => {
  stage.setPointerCapture?.(e.pointerId);
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (ptrs.size === 2) {
    clearTimeout(longTimer);
    if (g?.type === 'draw') { if (g.lasso) lassoCancel(); else ink.cancel(); }
    edgeHint(null, null);
    g = { type: 'pinch', d0: pinchDist() || 1, s0: settings.fontScale };
    return;
  }
  if (ptrs.size > 2) return;

  const base = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), pen: e.pointerType === 'pen', max: 0 };
  if (state.dictMode) {
    g = { ...base, type: 'dict' };
    dictPoint(e.clientX, e.clientY, false);
    return;
  }
  if (state.drawMode || (base.pen && settings.penDraws)) {
    g = { ...base, type: 'draw' };
    syncInkFrame();
    if (isLasso()) { g.lasso = true; lassoBegin(e.clientX, e.clientY); }
    else ink.begin(currentTool(), e.clientX, e.clientY, e.pressure);
    return;
  }
  g = { ...base, type: 'pending', sy: $('scroller').scrollTop, edge: edgeAt(e.clientX) };
  if (g.edge) edgeHint(g.edge, 'on');
  clearTimeout(longTimer);
  longTimer = setTimeout(() => {
    if (g?.type !== 'pending' || g.id !== e.pointerId) return;
    edgeHint(null, null);
    if (settings.gestures.long !== 'draw') {
      // 길게 누르기에 다른 일을 정했으면 그 일만 하고, 손을 뗄 때는 아무것도 안 함
      g.type = 'done';
      navigator.vibrate?.(15);
      gesture('long');
      return;
    }
    // 길게 누름 → 도구 모음을 띄우고 그 자리부터 바로 칠하기
    setDrawMode(true);
    setTbMini(true);
    navigator.vibrate?.(15);
    g.type = 'draw';
    g.fromLong = true;
    syncInkFrame();
    const p = ptrs.get(e.pointerId);
    if (isLasso()) { g.lasso = true; lassoBegin(p.x, p.y); }
    else ink.begin(currentTool(), p.x, p.y, 0.5);
  }, LONG_MS);
});

stage.addEventListener('pointermove', e => {
  const p = ptrs.get(e.pointerId);
  if (!p || !g) return;
  p.x = e.clientX; p.y = e.clientY;

  if (g.type === 'pinch') {
    if (ptrs.size >= 2) setFontScale(g.s0 * pinchDist() / g.d0, false);
    return;
  }
  if (e.pointerId !== g.id) return;
  const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
  g.max = Math.max(g.max, Math.hypot(dx, dy));

  if (g.type === 'dict') { dictPoint(e.clientX, e.clientY, false); return; }
  if (g.type === 'draw') {
    const evs = e.getCoalescedEvents?.() || [];
    const list = evs.length ? evs : [e];
    if (g.lasso) { for (const ce of list) lassoMove(ce.clientX, ce.clientY); return; }
    for (const ce of list) ink.move(ce.clientX, ce.clientY, ce.pointerType === 'pen' ? ce.pressure : 0.5);
    return;
  }
  if (g.type === 'pending' && g.max > MOVE_TOL) {
    clearTimeout(longTimer);
    const sc = $('scroller');
    // 글이 화면보다 길면 세로로 밀어 스크롤. 끝까지 스크롤된 쪽으로 밀면 위·아래 밀기 동작
    const max = sc.scrollHeight - sc.clientHeight;
    const canScroll = max > 2 && (dy < 0 ? sc.scrollTop < max - 1 : sc.scrollTop > 1);
    g.type = Math.abs(dy) > Math.abs(dx) && canScroll ? 'scroll' : 'swipe';
  }
  if (g.type === 'scroll') {
    if (lasso.sel) clearLassoSelection();
    $('scroller').scrollTop = g.sy - dy;
    syncInkFrame();
  }
});

function finish(e, cancelled) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  clearTimeout(longTimer);
  if (!g) return;

  if (g.type === 'pinch') {
    if (ptrs.size === 0) { saveSettings(); g = null; }
    return;
  }
  if (e.pointerId !== g.id) return;
  const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
  const dt = performance.now() - g.t0;
  const type = g.type;
  const pen = g.pen, max = g.max, edge = g.edge, wasLasso = !!g.lasso;
  g = null;
  if (edge) edgeHint(null, null);
  if (cancelled) { if (type === 'draw') { if (wasLasso) lassoCancel(); else ink.cancel(); } return; }

  if (type === 'dict') {
    // 손을 떼면 그 낱말을 바로 찾는다 (이미 떠 있으면 그대로)
    if (picked && dictShownFor !== picked) { clearTimeout(dictTimer); openDict(picked); }
    return;
  }

  if (type === 'draw') {
    // 펜으로 살짝 톡 → 그림이 아니라 톡으로 처리
    if (pen && !state.drawMode && max < 6 && dt < 250) { if (wasLasso) lassoCancel(); else ink.cancel(); tap(e.clientX, e.clientY); return; }
    if (wasLasso) lassoEnd();
    else if (ink.end()) persistInk();
    return;
  }
  if (type === 'pending') {
    // 가장자리를 톡 → 바로 넘김 (그림 크게 보기 단추는 그대로)
    if (edge && !isFigZoomAt(e.clientX, e.clientY)) { edgeGo(edge); return; }
    tap(e.clientX, e.clientY); return;
  }
  // 가장자리에서 안쪽으로 밀기: 오른쪽 가장자리 → 왼쪽 = 다음, 왼쪽 가장자리 → 오른쪽 = 이전
  if (type === 'swipe' && edge && Math.abs(dx) > 30 && Math.abs(dx) > Math.abs(dy) && (edge === 'R' ? dx < 0 : dx > 0)) {
    edgeGo(edge); return;
  }
  if (type === 'swipe' && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.2) {
    gesture(dx > 0 ? 'right' : 'left');
  } else if (type === 'swipe' && Math.abs(dy) > 30 && Math.abs(dy) > Math.abs(dx) * 1.2) {
    gesture(dy < 0 ? 'up' : 'down');
  }
}

stage.addEventListener('pointerup', e => finish(e, false));
// 터치가 끝나면 브라우저가 뒤늦게 '클릭'을 한 번 더 보낸다. 그 사이 화면이 바뀌면
// (톡톡 → 원본 보기) 그 클릭이 새 화면에 떨어져 엉뚱한 동작을 하므로 막는다.
// 밀기도 브라우저가 스크롤·관성으로 처리하지 않게 막는다. 안 막으면 밀어 올린 직후 기능키를
// 누를 때 그 톡이 '관성 멈춤'으로 먹혀서 키가 안 눌린다.
for (const t of ['touchstart', 'touchmove', 'touchend']) {
  stage.addEventListener(t, e => { if (e.cancelable) e.preventDefault(); }, { passive: false });
}
stage.addEventListener('pointercancel', e => finish(e, true));
stage.addEventListener('contextmenu', e => e.preventDefault());

function isFigZoomAt(x, y) {
  return document.elementsFromPoint(x, y).some(el => el.classList?.contains('fig-zoom'));
}

function tap(x, y) {
  if (isFigZoomAt(x, y)) { openFigView(curVerse()?.fig); return; }
  // 톡톡에 할 일이 없으면 톡을 기다리지 않고 바로 처리
  if (settings.gestures.double === 'none') { gesture('tap'); return; }
  const now = performance.now();
  if (lastTap && now - lastTap.t < DOUBLE_MS && Math.hypot(x - lastTap.x, y - lastTap.y) < 60) {
    clearTimeout(tapTimer);
    lastTap = null;
    gesture('double');
    return;
  }
  lastTap = { t: now, x, y };
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => { lastTap = null; gesture('tap'); }, DOUBLE_MS);
}

/* ---------- 손가락 동작 → 할 일 (설정에서 바꿈) ---------- */

const GESTURES = [
  ['tap', tl('한 번 톡')], ['double', tl('두 번 톡톡')],
  ['left', tl('← 왼쪽 밀기')], ['right', tl('→ 오른쪽 밀기')],
  ['up', tl('↑ 위로 밀기')], ['down', tl('↓ 아래로 밀기')],
  ['long', tl('길게 누르기')],
];
const ACTIONS = {
  next:     [tl('다음 구절'), () => next()],
  prev:     [tl('이전 구절'), () => prev()],
  original: [tl('원본 보기'), () => openOriginal()],
  fnbar:    [tl('기능키 줄 보이기·숨기기'), () => showFnBar(!state.fnbar)],
  menu:     [tl('설정 열기'), () => openMenu()],
  draw:     [tl('필기 (형광펜·색연필)'), () => setDrawMode(true)],
  flow:     [tl('화면가득 보기 (위아래로 밀어 읽기)'), () => setFlow(!state.flow)],
  tts:      [tl('읽어주기 시작·멈춤'), () => (speech.mode === 'tts' ? stopSpeech() : startTts())],
  dict:     [tl('사전 켜기·끄기'), () => setDictMode(!state.dictMode)],
  words:    [tl('단어장'), () => openWordbook()],
  mark:     [tl('책갈피 꽂기·빼기'), () => toggleBookmark()],
  note:     [tl('포스트잇 붙이기'), () => openNote()],
  marks:    [tl('책갈피·포스트잇 모아보기'), () => openMarks()],
  copy:     [tl('구절 복사'), () => copyVerse()],
  trans:    [tl('구절 번역'), () => toggleTrans()],
  share:    [tl('구절 보내기'), () => shareVerse()],
  deco:     [tl('표시 남기기 (줄·색·아이콘)'), () => openDeco()],
  exit:     [tl('나가기 (문서 닫기)'), () => exitDocument()],
  none:     [tl('아무것도 안 함'), () => {}],
};

function gesture(name) {
  // 녹음 중에는 톡 = 다음 구절 (구절을 넘기며 이어서 녹음; 원본으로 가면 녹음이 끊기므로)
  if (speech.mode === 'rec' && name === 'tap') { next(); return; }
  const act = ACTIONS[settings.gestures[name]] || ACTIONS.none;
  act[1]();
}

/* ================= 원본 문서 보기 ================= */

let origBuiltFor = null;
let pdfPages = [];      // [{ el, canvas, overlay, pn, w, h, vp, Util, rendered }]
let pdfObserver = null;

function verseRangeInPara(v) { return [v.s, v.e]; }

function markColor(v) {
  const strokes = state.ink[verseKey(v)];
  if (!strokes?.length) return null;
  const hl = strokes.find(s => s.tool === 'hl') || strokes.find(s => s.color !== 'fg') || strokes[0];
  return hl.color === 'fg' ? 'var(--fg)' : hl.color;
}

async function openOriginal() {
  if (!state.doc) return;
  clearLassoSelection();
  show('original');
  $('origTitle').textContent = state.name;
  $('origDim').hidden = state.doc.kind !== 'pdf';
  if (origBuiltFor !== state.doc) {
    origBuiltFor = state.doc;
    if (state.doc.kind === 'pdf') await buildPdfOriginal();
    else buildTextOriginal();
  }
  refreshOriginalMarks();
  scrollOriginalToCurrent();
  origInk.data = state.origInk;
  origInk.fhist = [];
  origInk.setFrame(null, origEm());
  origInk.resize();
  origInk.redraw();
}

function closeOriginal() {
  clearLassoSelection();
  if (state.drawMode) setDrawMode(false);
  show('reader');
  ink.resize();
  syncInkFrame();
}

function buildTextOriginal() {
  const c = $('origContent');
  c.className = 'text';
  c.style.setProperty('--oz', settings.origZoom);
  c.innerHTML = '';
  const { paragraphs, kind } = state.doc;
  const label = kind === 'pptx' ? tl('슬라이드') : (kind === 'hwp' || kind === 'hwpx') ? tl('구역') : tl('쪽');
  let vi = 0, lastPage = null;
  // 그림·표는 원래 자리에. 구절 번호는 그 그림 구절
  const figs = settings.figMode === 'off' ? [] : (state.doc.figures || []);
  const figVi = new Map();
  state.verses.forEach((v, i) => { if (v.fig) figVi.set(v.fig.id, i); });
  const figEl = f => {
    const d = document.createElement('div');
    d.className = 'ofig s';
    if (figVi.has(f.id)) d.dataset.i = figVi.get(f.id);
    d.appendChild(figureCard(f, f.caption || figureLabelText(f)));
    d.querySelector('figcaption')?.remove();
    return d;
  };
  paragraphs.forEach((para, p) => {
    if (para.page && para.page !== lastPage && (kind === 'pptx' || lastPage !== null)) {
      const h = document.createElement('div');
      h.className = 'pagehead';
      h.textContent = `${label} ${para.page}`;
      c.appendChild(h);
    }
    lastPage = para.page ?? lastPage;
    for (const f of figs) if (f.kind === 'image' && f.at === p) c.appendChild(figEl(f));
    if (para.table >= 0 && figs[para.table]) {
      // 표 안의 글 문단들 대신 표 하나
      if (figs[para.table].paras[0] === p) c.appendChild(figEl(figs[para.table]));
      while (vi < state.verses.length && state.verses[vi].fig) vi++;
      return;
    }
    const el = document.createElement('p');
    el.dataset.p = p;
    if (isSkippedPara(para, segOpts())) el.className = 'skipped';
    let pos = 0;
    while (vi < state.verses.length && (state.verses[vi].fig || state.verses[vi].p === p)) {
      const v = state.verses[vi];
      if (v.fig) { vi++; continue; }
      if (v.s > pos) el.appendChild(document.createTextNode(para.text.slice(pos, v.s)));
      const sp = document.createElement('span');
      sp.className = 's';
      sp.dataset.i = vi;
      sp.textContent = para.text.slice(v.s, v.e);
      el.appendChild(sp);
      pos = v.e;
      vi++;
    }
    if (pos < para.text.length) el.appendChild(document.createTextNode(para.text.slice(pos)));
    c.appendChild(el);
  });
  for (const f of figs) if (f.kind === 'image' && f.at >= paragraphs.length) c.appendChild(figEl(f));
}

async function buildPdfOriginal() {
  const c = $('origContent');
  c.className = 'pdf';
  c.innerHTML = '';
  pdfObserver?.disconnect();
  pdfPages = [];
  const doc = state.doc;
  const n = doc.pdf.numPages;
  const first = await pdfPageSize(doc, 1);
  for (let pn = 1; pn <= n; pn++) {
    const el = document.createElement('div');
    el.className = 'page';
    el.dataset.pn = pn;
    const canvas = document.createElement('canvas');
    const overlay = document.createElement('div');
    const num = document.createElement('span');
    num.className = 'num'; num.textContent = pn;
    el.append(canvas, overlay, num);
    c.appendChild(el);
    pdfPages[pn] = { el, canvas, overlay, pn, w: first.w, h: first.h, rendered: false };
  }
  layoutPdfPages();
  pdfObserver = new IntersectionObserver(entries => {
    for (const en of entries) if (en.isIntersecting) renderPdfPageLazy(+en.target.dataset.pn);
  }, { root: $('origScroll'), rootMargin: '800px 0px' });
  pdfPages.forEach(pg => pg && pdfObserver.observe(pg.el));
  // 쪽 크기가 서로 다를 수 있으므로 실제 크기는 뒤에서 채운다
  (async () => {
    for (let pn = 2; pn <= n; pn++) {
      const s = await pdfPageSize(doc, pn);
      if (origBuiltFor !== doc) return;
      const pg = pdfPages[pn];
      if (s.w !== pg.w || s.h !== pg.h) { pg.w = s.w; pg.h = s.h; sizePdfPage(pg); }
    }
  })();
}

function pdfCssWidth() {
  const avail = $('origScroll').clientWidth;
  return Math.round(Math.min(avail - 16, 900) * settings.origZoom);
}

function sizePdfPage(pg) {
  const w = pdfCssWidth() * (pg.w / pdfPages[1].w);
  pg.el.style.width = w + 'px';
  pg.el.style.height = (w * pg.h / pg.w) + 'px';
}

function layoutPdfPages() {
  for (const pg of pdfPages) if (pg) { sizePdfPage(pg); pg.rendered = false; }
}

async function renderPdfPageLazy(pn) {
  const pg = pdfPages[pn];
  if (!pg || pg.rendered) return;
  pg.rendered = true;
  const w = parseFloat(pg.el.style.width);
  const r = await renderPdfPage(state.doc, pn, pg.canvas, w);
  pg.vp = r.viewport; pg.Util = r.Util;
  drawPdfMarks(pg);
  if (state.screen === 'original') origInk.redraw();
}

// PDF 쪽 위에서 구절이 차지하는 자리 (그림 구절은 그 그림 자리)
function pdfVerseRects(v, pg) {
  if (!v || !pg.vp) return [];
  if (v.fig) {
    if (v.fig.pdf?.page !== pg.pn) return [];
    const [a, b, c, d] = pg.vp.convertToViewportRectangle(v.fig.pdf.rect);
    return [{ x: Math.min(a, c), y: Math.min(b, d), w: Math.abs(c - a), h: Math.abs(d - b) }];
  }
  const para = state.doc.paragraphs[v.p];
  if (!para || para.page !== pg.pn) return [];
  return pdfRangeRects(state.doc, para, v.s, v.e, pg.vp, pg.Util);
}

function drawPdfMarks(pg) {
  if (!pg.vp) return;
  pg.overlay.innerHTML = '';
  const doc = state.doc;
  const cur = state.verses[state.idx];
  const add = (v, cls, color) => {
    for (const r of pdfVerseRects(v, pg)) {
      const d = document.createElement('div');
      d.className = cls;
      Object.assign(d.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
      if (color) d.style.background = color;
      pg.overlay.appendChild(d);
    }
  };
  state.verses.forEach(v => {
    const c = markColor(v);
    if (c) add(v, 'mk', c);
  });
  if (cur) add(cur, 'hl');
  // 책갈피는 그 구절 왼쪽 여백에, 포스트잇은 그 높이의 오른쪽 가장자리에
  for (const e of markEntries()) {
    const v = state.verses[e.i];
    const r = pdfVerseRects(v, pg)[0];
    if (!r) continue;
    if (e.deco) {
      const d = e.deco;
      for (const rr of pdfVerseRects(v, pg)) {
        if (d.color) {
          const c = document.createElement('div');
          c.className = 'mk';
          Object.assign(c.style, { left: rr.x + 'px', top: rr.y + 'px', width: rr.w + 'px', height: rr.h + 'px', background: d.color });
          pg.overlay.appendChild(c);
        }
        if (d.line) {
          const l = document.createElement('div');
          l.className = 'dl';
          const st = { solid: 'solid', double: 'double', dotted: 'dotted', wavy: 'dashed' }[d.line] || 'solid';
          Object.assign(l.style, { left: rr.x + 'px', top: rr.y + 'px', width: rr.w + 'px', height: (rr.h + 2) + 'px',
            borderBottomStyle: st, borderBottomColor: d.lineColor, borderBottomWidth: d.line === 'double' ? '5px' : '3px' });
          pg.overlay.appendChild(l);
        }
      }
      if (d.icon) {
        const b = originalBadge(e, 'icon');
        // 책갈피도 있으면 그 아래에 쌓는다
        Object.assign(b.style, { left: Math.max(0, r.x - 22) + 'px', top: (r.y + r.h / 2 - 10 + (e.mark ? 22 : 0)) + 'px' });
        pg.overlay.appendChild(b);
      }
    }
    if (e.mark) {
      const b = originalBadge(e, 'bm');
      Object.assign(b.style, { left: Math.max(0, r.x - 22) + 'px', top: (r.y + r.h / 2 - 12) + 'px' });
      pg.overlay.appendChild(b);
    }
    if (e.note) {
      const n = originalBadge(e, 'note');
      n.style.top = Math.max(0, r.y + r.h / 2 - 9) + 'px';
      pg.overlay.appendChild(n);
    }
  }
}

// 원본 화면의 책갈피 표시·포스트잇 쪽지. 누르면 그 구절로 가서 읽기
function originalBadge(e, kind) {
  const el = document.createElement('span');
  el.dataset.goto = e.i;
  if (kind === 'bm') {
    el.className = 'obm';
    el.textContent = '🔖';
    el.title = tl('{0}번째 구절 책갈피', [e.i + 1]);
  } else if (kind === 'icon') {
    el.className = 'oicon';
    el.textContent = e.deco.icon;
  } else {
    el.className = 'onote';
    el.textContent = e.note.text;
    el.style.background = e.note.color;
    el.title = tl('포스트잇 — 누르면 이 구절로');
  }
  return el;
}

function refreshOriginalMarks() {
  if (state.doc.kind === 'pdf') {
    for (const pg of pdfPages) if (pg?.vp) drawPdfMarks(pg);
    return;
  }
  document.querySelectorAll('#origContent .s').forEach(sp => {
    const i = +sp.dataset.i;
    sp.classList.toggle('cur', i === state.idx);
    const c = markColor(state.verses[i]);
    sp.classList.toggle('marked', !!c);
    if (c) sp.style.setProperty('--mk', c + '66');
  });
  document.querySelectorAll('#origContent .obm, #origContent .onote, #origContent .oicon').forEach(el => el.remove());
  document.querySelectorAll('#origContent .s.deco').forEach(sp => { sp.classList.remove('deco'); styleDecoEl(sp, null); });
  for (const e of markEntries()) {
    const sp = document.querySelector(`#origContent .s[data-i="${e.i}"]`);
    if (!sp) continue;
    if (e.deco) {
      sp.classList.add('deco');
      styleDecoEl(sp, e.deco, true);
      if (e.deco.icon) sp.before(originalBadge(e, 'icon'));
    }
    if (e.mark) sp.before(originalBadge(e, 'bm'));
    if (e.note) sp.after(originalBadge(e, 'note'));
  }
}

function scrollOriginalToCurrent() {
  const sc = $('origScroll');
  const v = state.verses[state.idx];
  if (!v) return;
  if (state.doc.kind === 'pdf') {
    const pn = v.fig?.pdf ? v.fig.pdf.page : state.doc.paragraphs[v.p].page;
    const pg = pdfPages[pn];
    if (!pg) return;
    const finish = () => {
      const r = pdfVerseRects(v, pg)[0] || null;
      const y = pg.el.offsetTop + (r ? r.y : 0) - sc.clientHeight * 0.35;
      sc.scrollTop = Math.max(0, y);
    };
    finish();
    renderPdfPageLazy(pn).then(finish);
  } else {
    const sp = document.querySelector(`#origContent .s[data-i="${state.idx}"]`);
    if (sp) sc.scrollTop = Math.max(0, sp.offsetTop - sc.clientHeight * 0.35);
  }
}

function setOrigZoom(z) {
  settings.origZoom = Math.max(0.5, Math.min(4, z));
  saveSettings();
  if (state.doc.kind === 'pdf') {
    const sc = $('origScroll');
    const ratio = sc.scrollTop / Math.max(1, sc.scrollHeight);
    layoutPdfPages();
    sc.scrollTop = ratio * sc.scrollHeight;
    // 화면 근처 쪽들은 관찰자가 다시 그려 준다
    pdfObserver.disconnect();
    pdfPages.forEach(pg => pg && pdfObserver.observe(pg.el));
  } else {
    $('origContent').style.setProperty('--oz', settings.origZoom);
  }
  origInk.em = origEm();
  origInk.redraw();
}

$('origContent').addEventListener('click', e => {
  if (origDraw.suppress || state.drawMode) return;
  const badge = e.target.closest('[data-goto]');
  if (badge) { state.idx = +badge.dataset.goto; goReaderFromOriginal(); return; }
  if (state.doc.kind === 'pdf') {
    const pgEl = e.target.closest('.page');
    if (!pgEl) return;
    const pg = pdfPages[+pgEl.dataset.pn];
    if (!pg?.vp) return;
    const rect = pgEl.getBoundingClientRect();
    const hit = pdfHit(state.doc, pg.pn, e.clientX - rect.left, e.clientY - rect.top, pg.vp, pg.Util);
    if (hit) { state.idx = findVerse(hit.para, hit.offset); goReaderFromOriginal(); }
    return;
  }
  const sp = e.target.closest('.s');
  if (sp) { state.idx = +sp.dataset.i; goReaderFromOriginal(); }
});
$('origContent').addEventListener('dblclick', () => { if (!state.drawMode && !origDraw.suppress) closeOriginal(); });

/* ----- 원본 보기 필기 ----- */
// 글자 크기 기준: PDF 는 쪽 너비에 비례, 글 문서는 글자 크기
function origEm() {
  if (state.doc?.kind === 'pdf') return Math.max(12, pdfCssWidth() / 40);
  return 18 * settings.origZoom;
}

function visibleOrigAnchors() {
  if (state.screen !== 'original' || !state.doc) return [];
  const sr = $('origScroll').getBoundingClientRect();
  const els = state.doc.kind === 'pdf' ? $('origContent').getElementsByClassName('page') : $('origContent').getElementsByTagName('p');
  if (!els.length) return [];
  let lo = 0, hi = els.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (els[mid].getBoundingClientRect().bottom > sr.top) hi = mid; else lo = mid + 1;
  }
  const out = [];
  for (let i = Math.max(0, lo - 1); i < els.length; i++) {
    const r = els[i].getBoundingClientRect();
    if (r.top > sr.bottom) break;
    out.push({ p: els[i].dataset.pn ? 'g' + els[i].dataset.pn : 'p' + els[i].dataset.p, rect: r });
  }
  return out;
}

// 원본 + 원본 보기 필기 → PDF 파일
async function exportOrigPdf() {
  if (!state.doc) return;
  if (state.drawMode) setDrawMode(false);
  if (state.screen !== 'original') { $('inkDialog').open && $('inkDialog').close(); await openOriginal(); }
  const n = flowInkCount(state.origInk);
  busy(true, tl('PDF 만드는 중…'));
  try {
    const blob = await exportOriginalPdf({
      doc: state.doc, origInk: state.origInk, contentEl: $('origContent'), title: docTitle() || tl('한절 리더'),
      progress: t => busy(true, t),
    });
    saveFile(tl('{0} 필기.pdf', [(docTitle() || tl('문서')).replace(/[\\/:*?"<>|]/g, '_')]), blob, 'application/pdf');
    toast(n ? tl('필기 {0}곳을 넣은 PDF를 저장했습니다', [n]) : tl('필기 없이 원본만 PDF로 저장했습니다 (원본 보기에서 그린 필기가 들어갑니다)'), 3500);
  } catch (e) {
    console.error(e);
    toast(e?.message?.includes(tl('도구')) ? e.message : tl('PDF를 만들지 못했습니다'), 3500);
  } finally { busy(false); }
}

function persistOrigInk() {
  state.origInk = origInk.data;
  if (Object.keys(state.origInk).length) store.save('origInk:' + state.id, state.origInk);
  else store.remove('origInk:' + state.id);
}

// 필기 모드이거나 펜이면 바로, 손가락은 길게 누르면(길게 누르기 = 필기일 때) 그리기
$('origPdf').onclick = exportOrigPdf;
$('inkExportPdf').onclick = exportOrigPdf;
const origDraw = bindAnchoredDraw($('origScroll'), origInk, persistOrigInk, origEm);
let origRaf = 0;
$('origScroll').addEventListener('scroll', () => {
  if (lasso.sel) clearLassoSelection();
  if (!origRaf) origRaf = requestAnimationFrame(() => { origRaf = 0; origInk.redraw(); });
}, { passive: true });

function bindAnchoredDraw(el, layer, persist, em) {
  const st = { suppress: false };
  let d = null, longT = 0;
  const start = (x, y, pr) => {
    d.lasso = isLasso();
    if (d.lasso) lassoBegin(x, y);
    else { layer.em = em(); layer.begin(currentTool(), x, y, pr); }
    d.drawing = true;
  };
  el.addEventListener('pointerdown', e => {
    if (d) { if (d.drawing) { if (d.lasso) lassoCancel(); else layer.cancel(); } clearTimeout(longT); d = null; return; }   // 두 손가락 → 그리기 멈춤
    const pen = e.pointerType === 'pen';
    d = { id: e.pointerId, x0: e.clientX, y0: e.clientY, drawing: false, pen };
    if (state.drawMode || (pen && settings.penDraws)) { start(e.clientX, e.clientY, pen ? e.pressure : 0.5); return; }
    if (settings.gestures.long === 'draw') {
      clearTimeout(longT);
      longT = setTimeout(() => {
        if (!d || d.id !== e.pointerId || d.moved) return;
        setDrawMode(true);
        setTbMini(true);
        navigator.vibrate?.(15);
        start(d.x0, d.y0, 0.5);
      }, LONG_MS);
    }
  });
  el.addEventListener('pointermove', e => {
    if (!d || d.id !== e.pointerId) return;
    if (d.drawing) {
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ce of (evs.length ? evs : [e])) {
        if (d.lasso) lassoMove(ce.clientX, ce.clientY);
        else layer.move(ce.clientX, ce.clientY, d.pen ? ce.pressure : 0.5);
      }
    } else if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > MOVE_TOL) { d.moved = true; clearTimeout(longT); }
  });
  const up = e => {
    if (!d || d.id !== e.pointerId) return;
    clearTimeout(longT);
    if (d.drawing) {
      if (d.lasso) lassoEnd();
      else if (layer.end()) persist();
      st.suppress = true;
      setTimeout(() => { st.suppress = false; }, 400);
    }
    d = null;
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', e => { if (d?.drawing) { if (d.lasso) lassoCancel(); else layer.cancel(); } up(e); });
  el.addEventListener('touchmove', e => { if ((d?.drawing || state.drawMode) && e.touches.length === 1) e.preventDefault(); }, { passive: false });
  return st;
}

function goReaderFromOriginal() {
  closeOriginal();
  showVerse(state.idx, 0);
}

// 원본 화면 두 손가락 확대·축소
let oPinch = null;
const origScroll = $('origScroll');
origScroll.addEventListener('touchstart', e => {
  if (e.touches.length === 2) {
    const [a, b] = e.touches;
    oPinch = { d0: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z0: settings.origZoom, z: settings.origZoom };
  }
}, { passive: true });
origScroll.addEventListener('touchmove', e => {
  if (!oPinch || e.touches.length !== 2) return;
  e.preventDefault();
  const [a, b] = e.touches;
  const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  oPinch.z = oPinch.z0 * d / oPinch.d0;
  $('origContent').style.transformOrigin = 'top center';
  $('origContent').style.transform = `scale(${oPinch.z / oPinch.z0})`;
}, { passive: false });
origScroll.addEventListener('touchend', e => {
  if (!oPinch || e.touches.length) return;
  $('origContent').style.transform = '';
  setOrigZoom(oPinch.z);
  oPinch = null;
});

/* ================= 메뉴 ================= */

function openMenu() {
  $('menuTitle').textContent = state.name || tl('설정');
  checkUpdate(false);
  $('sFont').value = settings.fontScale;
  $('sTheme').value = settings.theme;
  syncColorInputs();
  syncPhotoInputs();
  $('sFontFamily').value = settings.font;
  $('sAlign').value = settings.align;
  $('sSeg').value = settings.seg;
  syncGestureInputs();
  $('sPen').checked = settings.penDraws;
  $('sRate').value = settings.ttsRate;
  $('sWordHL').checked = settings.ttsWordHL;
  $('sMicLang').value = settings.micLang;
  $('sMicAuto').checked = settings.micAuto;
  $('sSkipNums').checked = settings.skipPageNums;
  $('sSkipMarks').checked = settings.skipNoteMarks;
  $('sSkipNotes').checked = settings.skipNotes;
  $('sFigMode').value = settings.figMode;
  $('sMicRecord').checked = settings.micRecord;
  store.recordingStats().then(st => {
    $('mClearRec').textContent = st.count ? tl('녹음 모두 지우기 ({0}개 · {1}MB)', [st.count, (st.bytes / 1048576).toFixed(1)]) : tl('녹음 없음');
    $('mClearRec').disabled = !st.count;
  });
  fillVoiceSelects();
  $('sDictKo').checked = settings.dict.koWikt;
  $('sDictFree').checked = settings.dict.freeDict;
  $('sDictEn').checked = settings.dict.enWikt;
  $('sContext').checked = settings.context;
  $('sFnAutoHide').checked = settings.fnAutoHide;
  $('sEdgeNav').checked = settings.edgeNav;
  $('sFlowFull').checked = settings.flowFull;
  $('jumpNum').max = state.verses.length;
  $('jumpNum').value = state.idx + 1;
  $('menu').showModal();
}

/* ================= 배경 사진 ================= */

let photoURL = null;

// 고른 사진은 화면에 맞게 줄여서 기기 안(IndexedDB)에만 저장한다
async function choosePhoto(file) {
  if (!file || !file.type.startsWith('image/')) { toast(tl('사진 파일이 아닙니다')); return; }
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    // 로고처럼 투명한 부분이 있을 수 있는 PNG·WebP·GIF 는 PNG 로, 나머지는 JPEG 로
    const keepAlpha = /png|webp|gif|svg/.test(file.type);
    const blob = await new Promise(r => c.toBlob(r, keepAlpha ? 'image/png' : 'image/jpeg', 0.88));
    await store.saveAsset('bgPhoto', blob);
    setPhotoBlob(blob);
    settings.photo = true; saveSettings(); applyPhoto(); syncPhotoInputs();
    toast(tl('배경 사진을 넣었습니다'));
  } catch (err) {
    console.error(err);
    toast(tl('이 사진을 열 수 없습니다'));
  }
}

function setPhotoBlob(blob) {
  if (photoURL) URL.revokeObjectURL(photoURL);
  photoURL = blob ? URL.createObjectURL(blob) : null;
}

async function loadPhoto() {
  if (!settings.photo) return;
  try { setPhotoBlob(await store.getAsset('bgPhoto')); } catch { setPhotoBlob(null); }
  if (!photoURL) { settings.photo = false; saveSettings(); }
  applyPhoto();
}

async function removePhoto() {
  settings.photo = false; saveSettings();
  setPhotoBlob(null);
  applyPhoto(); syncPhotoInputs();
  try { await store.removeAsset('bgPhoto'); } catch {}
}

function applyPhoto() {
  const el = $('bgPhoto');
  const on = !!(settings.photo && photoURL);
  el.hidden = !on;
  document.body.classList.toggle('has-photo', on);
  if (!on) { el.style.backgroundImage = ''; return; }
  el.style.backgroundImage = `url("${photoURL}")`;
  el.style.opacity = settings.photoOpacity / 100;
  const blur = settings.photoBlur;
  el.style.filter = blur ? `blur(${blur}px)` : '';
  el.style.inset = blur ? `-${blur * 2}px` : '0';      // 흐리게 할 때 가장자리가 비치지 않게
  const fit = settings.photoFit, size = settings.photoSize + '%';
  el.style.backgroundRepeat = fit === 'tile' ? 'repeat' : 'no-repeat';
  el.style.backgroundSize = fit === 'cover' ? 'cover' : fit === 'contain' ? 'contain' : `${size} auto`;
}

function syncPhotoInputs() {
  const on = !!(settings.photo && photoURL);
  $('mPhoto').textContent = on ? tl('사진 바꾸기') : tl('사진 고르기');
  $('mPhotoDel').hidden = !on;
  $('photoOpts').hidden = !on;
  $('sPhotoOp').value = settings.photoOpacity;
  $('sPhotoBlur').value = settings.photoBlur;
  $('sPhotoFit').value = settings.photoFit;
  $('sPhotoSize').value = settings.photoSize;
  $('photoSizeRow').hidden = !['center', 'tile'].includes(settings.photoFit);
}

function setCustom(ch) {
  Object.assign(settings, ch, { theme: 'custom' });
  saveSettings(); applySettings(); syncColorInputs();
}
function syncColorInputs() {
  $('sBg').value = settings.bgColor;
  $('sFg').value = settings.fgColor;
  $('sBgLight').value = settings.bgLight || 0;
  $('sTheme').value = settings.theme;
  document.querySelectorAll('#swatches button').forEach(b =>
    b.classList.toggle('sel', settings.theme === 'custom' && b.dataset.bg === settings.bgColor && !settings.bgLight));
}

/* ================= 책갈피 · 포스트잇 · 복사 · 보내기 ================= */

const NOTE_COLORS = ['#ffe873', '#ffb3c7', '#b8f0a8', '#a8d8ff', '#ffd19a'];
let noteColor = NOTE_COLORS[0];
let marksFilter = 'all';

const curVerse = () => state.verses[state.idx];
const saveMarks = () => store.save('marks:' + state.id, state.marks);
const saveNotes = () => store.save('notes:' + state.id, state.notes);

function toggleBookmark() {
  const v = curVerse();
  if (!v) return;
  const k = verseKey(v);
  if (state.marks[k]) { delete state.marks[k]; toast(tl('책갈피를 뺐습니다')); }
  else { state.marks[k] = { time: Date.now() }; toast(tl('🔖 책갈피를 꽂았습니다')); }
  saveMarks();
  updateMarkBadges();
  applyVerseDeco();
}

function updateMarkBadges() {
  const v = curVerse();
  const k = v && verseKey(v);
  const marked = !!(k && state.marks?.[k]);
  const note = k && state.notes?.[k];
  $('bmRibbon').hidden = !marked;
  $('fnMark').classList.toggle('on', marked);
  $('fnNote').classList.toggle('on', !!note);
  const pi = $('postit');
  pi.hidden = !note;
  if (note) { pi.textContent = note.text; pi.style.background = note.color; }
}

function openNote() {
  const v = curVerse();
  if (!v) return;
  const note = state.notes[verseKey(v)];
  $('noteVerse').textContent = v.text;
  $('noteText').value = note?.text || '';
  noteColor = note?.color || noteColor;
  $('noteDel').hidden = !note;
  markNoteColor();
  $('noteDialog').showModal();
  if (!note) setTimeout(() => $('noteText').focus(), 50);
}

function markNoteColor() {
  document.querySelectorAll('#noteColors button').forEach(b => b.classList.toggle('sel', b.dataset.c === noteColor));
  $('noteText').style.background = noteColor;
  $('noteText').style.color = '#2b2410';
}

function saveNote() {
  const v = curVerse();
  const text = $('noteText').value.trim();
  const k = verseKey(v);
  if (text) { state.notes[k] = { text, color: noteColor, time: Date.now() }; toast(tl('📝 포스트잇을 붙였습니다')); }
  else if (state.notes[k]) { delete state.notes[k]; toast(tl('포스트잇을 뗐습니다')); }
  saveNotes();
  $('noteDialog').close();
  updateMarkBadges();
}

function deleteNote() {
  delete state.notes[verseKey(curVerse())];
  saveNotes();
  $('noteDialog').close();
  updateMarkBadges();
  toast(tl('포스트잇을 뗐습니다'));
}

// 저장된 열쇠("문단:시작")로 구절 번호 찾기. 구절 단위를 바꿨으면 그 자리를 품은 구절로
function verseIndexOf(key) {
  const [p, s] = key.split(':').map(Number);
  if (s >= FIG_S) return state.verses.findIndex(v => v.p === p && v.s === s);
  let best = -1;
  state.verses.forEach((v, i) => { if (!v.fig && v.p === p && v.s <= s) best = i; });
  return best;
}

function markEntries() {
  const keys = new Set([...Object.keys(state.marks || {}), ...Object.keys(state.notes || {}), ...Object.keys(state.decos || {})]);
  const out = [];
  for (const k of keys) {
    const i = verseIndexOf(k);
    if (i < 0) continue;
    out.push({ k, i, mark: !!state.marks[k], note: state.notes[k], deco: state.decos[k] });
  }
  return out.sort((a, b) => a.i - b.i);
}

function openMarks() {
  renderMarks();
  $('marksDialog').showModal();
}

function renderMarks() {
  document.querySelectorAll('.marks-filter [data-f]').forEach(b => b.classList.toggle('sel', b.dataset.f === marksFilter));
  const list = markEntries().filter(e => marksFilter === 'all' || (marksFilter === 'mark' ? e.mark : marksFilter === 'deco' ? e.deco : e.note));
  const ul = $('marksList');
  ul.innerHTML = '';
  $('marksEmpty').hidden = list.length > 0;
  for (const e of list) {
    const li = document.createElement('li');
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'go';
    const num = document.createElement('b');
    num.textContent = `${e.mark ? '🔖 ' : ''}${e.deco?.icon ? e.deco.icon + ' ' : ''}${e.i + 1}`;
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = state.verses[e.i].text;
    if (e.deco) { t.classList.add('deco'); styleDecoEl(t, e.deco); }
    go.append(num, t);
    if (e.note) {
      const n = document.createElement('span');
      n.className = 'n';
      n.textContent = e.note.text;
      n.style.background = e.note.color;
      go.appendChild(n);
    }
    go.onclick = () => { $('marksDialog').close(); if (state.screen !== 'reader') closeOriginal(); showVerse(e.i); };
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'del';
    del.textContent = '✕';
    del.title = tl('책갈피·포스트잇 지우기');
    del.onclick = () => {
      if ((e.note || e.deco) && !confirm(tl('이 구절의 책갈피·포스트잇·표시를 모두 지울까요?'))) return;
      delete state.marks[e.k]; delete state.notes[e.k]; delete state.decos[e.k];
      saveMarks(); saveNotes(); saveDecos(); renderMarks(); updateMarkBadges(); applyVerseDeco();
    };
    li.append(go, del);
    ul.appendChild(li);
  }
}

const docTitle = () => (state.name || '').replace(/\.[^.]+$/, '');
function verseQuote(v) {
  const name = docTitle();
  return name ? `“${v.text}”\n— ${name}` : v.text;
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  // 예전 브라우저용
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  return ok;
}

async function copyVerse() {
  const v = curVerse();
  if (!v) return;
  toast((await copyText(verseQuote(v))) ? tl('📋 구절을 복사했습니다') : tl('복사하지 못했습니다'));
}

async function shareVerse() {
  const v = curVerse();
  if (!v) return;
  const text = verseQuote(v);
  if (navigator.share) {
    try { await navigator.share({ text }); return; }
    catch (err) { if (err.name === 'AbortError') return; }
  }
  toast((await copyText(text))
    ? tl('이 기기는 바로 보내기가 안 되어 복사해 두었습니다. 문자나 메신저에 붙여 넣으세요')
    : tl('보내지 못했습니다'), 3000);
}

/* ---------- 모아보기 목록: 복사 · 파일로 저장 ---------- */

const COLOR_NAMES = {
  '#ffe14d': tl('노랑'), '#ff6b6b': tl('빨강'), '#4fc3f7': tl('파랑'), '#69db7c': tl('초록'), '#f783ac': tl('분홍'), '#b197fc': tl('보라'),
  '#ffe873': tl('노랑'), '#ffb3c7': tl('분홍'), '#b8f0a8': tl('연두'), '#a8d8ff': tl('하늘'), '#ffd19a': tl('주황'),
};
const lineName = l => (DECO_LINES.find(x => x[0] === l) || [l, l])[1];
const colorName = c => COLOR_NAMES[c] || c || '';

// 지금 고른 칸(모두·책갈피·포스트잇·표시)에 보이는 항목
function exportEntries() {
  return markEntries().filter(e => marksFilter === 'all' || (marksFilter === 'mark' ? e.mark : marksFilter === 'deco' ? e.deco : e.note));
}

function decoWords(d) {
  if (!d) return '';
  const w = [];
  if (d.line) w.push(`${lineName(d.line)}(${colorName(d.lineColor)})`);
  if (d.color) w.push(tl('색칠({0})', [colorName(d.color)]));
  if (d.icon) w.push(d.icon);
  return w.join(' · ');
}

function marksAsText(list) {
  const name = docTitle();
  const head = tl('{0} — 책갈피 · 포스트잇 · 표시 ({1})', [name || tl('한절 리더'), new Date().toLocaleDateString(locale)]);
  const items = list.map(e => {
    let t = `${e.mark ? '🔖 ' : ''}${e.deco?.icon ? e.deco.icon + ' ' : ''}${e.i + 1}. ${state.verses[e.i].text}`;
    if (e.deco) t += `\n   ✨ ${decoWords(e.deco)}`;
    if (e.note) t += `\n   📝 ${e.note.text.replace(/\n/g, '\n      ')}`;
    return t;
  });
  return head + '\n\n' + items.join('\n\n') + '\n';
}

function marksAsCSV(list) {
  const q = v => {
    v = String(v ?? '');
    return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const rows = [[tl('구절 번호'), tl('구절'), tl('책갈피'), tl('포스트잇'), tl('포스트잇 색'), tl('줄'), tl('줄 색'), tl('색칠'), tl('아이콘'), tl('문서')]];
  for (const e of list) {
    const d = e.deco || {};
    rows.push([e.i + 1, state.verses[e.i].text, e.mark ? 'O' : '', e.note?.text || '', e.note ? colorName(e.note.color) : '',
      d.line ? lineName(d.line) : '', d.line ? colorName(d.lineColor) : '', d.color ? colorName(d.color) : '', d.icon || '', state.name]);
  }
  return '\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n') + '\r\n';   // BOM: 엑셀에서 한글이 안 깨지게
}

function marksAsHTML(list) {
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const title = tl('{0} — 책갈피 · 포스트잇 · 표시', [docTitle() || tl('한절 리더')]);
  const items = list.map(e => {
    const d = e.deco || {};
    const st = [];
    if (d.line) st.push(`text-decoration:underline ${d.line} ${d.lineColor}`, 'text-decoration-thickness:2px', 'text-underline-offset:.25em');
    if (d.color) st.push(`background:${hex2rgba(d.color, .35)}`);
    return `<li><div class="n">${e.mark ? '🔖 ' : ''}${d.icon ? esc(d.icon) + ' ' : ''}${e.i + 1}</div>
<div class="v"><span style="${st.join(';')}">${esc(state.verses[e.i].text)}</span></div>
${e.note ? `<div class="note" style="background:${esc(e.note.color)}">📝 ${esc(e.note.text)}</div>` : ''}</li>`;
  }).join('\n');
  return `<!DOCTYPE html>
<html lang="${isEn ? 'en' : 'ko'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
body{font-family:-apple-system,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",sans-serif;max-width:46em;margin:2em auto;padding:0 1em;color:#222;line-height:1.7}
h1{font-size:1.3em}.date{color:#888;font-size:.9em}ul{list-style:none;padding:0}
li{border-bottom:1px solid #ddd;padding:.9em 0;word-break:keep-all}.n{color:#888;font-size:.85em}
.v{font-size:1.1em}.note{display:inline-block;margin-top:.5em;padding:.4em .7em;border-radius:3px 3px 3px 10px;white-space:pre-wrap;color:#2b2410;box-shadow:0 2px 6px rgba(0,0,0,.15)}
</style></head><body>
<h1>${esc(title)}</h1><p class="date">${esc(state.name)} · ${new Date().toLocaleDateString(locale)} · ${esc(tl('{0}개 · 한절 리더에서 내보냄', [list.length]))}</p>
<ul>
${items}
</ul></body></html>
`;
}

function saveFile(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function exportMarks(kind) {
  const list = exportEntries();
  if (!list.length) { toast(tl('저장할 항목이 없습니다')); return; }
  const base = tl('{0} 모아보기', [(docTitle() || tl('한절 리더')).replace(/[\\/:*?"<>|]/g, '_')]);
  if (kind === 'csv') saveFile(base + '.csv', marksAsCSV(list), 'text/csv;charset=utf-8');
  else if (kind === 'html') saveFile(base + '.html', marksAsHTML(list), 'text/html;charset=utf-8');
  else if (kind === 'json') saveFile(base + '.json', marksAsJSON(list), 'application/json');
  else saveFile(base + '.txt', marksAsText(list), 'text/plain;charset=utf-8');
  toast(tl('{0}개를 파일로 저장했습니다', [list.length]));
}

function marksAsJSON(list) {
  return JSON.stringify({
    app: 'hanjeol-marks', v: 1, doc: state.name, time: new Date().toISOString(),
    items: list.map(e => ({ key: e.k, num: e.i + 1, text: state.verses[e.i].text, mark: e.mark || undefined, note: e.note, deco: e.deco })),
  }, null, 1);
}

/* ---------- 모아보기 파일 다시 불러오기 ---------- */
// 어느 형식이든 { num, text, key?, mark, note: {text, color}, deco: {line, lineColor, color, icon} } 목록으로 바꾼 뒤
// 구절 글이 같은 것을 찾아 붙인다 (같은 글이 여러 번 나오면 번호가 가까운 쪽)

const NOTE_NAME_TO_COLOR = { 노랑: '#ffe873', 분홍: '#ffb3c7', 연두: '#b8f0a8', 하늘: '#a8d8ff', 주황: '#ffd19a' };
const DECO_NAME_TO_COLOR = { 노랑: '#ffe14d', 빨강: '#ff6b6b', 파랑: '#4fc3f7', 초록: '#69db7c', 분홍: '#f783ac', 보라: '#b197fc' };
const lineFromName = n => (DECO_LINES_KO.find(x => x[1] === n || enOf(x[1]) === n) || [null])[0];
// 색 이름은 한국어·영어 모두 알아본다
const byName = (map, n) => map[n] ?? map[Object.keys(map).find(k => enOf(k) === n)];
const normText = t => String(t || '').replace(/\s+/g, ' ').trim();

// "#rrggbb" 로. rgb()/rgba() 면 가장 가까운 표시 색
function toHexColor(css, palette) {
  if (!css) return null;
  if (/^#[0-9a-f]{6}$/i.test(css)) return css.toLowerCase();
  const m = css.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (!m) return null;
  const rgb = m.slice(1, 4).map(Number);
  let best = null, bd = Infinity;
  for (const h of palette) {
    const d = hexRgb(h).reduce((s, v, i) => s + (v - rgb[i]) ** 2, 0);
    if (d < bd) { bd = d; best = h; }
  }
  return best;
}

function decoFromWords(words) {
  const d = {};
  for (const w of words.split('·').map(x => x.trim()).filter(Boolean)) {
    const m = w.match(/^(.+?)\((.+)\)$/);
    if (m && (m[1] === '색칠' || m[1] === enOf('색칠'))) d.color = byName(DECO_NAME_TO_COLOR, m[2]) || null;
    else if (m && lineFromName(m[1])) { d.line = lineFromName(m[1]); d.lineColor = byName(DECO_NAME_TO_COLOR, m[2]) || DECO_COLORS[0]; }
    else if (!/[가-힣A-Za-z0-9]/.test(w)) d.icon = w;
  }
  return d;
}

function parseMarksFile(name, text) {
  text = text.replace(/^\ufeff/, '');
  const ext = (name.match(/\.([a-z]+)$/i)?.[1] || '').toLowerCase();
  // 백업 .json
  if (ext === 'json' || text.trimStart().startsWith('{')) {
    const data = JSON.parse(text);
    if (data.app !== 'hanjeol-marks' || !Array.isArray(data.items)) throw new Error(tl('한절 리더 모아보기 백업 파일이 아닙니다'));
    return { doc: data.doc, items: data.items };
  }
  // 웹 문서 .html
  if (ext === 'html' || ext === 'htm' || /^\s*<!doctype html/i.test(text)) {
    const dom = new DOMParser().parseFromString(text, 'text/html');
    const items = [...dom.querySelectorAll('li')].map(li => {
      const head = li.querySelector('.n')?.textContent || '';
      const num = +(head.match(/(\d+)\s*$/)?.[1] || 0);
      const icons = head.replace(/\d+\s*$/, '').replace('🔖', '').trim();
      const sp = li.querySelector('.v span');
      const st = sp?.style;
      const deco = {};
      if (st?.textDecorationStyle || /underline/.test(st?.textDecoration || '')) {
        deco.line = st.textDecorationStyle || (st.textDecoration.match(/solid|wavy|double|dotted/) || ['solid'])[0];
        deco.lineColor = toHexColor(st.textDecorationColor || (st.textDecoration.match(/(#[0-9a-f]{6}|rgba?\([^)]*\))/i) || [])[0], DECO_COLORS) || DECO_COLORS[0];
      }
      if (st?.backgroundColor || st?.background) deco.color = toHexColor(st.backgroundColor || st.background, DECO_COLORS);
      if (icons) deco.icon = icons;
      const nel = li.querySelector('.note');
      const note = nel ? { text: nel.textContent.replace(/^📝\s*/, ''), color: toHexColor(nel.style.backgroundColor || nel.style.background, NOTE_COLORS) || NOTE_COLORS[0] } : null;
      return { num, text: sp?.textContent || li.querySelector('.v')?.textContent || '', mark: head.includes('🔖'), note, deco };
    });
    return { doc: dom.querySelector('.date')?.textContent.split(' · ')[0], items };
  }
  // 표 .csv
  if (ext === 'csv' || /^구절 번호,구절,/.test(text) || text.startsWith(enOf('구절 번호') + ',' + enOf('구절') + ',')) {
    const rows = parseCSV(text);
    const h = rows.shift() || [];
    const col = n => (h.indexOf(n) >= 0 ? h.indexOf(n) : h.indexOf(enOf(n)));
    const get = (r, n) => (col(n) >= 0 ? r[col(n)] || '' : '');
    const items = rows.map(r => {
      const deco = {};
      const line = lineFromName(get(r, '줄'));
      if (line) { deco.line = line; deco.lineColor = byName(DECO_NAME_TO_COLOR, get(r, '줄 색')) || DECO_COLORS[0]; }
      if (get(r, '색칠')) deco.color = byName(DECO_NAME_TO_COLOR, get(r, '색칠')) || null;
      if (get(r, '아이콘')) deco.icon = get(r, '아이콘');
      const nt = get(r, '포스트잇');
      return { num: +get(r, '구절 번호') || 0, text: get(r, '구절'), mark: !!get(r, '책갈피').trim(),
        note: nt ? { text: nt, color: byName(NOTE_NAME_TO_COLOR, get(r, '포스트잇 색')) || NOTE_COLORS[0] } : null, deco };
    });
    return { doc: rows[0] ? get(rows[0], '문서') : '', items };
  }
  // 글 .txt
  const blocks = text.split(/\n\s*\n/);
  const items = [];
  for (const b of blocks) {
    const lines = b.split('\n');
    const m = lines[0].match(/^(🔖 )?(?:(\S+) )?(\d+)\. (.*)$/u);
    if (!m) continue;
    const it = { num: +m[3], text: m[4], mark: !!m[1], note: null, deco: {} };
    if (m[2] && !/\d/.test(m[2])) it.deco.icon = m[2];
    let noteLines = null;
    for (const l of lines.slice(1)) {
      if (l.startsWith('   ✨ ')) { Object.assign(it.deco, decoFromWords(l.slice(5))); noteLines = null; }
      else if (l.startsWith('   📝 ')) noteLines = [l.slice(6)];
      else if (noteLines && l.startsWith('      ')) noteLines.push(l.slice(6));
      else if (!noteLines) it.text += ' ' + l.trim();     // 긴 구절이 여러 줄로 바뀐 경우
      if (noteLines) it.note = { text: noteLines.join('\n'), color: NOTE_COLORS[0] };
    }
    items.push(it);
  }
  return { doc: blocks[0]?.split(' — ')[0], items };
}

function importMarks(parsed) {
  const byText = new Map();
  state.verses.forEach((v, i) => {
    const t = normText(v.text);
    if (!byText.has(t)) byText.set(t, []);
    byText.get(t).push(i);
  });
  let ok = 0, miss = 0;
  for (const it of parsed.items) {
    let i = -1;
    if (it.key) {
      const j = verseIndexOf(it.key);
      if (j >= 0 && normText(state.verses[j].text) === normText(it.text)) i = j;
    }
    if (i < 0) {
      const cands = byText.get(normText(it.text)) || [];
      if (cands.length) i = cands.reduce((a, b) => (Math.abs(b + 1 - it.num) < Math.abs(a + 1 - it.num) ? b : a));
    }
    if (i < 0) { miss++; continue; }
    const k = verseKey(state.verses[i]);
    if (it.mark) state.marks[k] = { time: Date.now() };
    if (it.note?.text) state.notes[k] = { text: it.note.text, color: it.note.color || NOTE_COLORS[0], time: Date.now() };
    const d = it.deco || {};
    if (d.line || d.color || d.icon) {
      const nd = { ...state.decos[k], ...Object.fromEntries(Object.entries(d).filter(([, v]) => v)) };
      if (nd.line && !nd.lineColor) nd.lineColor = DECO_COLORS[0];
      if (!nd.line) delete nd.lineColor;
      state.decos[k] = nd;
    }
    ok++;
  }
  saveMarks(); saveNotes(); saveDecos();
  renderMarks(); updateMarkBadges(); applyVerseDeco();
  if (!ok && miss) toast(tl('이 문서에서 맞는 구절을 하나도 찾지 못했습니다. 다른 문서의 목록인지 확인해 주세요'), 4000);
  else toast(tl('{0}개를 불러왔습니다{1}', [ok, miss ? tl(' ({0}개는 이 문서에서 찾지 못함)', [miss]) : '']), 3500);
}

async function importMarksFile(file) {
  try {
    const parsed = parseMarksFile(file.name, await file.text());
    if (!parsed.items.length) { toast(tl('불러올 항목이 없는 파일입니다')); return; }
    importMarks(parsed);
  } catch (err) {
    console.error(err);
    toast(err.message?.includes(tl('한절')) ? err.message : tl('이 파일을 읽을 수 없습니다'), 3000);
  }
}

function copyMarksList() {
  const list = exportEntries();
  if (!list.length) { toast(tl('목록이 비어 있습니다')); return; }
  copyText(marksAsText(list)).then(ok => toast(ok ? tl('목록을 복사했습니다') : tl('복사하지 못했습니다')));
}

function bindMarks() {
  $('fnMark').onclick = toggleBookmark;
  $('fnNote').onclick = openNote;
  $('fnDeco').onclick = openDeco;
  $('verseIcon').onclick = openDeco;
  bindDeco();
  $('fnList').onclick = openMarks;
  $('fnShare').onclick = shareVerse;
  $('postit').onclick = openNote;
  const fromMenu = fn => () => { $('menu').close(); fn(); };
  $('mMarks').onclick = fromMenu(openMarks);
  $('mShare').onclick = fromMenu(shareVerse);
  for (const c of NOTE_COLORS) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.c = c; b.style.background = c; b.setAttribute('aria-label', tl('포스트잇 색'));
    b.onclick = () => { noteColor = c; markNoteColor(); };
    $('noteColors').appendChild(b);
  }
  $('noteSave').onclick = saveNote;
  $('noteDel').onclick = deleteNote;
  document.querySelectorAll('.marks-filter [data-f]').forEach(b => { b.onclick = () => { marksFilter = b.dataset.f; renderMarks(); }; });
  $('marksCopy').onclick = copyMarksList;
  document.querySelectorAll('.marks-export [data-x]').forEach(b => { b.onclick = () => exportMarks(b.dataset.x); });
  $('marksImport').onclick = () => $('marksInput').click();
  $('marksInput').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importMarksFile(f); };
}

/* ---------- 줄 · 색깔 · 아이콘 표시 ---------- */

const DECO_COLORS = ['#ffe14d', '#ff6b6b', '#4fc3f7', '#69db7c', '#f783ac', '#b197fc'];
const DECO_LINES_KO = [['solid', '밑줄'], ['wavy', '물결줄'], ['double', '두 줄'], ['dotted', '점선']];
const DECO_LINES = DECO_LINES_KO.map(([v, n]) => [v, tl(n)]);
const DECO_ICONS = ['⭐', '❗', '❓', '❤️', '👍', '💡', '📌', '✅', '🔥', '🙏', '😊', '🤔'];
const saveDecos = () => store.save('decos:' + state.id, state.decos);
const hex2rgba = (h, a) => `rgba(${[1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)).join(',')},${a})`;

// 줄·색칠을 요소에 입힌다 (모아보기 목록, 원본 화면의 문장)
function styleDecoEl(el, d, bg = true) {
  el.style.textDecorationLine = d?.line ? 'underline' : '';
  el.style.textDecorationStyle = d?.line || '';
  el.style.textDecorationColor = d?.line ? d.lineColor : '';
  el.style.textDecorationThickness = d?.line ? (d.line === 'double' ? '1px' : '2px') : '';
  el.style.textUnderlineOffset = d?.line ? '.25em' : '';
  el.style.backgroundColor = bg && d?.color ? hex2rgba(d.color, .35) : '';
}

// 읽기 화면: 줄은 구절 글자에, 색칠은 글자 아래 층(#decoHL)에, 아이콘은 왼쪽 위
function applyVerseDeco() {
  const el = $('verse');
  const v = curVerse();
  const d = v && state.decos?.[verseKey(v)];
  styleDecoEl(el, d, false);
  if (d?.line) el.style.textDecorationThickness = d.line === 'double' ? '.05em' : '.08em';
  if (d?.line) el.style.textUnderlineOffset = '.3em';
  drawDecoHL();
  const ic = $('verseIcon');
  ic.hidden = !d?.icon;
  ic.textContent = d?.icon || '';
  ic.style.left = state.marks?.[v && verseKey(v)] ? '52px' : '12px';
  $('fnDeco').classList.toggle('on', !!d);
}

function drawDecoHL() {
  const box = $('decoHL');
  box.innerHTML = '';
  const v = curVerse();
  const d = v && state.decos?.[verseKey(v)];
  if (!d?.color || state.screen !== 'reader') return;
  const r = document.createRange();
  r.selectNodeContents($('verse'));
  const o = $('stage').getBoundingClientRect();
  for (const q of r.getClientRects()) {
    if (q.width < 1) continue;
    const el = document.createElement('div');
    Object.assign(el.style, { left: (q.left - o.left - 2) + 'px', top: (q.top - o.top) + 'px',
      width: (q.width + 4) + 'px', height: q.height + 'px', background: hex2rgba(d.color, .35) });
    box.appendChild(el);
  }
}

function curDeco() { return state.decos[verseKey(curVerse())] || {}; }

function setDeco(ch) {
  const k = verseKey(curVerse());
  const d = { lineColor: DECO_COLORS[0], ...state.decos[k], ...ch };
  if (!d.line && !d.color && !d.icon) delete state.decos[k];
  else state.decos[k] = d;
  saveDecos();
  applyVerseDeco();
  markDecoButtons();
}

function openDeco() {
  const v = curVerse();
  if (!v) return;
  $('decoVerse').textContent = v.text;
  markDecoButtons();
  $('decoDialog').showModal();
}

function markDecoButtons() {
  const d = curDeco();
  const lc = d.lineColor || DECO_COLORS[0];
  document.querySelectorAll('#decoLines button').forEach(b => {
    b.classList.toggle('sel', (b.dataset.v || null) === (d.line || null));
    if (b.dataset.v) b.style.textDecorationColor = lc;
  });
  document.querySelectorAll('#decoLineColors button').forEach(b => b.classList.toggle('sel', b.dataset.v === lc));
  document.querySelectorAll('#decoColors button').forEach(b => b.classList.toggle('sel', (b.dataset.v || null) === (d.color || null)));
  document.querySelectorAll('#decoIcons button').forEach(b => b.classList.toggle('sel', (b.dataset.v || null) === (d.icon || null)));
  const pv = $('decoVerse');
  styleDecoEl(pv, state.decos[verseKey(curVerse())] || null);
}

function bindDeco() {
  const mk = (box, value, label, onPick, cls) => {
    const b = document.createElement('button');
    b.type = 'button';
    if (value) b.dataset.v = value;
    if (cls) b.className = cls;
    b.textContent = label;
    b.onclick = () => onPick(value || null);
    $(box).appendChild(b);
    return b;
  };
  mk('decoLines', null, tl('없음'), v => setDeco({ line: v }), 'none');
  for (const [st, label] of DECO_LINES) {
    const b = mk('decoLines', st, label, v => setDeco({ line: v }));
    b.style.textDecorationLine = 'underline';
    b.style.textDecorationStyle = st;
  }
  for (const c of DECO_COLORS) {
    mk('decoLineColors', c, '', v => setDeco({ lineColor: v, line: curDeco().line || 'solid' })).style.background = c;
  }
  mk('decoColors', null, '✕', v => setDeco({ color: v }), 'none');
  for (const c of DECO_COLORS) mk('decoColors', c, '', v => setDeco({ color: v })).style.background = hex2rgba(c, .55);
  mk('decoIcons', null, tl('없음'), v => setDeco({ icon: v }), 'none');
  for (const ic of DECO_ICONS) mk('decoIcons', ic, ic, v => setDeco({ icon: v }));
  $('decoDone').onclick = () => $('decoDialog').close();
  $('decoClear').onclick = () => { setDeco({ line: null, color: null, icon: null }); toast(tl('표시를 지웠습니다')); };
}

function syncGestureInputs() {
  for (const [key] of GESTURES) $('g-' + key).value = settings.gestures[key];
}

function bindMenu() {
  $('menuBtn').onclick = () => showFnBar(!state.fnbar);
  $('sFont').oninput = e => setFontScale(+e.target.value);
  $('sTheme').onchange = e => {
    const v = e.target.value;
    if (v !== 'custom') {
      // 정해진 배경을 고르면 그 색을 '직접 고르기'의 출발점으로도 쓴다
      const sw = SWATCHES[['black', 'gray', 'navy', 'sepia'].indexOf(v)];
      if (sw) { settings.bgColor = sw[0]; settings.fgColor = sw[1]; settings.bgLight = 0; }
    }
    settings.theme = v; saveSettings(); applySettings(); syncColorInputs();
  };
  const sw = $('swatches');
  for (const [bg, fg, name] of SWATCHES) {
    const b = document.createElement('button');
    b.type = 'button'; b.title = name; b.setAttribute('aria-label', name);
    b.style.background = bg; b.style.color = fg; b.textContent = tl('가');
    b.dataset.bg = bg;
    b.onclick = () => { setCustom({ bgColor: bg, fgColor: fg, bgLight: 0 }); };
    sw.appendChild(b);
  }
  $('sBg').oninput = e => setCustom({ bgColor: e.target.value, bgLight: 0 });
  $('sFg').oninput = e => setCustom({ fgColor: e.target.value });
  $('sBgLight').oninput = e => setCustom({ bgLight: +e.target.value });
  $('mPhoto').onclick = () => $('photoInput').click();
  $('photoInput').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) choosePhoto(f); };
  $('mPhotoDel').onclick = removePhoto;
  const photoSetting = (id, key, conv = Number) => {
    $(id).oninput = $(id).onchange = e => { settings[key] = conv(e.target.value); saveSettings(); applyPhoto(); syncPhotoInputs(); };
  };
  photoSetting('sPhotoOp', 'photoOpacity');
  photoSetting('sPhotoBlur', 'photoBlur');
  photoSetting('sPhotoFit', 'photoFit', String);
  photoSetting('sPhotoSize', 'photoSize');
  $('sFontFamily').onchange = e => { settings.font = e.target.value; saveSettings(); applySettings(); syncInkFrame(); };
  $('sAlign').onchange = e => { settings.align = e.target.value; saveSettings(); applySettings(); syncInkFrame(); };
  const gbox = $('gestureBox');
  for (const [key, label] of GESTURES) {
    const lab = document.createElement('label');
    lab.textContent = label + ' ';
    const sel = document.createElement('select');
    sel.id = 'g-' + key;
    for (const [id, [text]] of Object.entries(ACTIONS)) {
      if (key === 'long' && id === 'draw') { sel.add(new Option(tl('필기 (바로 칠하기)'), id)); continue; }
      sel.add(new Option(text, id));
    }
    sel.onchange = () => { settings.gestures[key] = sel.value; saveSettings(); };
    lab.appendChild(sel);
    gbox.insertBefore(lab, $('gestureReset').parentNode);
  }
  $('gestureReset').onclick = () => {
    settings.gestures = { ...DEFAULTS.gestures }; saveSettings(); syncGestureInputs();
    toast(tl('손가락 동작을 처음 설정으로 되돌렸습니다'));
  };
  $('sPen').onchange = e => { settings.penDraws = e.target.checked; saveSettings(); };
  $('sRate').oninput = e => { settings.ttsRate = +e.target.value; saveSettings(); updateSpeechBar(); };
  $('sRate').onchange = () => { if (speech.mode === 'tts' && !speech.paused) speakCurrent(); };
  $('sVoiceKo').onchange = e => { settings.voice.ko = e.target.value; saveSettings(); };
  $('sVoiceEn').onchange = e => { settings.voice.en = e.target.value; saveSettings(); };
  $('sWordHL').onchange = e => { settings.ttsWordHL = e.target.checked; saveSettings(); if (!e.target.checked && speech.hl?.cls === 'tts') setSpeechHL(0, 0); };
  $('sMicLang').onchange = e => { settings.micLang = e.target.value; saveSettings(); speech.listener?.setLang(micLang()); };
  $('sMicAuto').onchange = e => { settings.micAuto = e.target.checked; saveSettings(); };
  $('sMicRecord').onchange = e => { settings.micRecord = e.target.checked; saveSettings(); };
  $('mClearRec').onclick = async () => {
    if (!confirm(tl('모든 문서의 녹음을 지울까요?'))) return;
    stopPlayback();
    await store.clearRecordings();
    rec.keys = new Set();
    updateMyVoiceChip();
    if (speech.mode === 'rec') loadRecInfo();
    $('mClearRec').textContent = tl('녹음 없음');
    $('mClearRec').disabled = true;
    toast(tl('녹음을 모두 지웠습니다'));
  };
  for (const [id, k] of [['sDictKo', 'koWikt'], ['sDictFree', 'freeDict'], ['sDictEn', 'enWikt']]) {
    $(id).onchange = e => { settings.dict[k] = e.target.checked; saveSettings(); };
  }
  $('sFlowFull').onchange = e => { settings.flowFull = e.target.checked; saveSettings(); };
  $('sEdgeNav').onchange = e => { settings.edgeNav = e.target.checked; saveSettings(); };
  $('sFnAutoHide').onchange = e => { settings.fnAutoHide = e.target.checked; saveSettings(); };
  $('sContext').onchange = e => { settings.context = e.target.checked; saveSettings(); renderContext(); syncInkFrame(); };
  // 구절 나누는 방식이 바뀌면 다시 나누고 읽던 자리 유지
  const resegmentKeep = () => {
    if (!state.doc) return;
    const v = state.verses[state.idx];
    resegment();
    origBuiltFor = null;
    showVerse(v ? findVerse(v.p, v.s) : 0);
  };
  $('sSeg').onchange = e => { settings.seg = e.target.value; saveSettings(); resegmentKeep(); };
  $('sSkipNums').onchange = e => { settings.skipPageNums = e.target.checked; saveSettings(); resegmentKeep(); };
  $('sSkipMarks').onchange = e => { settings.skipNoteMarks = e.target.checked; saveSettings(); resegmentKeep(); };
  $('sSkipNotes').onchange = e => { settings.skipNotes = e.target.checked; saveSettings(); resegmentKeep(); };
  $('sFigMode').onchange = e => { settings.figMode = e.target.value; saveSettings(); resegmentKeep(); };
  $('jumpBtn').onclick = () => { showVerse((+$('jumpNum').value || 1) - 1); $('menu').close(); };
  $('mOpen').onclick = () => { $('menu').close(); $('fileInput').click(); };
  $('mHome').onclick = () => { $('menu').close(); goHome(); };
  $('mOriginal').onclick = () => { $('menu').close(); openOriginal(); };
  $('mInkFile').onclick = () => { $('menu').close(); openInkFile(); };
}

/* ================= 필기 파일: 내보내기 · 불러오기 ================= */
// 파일 형식: { app: 'hanjeol-reader', type: 'ink', version: 2,
//   docs: [{ id, name, ink: { "p:s": [획...] }, texts: { "p:s": 구절 글 } }] }
// version 1 (예전 '필기 내보내기'): { app, version: 1, name, id, ink }

function openInkFile() {
  const n = Object.values(state.ink || {}).filter(a => a?.length).length;
  const others = allInkDocIds().filter(id => id !== state.id).length;
  const fn = flowInkCount();
  $('inkSummary').textContent = tl('이 문서: 필기한 구절 {0}개', [n]) + (fn ? tl(' · 화면가득 보기 필기 문단 {0}개', [fn]) : '') + (flowInkCount(state.origInk) ? tl(' · 원본 보기 필기 {0}곳', [flowInkCount(state.origInk)]) : '') + (others ? tl(' · 다른 문서 {0}개에도 필기가 있습니다', [others]) : '');
  $('inkDialog').showModal();
}

function allInkDocIds() {
  const ids = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    const m = k?.match(/^hanjeol:(ink|flowInk|origInk):(.+)$/);
    if (!m) continue;
    const ink = store.load(m[1] + ':' + m[2], {});
    if (Object.values(ink).some(a => a?.length)) ids.push(m[2]);
  }
  return [...new Set(ids)];
}

function inkDocEntry() {
  const texts = {};
  for (const [k, strokes] of Object.entries(state.ink)) {
    if (!strokes?.length) continue;
    const i = verseIndexOf(k);
    if (i >= 0) texts[k] = state.verses[i].text;
  }
  const flow = Object.keys(state.flowInk || {}).length ? state.flowInk : undefined;
  const orig = Object.keys(state.origInk || {}).length ? state.origInk : undefined;
  return { id: state.id, name: state.name, ink: state.ink, texts, flow, orig };
}

function inkFileName(base) {
  return tl('{0} 필기.json', [base.replace(/[\\/:*?"<>|]/g, '_')]);
}

function flowInkCount(fi = state.flowInk) { return Object.values(fi || {}).filter(a => a?.length).length; }

function exportInkDoc() {
  const n = Object.values(state.ink).filter(a => a?.length).length + flowInkCount() + flowInkCount(state.origInk);
  if (!n) { toast(tl('이 문서에는 아직 필기가 없습니다')); return; }
  const data = { app: 'hanjeol-reader', type: 'ink', version: 2, time: new Date().toISOString(), docs: [inkDocEntry()] };
  saveFile(inkFileName(docTitle() || tl('문서')), JSON.stringify(data), 'application/json');
  toast(tl('필기한 구절 {0}개를 파일로 저장했습니다', [n]));
}

async function exportInkAll() {
  const recent = await store.listRecent().catch(() => []);
  const names = Object.fromEntries(recent.map(r => [r.id, r.name]));
  const docs = allInkDocIds().map(id => (id === state.id ? inkDocEntry() : { id, name: names[id] || '', ink: store.load('ink:' + id, {}), flow: store.load('flowInk:' + id, undefined), orig: store.load('origInk:' + id, undefined) }));
  if (!docs.length) { toast(tl('저장할 필기가 없습니다')); return; }
  const data = { app: 'hanjeol-reader', type: 'ink', version: 2, time: new Date().toISOString(), docs };
  saveFile(inkFileName(tl('모든 문서 {0}', [new Date().toISOString().slice(0, 10)])), JSON.stringify(data), 'application/json');
  toast(tl('문서 {0}개의 필기를 파일로 저장했습니다', [docs.length]));
}

// 같은 획이 두 번 들어가지 않게 합친다
function mergeStrokes(a = [], b = []) {
  const seen = new Set(a.map(s => JSON.stringify(s)));
  return [...a, ...b.filter(s => !seen.has(JSON.stringify(s)))];
}

// 파일의 한 문서 필기를 지금 문서의 구절 자리로 옮긴다 (구절 글이 같으면 그 자리, 아니면 열쇠 그대로)
function placeInkInCurrent(doc) {
  const byText = new Map();
  state.verses.forEach((v, i) => { const t = normText(v.text); if (!byText.has(t)) byText.set(t, i); });
  let placed = 0, missed = 0;
  for (const [k, strokes] of Object.entries(doc.ink || {})) {
    if (!strokes?.length) continue;
    let key = null;
    const text = doc.texts?.[k];
    const j = verseIndexOf(k);
    if (text) {
      if (j >= 0 && normText(state.verses[j].text) === normText(text)) key = verseKey(state.verses[j]);
      else if (byText.has(normText(text))) key = verseKey(state.verses[byText.get(normText(text))]);
    } else if (j >= 0 && verseKey(state.verses[j]) === k) key = k;
    if (!key) { missed++; continue; }
    state.ink[key] = mergeStrokes(state.ink[key], strokes);
    placed++;
  }
  return { placed, missed };
}

async function importInkFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast(tl('한절 리더 필기 파일이 아닙니다')); return; }
  if (data?.app !== 'hanjeol-reader' || (data.type && data.type !== 'ink')) { toast(tl('한절 리더 필기 파일이 아닙니다')); return; }
  const docs = Array.isArray(data.docs) ? data.docs : (data.ink && typeof data.ink === 'object' ? [{ id: data.id, name: data.name, ink: data.ink }] : []);
  if (!docs.length) { toast(tl('필기가 들어 있지 않은 파일입니다')); return; }
  // 지금 문서에 붙일 것: 같은 문서(id)가 있으면 그것, 파일에 문서가 하나뿐이면 그것
  const mine = docs.find(d => d.id === state.id) || (docs.length === 1 ? docs[0] : null);
  let msg = [];
  if (mine && state.doc) {
    const r = placeInkInCurrent(mine);
    store.save('ink:' + state.id, state.ink);
    // 화면가득 보기 필기는 문단 번호로 (같은 문서일 때만)
    if (mine.flow && (mine.id === state.id || !mine.id)) {
      for (const [p, strokes] of Object.entries(mine.flow)) if (strokes?.length) state.flowInk[p] = mergeStrokes(state.flowInk[p], strokes);
      flowInk.data = state.flowInk;
      persistFlowInk();
      if (state.flow) flowInk.redraw();
      r.placed += flowInkCount(mine.flow);
    }
    if (mine.orig && (mine.id === state.id || !mine.id)) {
      for (const [p, strokes] of Object.entries(mine.orig)) if (strokes?.length) state.origInk[p] = mergeStrokes(state.origInk[p], strokes);
      origInk.data = state.origInk;
      persistOrigInk();
      r.placed += flowInkCount(mine.orig);
    }
    msg.push(tl('이 문서에 필기한 구절 {0}개를 붙였습니다', [r.placed]) + (r.missed ? tl(' ({0}개는 맞는 구절을 찾지 못함)', [r.missed]) : ''));
  }
  // 나머지 문서는 그 문서를 열면 보이도록 저장만
  let others = 0;
  for (const d of docs) {
    if (d === mine || !d.id || (!d.ink && !d.flow && !d.orig)) continue;
    for (const [kind, src] of [['ink', d.ink], ['flowInk', d.flow], ['origInk', d.orig]]) {
      if (!src) continue;
      const cur = store.load(kind + ':' + d.id, {});
      for (const [k, strokes] of Object.entries(src)) if (strokes?.length) cur[k] = mergeStrokes(cur[k], strokes);
      store.save(kind + ':' + d.id, cur);
    }
    others++;
  }
  if (others) msg.push(tl('다른 문서 {0}개의 필기도 받아 두었습니다 (그 문서를 열면 보입니다)', [others]));
  showVerse(state.idx);
  openInkFile();
  toast(msg.join(' · ') || tl('붙일 필기가 없습니다'), 4000);
}

function bindInkFile() {
  $('tbFile').onclick = openInkFile;
  $('inkExportDoc').onclick = exportInkDoc;
  $('inkExportAll').onclick = exportInkAll;
  $('inkImport').onclick = () => $('inkInput').click();
  $('inkInput').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importInkFile(f); };
  $('mClearInk').onclick = () => {
    if (!confirm(tl('이 문서의 필기를 모두 지울까요?'))) return;
    state.ink = {}; store.remove('ink:' + state.id); ink.strokes = []; ink.redraw();
    state.flowInk = {}; flowInk.data = state.flowInk; store.remove('flowInk:' + state.id); if (state.flow) flowInk.redraw();
    state.origInk = {}; origInk.data = state.origInk; store.remove('origInk:' + state.id); if (state.screen === 'original') origInk.redraw();
    $('inkDialog').close(); toast(tl('필기를 지웠습니다'));
  };
}

/* ================= 녹음 파일: 내보내기 · 불러오기 ================= */
// 묶음(.zip): hanjeol-recordings.json + 문서 폴더/구절 소리 파일
// json: { app: 'hanjeol-reader', type: 'recordings', version: 1,
//   docs: [{ id, name, items: [{ key, num, text, file, mime, duration, time }] }] }
const REC_MANIFEST = 'hanjeol-recordings.json';
const safeName = (t, n = 40) => String(t || '').replace(/[\\/:*?"<>|\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n).replace(/[\s.]+$/, '');
const fmtSize = b => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))}KB` : `${(b / 1048576).toFixed(1)}MB`);

async function openRecFile() {
  const [mine, all] = await Promise.all([store.allRecordings(state.id).catch(() => []), store.allRecordings().catch(() => [])]);
  const others = new Set(all.filter(r => r.docId !== state.id).map(r => r.docId)).size;
  const bytes = all.reduce((n, r) => n + (r.blob?.size || 0), 0);
  $('recSummary').textContent = tl('이 문서: 녹음한 구절 {0}개', [mine.length]) + (others ? tl(' · 다른 문서 {0}개에도 녹음이 있습니다', [others]) : '') + (all.length ? tl(' (모두 {0})', [fmtSize(bytes)]) : '');
  $('recExportDoc').disabled = !mine.length;
  $('recExportAll').disabled = !all.length;
  if (!$('recDialog').open) $('recDialog').showModal();
}

async function exportRecordings(onlyThis) {
  const recs = await store.allRecordings(onlyThis ? state.id : undefined).catch(() => []);
  if (!recs.length) { toast(tl('저장할 녹음이 없습니다')); return; }
  toast(tl('녹음을 묶는 중…'), 10000);
  const JSZip = await loadJSZip();
  const zip = new JSZip();
  const docs = new Map();
  const used = new Set();
  for (const r of recs.sort((a, b) => (a.idx ?? 0) - (b.idx ?? 0))) {
    if (!docs.has(r.docId)) {
      let folder = safeName((r.doc || tl('문서')).replace(/\.[^.]+$/, ''), 60) || tl('문서');
      while (used.has(folder)) folder += '_';
      used.add(folder);
      docs.set(r.docId, { id: r.docId, name: r.doc || '', folder, items: [] });
    }
    const d = docs.get(r.docId);
    // 지금 문서면 구절 번호·글을 지금 상태로
    const i = r.docId === state.id ? verseIndexOf(r.key) : -1;
    const num = i >= 0 ? i + 1 : (r.idx ?? 0) + 1;
    const text = i >= 0 ? state.verses[i].text : (r.text || '');
    let file = `${d.folder}/${String(num).padStart(4, '0')} ${safeName(text, 30)}`.trim();
    const ext = '.' + fileExt(r.mime || r.blob?.type || '');
    let f = file + ext, n = 2;
    while (zip.file(f)) f = `${file} (${n++})${ext}`;
    zip.file(f, r.blob);
    d.items.push({ key: r.key, num, text, file: f, mime: r.mime || r.blob?.type || '', duration: r.duration || 0, time: r.time || 0 });
  }
  const manifest = { app: 'hanjeol-reader', type: 'recordings', version: 1, time: new Date().toISOString(),
    docs: [...docs.values()].map(({ folder, ...d }) => d) };
  zip.file(REC_MANIFEST, JSON.stringify(manifest, null, 1));
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  const base = onlyThis ? (docTitle() || tl('문서')) : tl('모든 문서 {0}', [new Date().toISOString().slice(0, 10)]);
  saveFile(tl('{0} 녹음.zip', [safeName(base, 60)]), blob, 'application/zip');
  toast(tl('녹음 {0}개를 묶음 파일로 저장했습니다 ({1})', [recs.length, fmtSize(blob.size)]), 3000);
}

async function importRecordings(file) {
  let zip, manifest;
  try {
    const JSZip = await loadJSZip();
    zip = await JSZip.loadAsync(file);
    manifest = JSON.parse(await zip.file(REC_MANIFEST).async('string'));
    if (manifest.app !== 'hanjeol-reader' || manifest.type !== 'recordings') throw 0;
  } catch { toast(tl('한절 리더 녹음 묶음 파일이 아닙니다'), 3000); return; }
  toast(tl('녹음을 불러오는 중…'), 10000);
  stopPlayback();
  const docs = manifest.docs || [];
  const mine = docs.find(d => d.id === state.id) || (docs.length === 1 && state.doc ? docs[0] : null);
  const byText = new Map();
  state.verses.forEach((v, i) => { const t = normText(v.text); if (!byText.has(t)) byText.set(t, []); byText.get(t).push(i); });
  let placed = 0, missed = 0, others = 0, otherDocs = 0;
  for (const d of docs) {
    let any = false;
    for (const it of d.items || []) {
      const entry = zip.file(it.file);
      if (!entry) { missed++; continue; }
      let docId = d.id, key = it.key, idx = (it.num || 1) - 1, text = it.text, docName = d.name;
      if (d === mine) {
        let i = -1;
        const j = verseIndexOf(it.key);
        if (j >= 0 && (!it.text || normText(state.verses[j].text) === normText(it.text))) i = j;
        if (i < 0 && it.text) {
          const c = byText.get(normText(it.text)) || [];
          if (c.length) i = c.reduce((a, b) => (Math.abs(b + 1 - it.num) < Math.abs(a + 1 - it.num) ? b : a));
        }
        if (i < 0) { missed++; continue; }
        docId = state.id; key = verseKey(state.verses[i]); idx = i; text = state.verses[i].text; docName = state.name;
      } else if (!docId) { missed++; continue; }
      const buf = await entry.async('arraybuffer');
      const mime = it.mime || 'audio/webm';
      await store.putRecording({ docId, key, doc: docName, text, idx, blob: new Blob([buf], { type: mime }), mime, duration: it.duration || 0, time: it.time });
      if (d === mine) { rec.keys.add(key); placed++; } else { others++; any = true; }
    }
    if (any) otherDocs++;
  }
  updateMyVoiceChip();
  if (speech.mode === 'rec') loadRecInfo();
  openRecFile();
  const msg = [];
  if (mine) msg.push(tl('이 문서에 녹음 {0}개를 넣었습니다', [placed]) + (missed ? tl(' ({0}개는 맞는 구절을 찾지 못함)', [missed]) : ''));
  if (others) msg.push(tl('다른 문서 {0}개의 녹음 {1}개도 받아 두었습니다', [otherDocs, others]));
  toast(msg.join(' · ') || tl('넣을 녹음이 없습니다'), 4500);
}

// 다른 앱으로 녹음한 소리 파일을 지금 구절에
async function importOneRecording(file) {
  const v = state.verses[state.idx];
  if (!v || !state.doc) return;
  const key = verseKey(v);
  if (rec.keys.has(key) && !confirm(tl('이 구절에 있는 녹음을 이 파일로 바꿀까요?'))) return;
  const mime = file.type || ({ m4a: 'audio/mp4', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', aac: 'audio/aac' }[file.name.split('.').pop().toLowerCase()] || 'audio/webm');
  const blob = new Blob([await file.arrayBuffer()], { type: mime });
  const duration = await new Promise(res => {
    const a = new Audio();
    const url = URL.createObjectURL(blob);
    const done = ms => { URL.revokeObjectURL(url); res(ms); };
    a.onloadedmetadata = () => done(isFinite(a.duration) ? Math.round(a.duration * 1000) : 0);
    a.onerror = () => done(-1);
    setTimeout(() => done(0), 3000);
    a.src = url;
  });
  if (duration < 0) { toast(tl('이 기기에서 재생할 수 없는 소리 파일입니다'), 3000); return; }
  stopPlayback();
  await store.putRecording({ docId: state.id, key, doc: state.name, text: v.text, idx: state.idx, blob, mime, duration });
  rec.keys.add(key);
  updateMyVoiceChip();
  if (speech.mode === 'rec') loadRecInfo();
  openRecFile();
  toast(tl('구절 {0}에 녹음을 넣었습니다', [state.idx + 1]));
}

function bindRecFile() {
  $('sbFiles').onclick = openRecFile;
  $('mRecFile').onclick = () => { $('menu').close(); openRecFile(); };
  $('recExportDoc').onclick = () => exportRecordings(true);
  $('recExportAll').onclick = () => exportRecordings(false);
  $('recImport').onclick = () => $('recZipInput').click();
  $('recImportOne').onclick = () => $('recOneInput').click();
  $('recZipInput').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importRecordings(f); };
  $('recOneInput').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importOneRecording(f); };
}

/* ================= 화면가득 보기 ================= */
// 한 구절씩이 아니라 문서 전체를 화면 가득 이어서 보여 주고, 위아래로 밀어 읽는다.
// 톡 = 그 구절 고르기, 톡톡 = 그 구절부터 한절 보기. 나올 때는 맨 위에 보이던 구절로 돌아간다.
let flowFor = null, flowFS = false, flowRaf = 0, flowTap = null;

function flowFontPx() { return Math.round(18 * settings.flowScale); }

function buildFlow() {
  const box = $('flowText');
  box.textContent = '';
  const frag = document.createDocumentFragment();
  let para = null, lastP = null;
  state.verses.forEach((v, i) => {
    if (v.fig) {
      // 그림·표는 문단 사이에 한 장으로
      const d = document.createElement('div');
      d.className = 'fv fig';
      d.dataset.i = i;
      d.appendChild(figureCard(v.fig, v.text));
      const k = verseKey(v);
      if (state.marks?.[k]) d.classList.add('bm');
      frag.appendChild(d);
      lastP = null;
      return;
    }
    if (v.p !== lastP) { para = document.createElement('p'); para.dataset.p = v.p; frag.appendChild(para); lastP = v.p; }
    else para.appendChild(document.createTextNode(' '));
    const sp = document.createElement('span');
    sp.className = 'fv';
    sp.dataset.i = i;
    sp.textContent = v.text;
    const k = verseKey(v), d = state.decos?.[k];
    if (d) styleDecoEl(sp, d);
    if (state.marks?.[k]) sp.classList.add('bm');
    if (state.notes?.[k]) { sp.classList.add('nt'); sp.title = state.notes[k].text; }
    if (d?.icon) sp.dataset.icon = d.icon;
    if (state.ink?.[k]?.length) sp.classList.add('ik');
    para.appendChild(sp);
  });
  box.appendChild(frag);
  flowFor = state.verses;
}

function flowSpan(i) { return $('flowText').querySelector(`.fv[data-i="${i}"]`); }

function markFlowCur(i) {
  $('flowText').querySelector('.fv.cur')?.classList.remove('cur');
  flowSpan(i)?.classList.add('cur');
}

// 화면 위쪽에 보이는 구절 번호: 구절들은 위에서 아래로 놓이므로, 아랫변이 기준선을 넘는 첫 구절을 반으로 나눠 찾기
function flowTopIndex() {
  const spans = $('flowText').children.length ? $('flowText').getElementsByClassName('fv') : [];
  if (!spans.length) return state.idx;
  const line = $('flow').getBoundingClientRect().top + 40;
  let lo = 0, hi = spans.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].getBoundingClientRect().bottom > line) hi = mid; else lo = mid + 1;
  }
  return +spans[lo].dataset.i;
}

function syncFlowCount() {
  flowRaf = 0;
  flowInk.redraw();
  const i = flowTopIndex();
  state.flowIdx = i;
  const n = state.verses.length;
  $('count').textContent = `${i + 1} / ${n}`;
  $('bar').style.width = `${n ? ((i + 1) / n) * 100 : 0}%`;
}

// 화면에 보이는 문단들 (반으로 나눠 첫 문단을 찾고 화면 아래까지)
function visibleFlowParas() {
  const ps = $('flowText').children;
  if (!ps.length || $('flow').hidden) return [];
  const fr = $('flow').getBoundingClientRect();
  let lo = 0, hi = ps.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ps[mid].getBoundingClientRect().bottom > fr.top) hi = mid; else lo = mid + 1;
  }
  const out = [];
  for (let i = Math.max(0, lo - 1); i < ps.length; i++) {
    const r = ps[i].getBoundingClientRect();
    if (r.top > fr.bottom) break;
    out.push({ p: +ps[i].dataset.p, rect: r });
  }
  return out;
}

function persistFlowInk() {
  state.flowInk = flowInk.data;
  if (Object.keys(state.flowInk).length) store.save('flowInk:' + state.id, state.flowInk);
  else store.remove('flowInk:' + state.id);
}

function setFlowScale(s) {
  const keep = state.flow ? flowTopIndex() : null;
  settings.flowScale = Math.max(0.6, Math.min(2.5, s));
  saveSettings();
  $('flowText').style.fontSize = flowFontPx() + 'px';
  flowInk.em = flowFontPx();
  if (keep != null) flowSpan(keep)?.scrollIntoView({ block: 'start' });
  toast(tl('글자 {0}%', [Math.round(settings.flowScale * 100)]), 900);
}

function setFlow(on) {
  if (on === !!state.flow || (on && !state.verses.length)) return;
  clearLassoSelection();
  if (on) {
    if (speech.mode) stopSpeech();
    setDrawMode(false); setDictMode(false); closeDict();
    state.flow = true;
    buildFlow();   // 책갈피·표시가 바뀌었을 수 있으니 열 때마다 새로
    $('flowText').style.fontSize = flowFontPx() + 'px';
    $('flow').hidden = false;
    $('flowExit').hidden = false;
    $('flowUnder').hidden = $('flowOver').hidden = false;
    flowInk.data = state.flowInk;
    flowInk.fhist = [];
    flowInk.setFrame(null, flowFontPx());
    flowInk.resize();
    document.body.classList.add('flow-on');
    markFlowCur(state.idx);
    state.flowPick = state.idx;
    flowSpan(state.idx)?.scrollIntoView({ block: 'start' });
    $('flow').scrollTop -= 60;
    $('flow').focus({ preventScroll: true });
    syncFlowCount();
    if (settings.flowFull && document.fullscreenEnabled && !document.fullscreenElement) {
      document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(() => { flowFS = true; }).catch(() => {});
    }
  } else {
    // 고른(톡 한) 구절이 화면에 보이면 그 구절로, 아니면 맨 위에 보이던 구절로
    const pick = state.flowPick != null && flowSpan(state.flowPick);
    const pr = pick && pick.getBoundingClientRect();
    const i = pr && pr.bottom > 0 && pr.top < innerHeight ? state.flowPick : (state.flowIdx ?? state.idx);
    state.flowPick = null;
    if (state.drawMode) setDrawMode(false);
    state.flow = false;
    $('flow').hidden = true;
    $('flowUnder').hidden = $('flowOver').hidden = true;
    $('flowExit').hidden = true;
    document.body.classList.remove('flow-on');
    if (flowFS && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    flowFS = false;
    state.flowIdx = null;
    if (state.screen === 'reader') showVerse(i);
  }
  $('fnFlow').classList.toggle('on', !!state.flow);
}

function bindFlow() {
  const f = $('flow');
  f.addEventListener('scroll', () => {
    if (lasso.sel) clearLassoSelection();
    if (!flowRaf) flowRaf = requestAnimationFrame(syncFlowCount);
  }, { passive: true });
  f.addEventListener('click', e => {
    const sp = e.target.closest('.fv');
    if (!sp) return;
    const i = +sp.dataset.i, now = performance.now();
    if (flowTap && flowTap.i === i && now - flowTap.t < DOUBLE_MS + 100) {
      // 톡톡 → 그 구절부터 한절 보기
      flowTap = null;
      state.flowPick = i;
      setFlow(false);
      return;
    }
    flowTap = { i, t: now };
    state.flowPick = i;
    markFlowCur(i);
    state.idx = i;
    store.save('pos:' + state.id, { p: state.verses[i].p, s: state.verses[i].s, i, n: state.verses.length });
  });
  // 필기: 필기 모드이거나 펜이면 바로, 손가락은 길게 누르면 (길게 누르기 = 필기일 때)
  let fd = null, fLong = 0, suppressClick = false;
  const startDraw = (x, y, pr) => {
    fd.lasso = isLasso();
    if (fd.lasso) lassoBegin(x, y);
    else { flowInk.em = flowFontPx(); flowInk.begin(currentTool(), x, y, pr); }
    fd.drawing = true;
  };
  f.addEventListener('pointerdown', e => {
    if (fd) return;
    const pen = e.pointerType === 'pen';
    fd = { id: e.pointerId, x0: e.clientX, y0: e.clientY, drawing: false, pen };
    if (state.drawMode || (pen && settings.penDraws)) {
      f.setPointerCapture?.(e.pointerId);
      startDraw(e.clientX, e.clientY, pen ? e.pressure : 0.5);
      return;
    }
    if (settings.gestures.long === 'draw') {
      clearTimeout(fLong);
      fLong = setTimeout(() => {
        if (!fd || fd.id !== e.pointerId || fd.moved) return;
        setDrawMode(true);
        setTbMini(true);
        navigator.vibrate?.(15);
        startDraw(fd.x0, fd.y0, 0.5);
      }, LONG_MS);
    }
  });
  f.addEventListener('pointermove', e => {
    if (!fd || fd.id !== e.pointerId) return;
    if (fd.drawing) {
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ce of (evs.length ? evs : [e])) {
        if (fd.lasso) lassoMove(ce.clientX, ce.clientY);
        else flowInk.move(ce.clientX, ce.clientY, fd.pen ? ce.pressure : 0.5);
      }
    } else if (Math.hypot(e.clientX - fd.x0, e.clientY - fd.y0) > MOVE_TOL) { fd.moved = true; clearTimeout(fLong); }
  });
  const up = e => {
    if (!fd || fd.id !== e.pointerId) return;
    clearTimeout(fLong);
    if (fd.drawing) {
      if (fd.lasso) lassoEnd();
      else if (flowInk.end()) persistFlowInk();
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 400);
    }
    fd = null;
  };
  f.addEventListener('pointerup', up);
  f.addEventListener('pointercancel', e => { if (fd?.drawing) { if (fd.lasso) lassoCancel(); else flowInk.cancel(); } up(e); });
  // 그리는 동안은 화면이 밀리지 않게
  f.addEventListener('touchmove', e => { if (fd?.drawing || state.drawMode) e.preventDefault(); }, { passive: false });
  f.addEventListener('click', e => { if (suppressClick || state.drawMode) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  // 전체 화면을 사용자가 밖에서 끈 경우
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) flowFS = false; });
}

/* ================= 🌐 번역 ================= */

let transReq = 0;

function transTarget(text) {
  return settings.transTo === 'auto' ? autoTarget(text, isEn) : settings.transTo;
}

function toggleTrans() {
  if (!$('transSheet').hidden) { closeTrans(); return; }
  if (state.dictMode) setDictMode(false);
  closeDict();
  state.transText = null;
  $('transSheet').hidden = false;
  syncBackGuard();
  runTrans();
}

// 올가미로 고른 글만 번역 (번역 창을 닫거나 구절을 넘기면 원래대로 지금 구절을 번역)
function openTransFor(text) {
  if (state.dictMode) setDictMode(false);
  closeDict();
  state.transText = text;
  $('transSheet').hidden = false;
  syncBackGuard();
  runTrans();
}

function closeTrans() {
  if ($('transSheet').hidden) return;
  $('transSheet').hidden = true;
  state.transText = null;
  transReq++;
  speechSynthesis?.cancel?.();
}

async function runTrans() {
  const v = curVerse();
  const src = $('transSrc'), out = $('transOut'), by = $('transBy');
  const text = (state.transText != null ? state.transText : (v?.fig ? (v.fig.caption || '') : v?.text || '')).trim();
  src.textContent = text;
  out.className = 'loading';
  by.textContent = '';
  const links = $('transLinks');
  links.innerHTML = '';
  if (!text) { out.textContent = tl('번역할 글이 없습니다'); return; }
  const to = transTarget(text);
  for (const [name, url] of [[tl('파파고'), papagoURL(text, to)], [tl('구글 번역'), googleURL(text, to)]]) {
    const a = document.createElement('a');
    a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = name + ' ↗';
    links.appendChild(a);
  }
  $('transOut').lang = to;
  if (!navigator.onLine) { out.className = 'err'; out.textContent = tl('인터넷에 연결되어 있지 않습니다'); return; }
  out.textContent = tl('번역하는 중…');
  const my = ++transReq;
  try {
    const r = await translate(text, to);
    if (my !== transReq) return;
    out.className = '';
    out.textContent = r.text;
    const name = (TRANS_LANGS.find(l => l[0] === to) || [to, to])[1];
    by.textContent = '→ ' + name + ' · ' + r.by;
  } catch {
    if (my !== transReq) return;
    out.className = 'err';
    out.textContent = tl('번역하지 못했습니다. 아래 파파고·구글 번역에서 열어 보세요.');
  }
}

function bindTrans() {
  const sel = $('transTo');
  sel.innerHTML = '';
  for (const [code, name] of [['auto', tl('자동')], ...TRANS_LANGS]) {
    const o = document.createElement('option');
    o.value = code; o.textContent = name;
    sel.appendChild(o);
  }
  sel.value = settings.transTo;
  sel.onchange = () => { settings.transTo = sel.value; saveSettings(); runTrans(); };
  $('fnTrans').onclick = toggleTrans;
  $('transClose').onclick = closeTrans;
  $('transCopy').onclick = async () => {
    const t = $('transOut').className ? '' : $('transOut').textContent;
    if (t) toast((await copyText(t)) ? tl('번역을 복사했습니다') : tl('복사하지 못했습니다'));
  };
  $('transSpeak').onclick = () => {
    const t = $('transOut').className ? '' : $('transOut').textContent;
    if (!t || !window.speechSynthesis) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(t);
    u.lang = $('transOut').lang || 'en';
    speechSynthesis.speak(u);
  };
}

/* ================= 버전 · 업데이트 ================= */

let newVersion = null;   // 서버에 있는 더 새 버전 (없으면 null)

function syncVersionRow() {
  $('verText').textContent = tl('한절 리더') + ' v' + APP_VERSION;
  const b = $('mUpdate');
  b.classList.toggle('new', !!newVersion);
  b.textContent = newVersion ? tl('⬆ v{0}로 업데이트', [newVersion]) : tl('최신 버전 확인');
}

// 서버의 sw.js 에 적힌 버전을 읽어 지금 버전과 비교
async function checkUpdate(loud) {
  syncVersionRow();
  if (!navigator.onLine) { if (loud) toast(tl('인터넷에 연결되어 있지 않습니다')); return null; }
  try {
    const res = await fetch('sw.js?v=' + Date.now(), { cache: 'no-store' });
    const m = (await res.text()).match(/VERSION\s*=\s*'hanjeol-v([\d.]+)'/);
    newVersion = m && m[1] !== APP_VERSION ? m[1] : null;
  } catch { if (loud) toast(tl('버전을 확인하지 못했습니다')); return null; }
  syncVersionRow();
  if (loud && !newVersion) toast(tl('최신 버전입니다 (v{0})', [APP_VERSION]));
  return newVersion;
}

async function updateApp() {
  const b = $('mUpdate');
  if (!newVersion && !(await checkUpdate(true))) return;
  b.disabled = true;
  b.textContent = tl('업데이트 중…');
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      // 새 서비스 워커를 받아 바로 쓰게 하고, 바뀌면 다시 불러온다
      const changed = new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
      await reg.update();
      const w = reg.installing || reg.waiting;
      if (w) {
        w.postMessage('skipWaiting');
        await Promise.race([changed, new Promise(r => setTimeout(r, 8000))]);
      }
    }
    // 예전 버전 캐시를 비워 새 파일로만 다시 열리게 (새 버전 캐시는 오프라인용으로 남김)
    if (window.caches) for (const k of await caches.keys()) if (k.startsWith('hanjeol-') && k !== 'hanjeol-v' + newVersion) await caches.delete(k);
  } catch {}
  location.reload();
}

/* ================= 시작 화면 ================= */

function goHome() {
  if (state.flow) setFlow(false);
  show('home');
  setDrawMode(false);
  showFnBar(false);
  document.title = tl('한절 리더');
  renderRecent();
}

// 나가기: 읽던 곳·필기는 이미 저장되어 있으니, 하던 일을 멈추고 처음 화면(최근 문서 목록)으로
function exitDocument() {
  if (speech.mode) stopSpeech();
  closeDict();
  goHome();
  toast(tl('읽던 곳을 기억해 두었습니다'));
}

async function renderRecent() {
  const list = await store.listRecent();
  $('recentTitle').hidden = !list.length;
  const ul = $('recentList');
  ul.innerHTML = '';
  for (const r of list) {
    const li = document.createElement('li');
    const open = document.createElement('button');
    open.className = 'open';
    const pos = store.load('pos:' + r.id, null);
    // 읽은 위치 진행률: 새로 저장된 위치에는 구절 번호(i)와 전체 수(n)가 함께 있어 퍼센트를 보여 준다
    const pct = pos && Number.isFinite(pos.i) && pos.n > 1 ? Math.max(1, Math.min(100, Math.round(((pos.i + 1) / pos.n) * 100))) : 0;
    open.innerHTML = `<span></span><small>${new Date(r.time).toLocaleDateString(locale)}${pos ? tl(' · 읽던 곳부터') : ''}${pct ? ' · ' + pct + '%' : ''}</small>${pct ? `<span class="rprog" aria-hidden="true"><i style="width:${pct}%"></i></span>` : ''}`;
    open.firstChild.textContent = r.name;
    open.onclick = async () => {
      const rec = await store.getRecent(r.id);
      const file = new File([rec.blob], rec.name);
      store.addRecent(r.id, file);
      openFile(file, true);
    };
    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '✕';
    del.title = tl('목록에서 빼기');
    del.onclick = async () => { await store.removeRecent(r.id); renderRecent(); };
    li.append(open, del);
    ul.appendChild(li);
  }
}

/* ================= 연결 ================= */

/* ---------- 언어 · 도움말 ---------- */

function setLang(v) {
  if ((settings.lang || 'auto') === v) return;
  const before = resolveLang();
  settings.lang = v;
  saveSettings();
  if (resolveLang(v) !== before) location.reload();   // 화면 글을 처음부터 다시 그린다
}

function openHelp(section) {
  const f = $('helpFrame');
  const want = `help.html?lang=${isEn ? 'en' : 'ko'}&embed=1${section ? '#' + section : ''}`;
  if (f.getAttribute('src') !== want) f.setAttribute('src', want);
  if ($('menu').open) $('menu').close();
  $('helpDialog').showModal();
  syncBackGuard();
}

function bindLangHelp() {
  const cur = settings.lang || 'auto';
  for (const b of document.querySelectorAll('[data-setlang]')) {
    b.classList.toggle('on', b.dataset.setlang === (cur === 'auto' ? resolveLang() : cur));
    b.onclick = () => setLang(b.dataset.setlang);
  }
  $('sLang').value = cur;
  $('sLang').onchange = e => setLang(e.target.value);
  $('helpBtn').onclick = () => openHelp();
  $('mHelp').onclick = () => openHelp();
  $('helpClose').onclick = () => $('helpDialog').close();
  $('helpDialog').addEventListener('close', () => { if (history.state?.hanjeol && state.screen === 'home') syncBackGuard(); });
}

function init() {
  translateDOM();
  syncBackGuard();
  applySettings();
  loadPhoto();
  buildToolbar();
  bindInkOpts();
  bindMenu();
  bindMarks();
  bindInkFile();
  bindRecFile();
  bindLangHelp();
  bindFigView();
  bindTrans();
  bindLasso();

  $('openBtn').onclick = () => $('fileInput').click();
  $('sampleBtn').onclick = openSample;
  $('fileInput').onchange = e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) openFile(f);
  };

  $('undoBtn').onclick = undoStroke;
  $('fnDict').onclick = () => setDictMode(!state.dictMode);
  $('fnPen').onclick = () => setDrawMode(true);
  $('tbMore').onclick = () => setTbMini(!$('toolbar').classList.contains('mini'));
  // 필기를 시작하면(도구 모음 밖을 누르면) 도구 모음을 접는다
  document.addEventListener('pointerdown', e => {
    if (!state.drawMode || $('toolbar').hidden || $('toolbar').contains(e.target) || e.target.closest?.('dialog, header, #menuBtn')) return;
    setTbMini(true);
  }, true);
  $('fnOrig').onclick = () => openOriginal();
  $('fnFlow').onclick = () => { showFnBar(false); setFlow(!state.flow); };
  $('flowExit').onclick = () => setFlow(false);
  bindFlow();
  $('fnSmaller').onclick = () => (state.flow ? setFlowScale(settings.flowScale / 1.1) : setFontScale(settings.fontScale / 1.1));
  $('fnBigger').onclick = () => (state.flow ? setFlowScale(settings.flowScale * 1.1) : setFontScale(settings.fontScale * 1.1));
  $('fnMenu').onclick = openMenu;
  $('fnClose').onclick = () => showFnBar(false);
  $('fnExit').onclick = exitDocument;
  // 기능을 고르면 기능키 줄은 닫는다(글자를 가리지 않게). 글자 크기 단추는 여러 번 누르므로 남겨 둔다
  // 가− · 가+ 는 여러 번 누르므로 바로 닫지 않고, 마지막으로 누르고 1.5초 뒤에 닫는다
  const FN_SIZE = new Set(['fnSmaller', 'fnBigger']);
  let fnSizeTimer = null;
  $('fnbar').addEventListener('click', e => {
    const b = e.target.closest('button');
    clearTimeout(fnSizeTimer);
    if (!b || b.id === 'fnClose' || !settings.fnAutoHide || !state.fnbar) return;
    if (FN_SIZE.has(b.id)) { fnSizeTimer = setTimeout(() => { if (state.fnbar) showFnBar(false); }, 1500); return; }
    showFnBar(false);
  });
  $('dictChip').onclick = () => setDictMode(false);
  $('origExit').onclick = exitDocument;
  $('dictClose').onclick = () => { closeDict(); clearWordHL(); };

  $('fnWords').onclick = openWordbook;
  $('fnTts').onclick = () => (speech.mode === 'tts' ? stopSpeech() : startTts());
  $('fnMic').onclick = () => (speech.mode === 'mic' ? stopSpeech() : startMic());
  $('sbPlay').onclick = toggleTtsPause;
  $('sbSlower').onclick = () => changeRate(-0.1);
  $('sbFaster').onclick = () => changeRate(0.1);
  $('sbSkip').onclick = () => next();
  $('sbStop').onclick = stopSpeech;
  $('fnRec').onclick = () => (speech.mode === 'rec' ? stopSpeech() : startRecording());
  $('sbRecStop').onclick = stopRecording;
  $('sbMine').onclick = () => (rec.playing === 'mine' ? stopPlayback() : playMine());
  $('sbOrig').onclick = () => (rec.playing === 'orig' ? stopPlayback() : playOriginal());
  $('sbBoth').onclick = playCompare;
  $('sbRedo').onclick = redoRecording;
  $('sbDown').onclick = downloadRecording;
  $('sbDel').onclick = deleteRecording;
  $('myVoice').onclick = () => {
    if (rec.playing === 'mine') { stopPlayback(); return; }
    if (speech.mode === 'tts') stopSpeech();
    playMine();
  };
  sp.onVoicesReady(() => { if ($('menu').open) fillVoiceSelects(); });
  $('homeWords').onclick = openWordbook;
  $('mWords').onclick = () => { $('menu').close(); openWordbook(); };
  $('wbBack').onclick = closeWordbook;
  for (const id of ['wbFilter', 'wbScope', 'wbSort']) $(id).onchange = renderWordbook;
  $('wbSearch').oninput = renderWordbook;
  $('wbReview').onclick = startReview;
  $('wbMore').onclick = () => { $('wbMenu').hidden = !$('wbMenu').hidden; };
  const download = (name, text, type) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const today = () => new Date().toISOString().slice(0, 10);
  $('wbExportCsv').onclick = () => { $('wbMenu').hidden = true; download(tl('단어장-{0}.csv', [today()]), wb.toCSV(), 'text/csv'); };
  $('wbExportJson').onclick = () => { $('wbMenu').hidden = true; download(tl('단어장-백업-{0}.json', [today()]), wb.toJSON(), 'application/json'); };
  $('wbImport').onclick = () => { $('wbMenu').hidden = true; $('wbInput').click(); };
  $('wbInput').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const r = wb.importFile(f.name, await f.text());
      const extra = [];
      if (r.updated) extra.push(tl('비어 있던 뜻 {0}개 채움', [r.updated]));
      if (r.skipped) extra.push(tl('이미 있는 {0}개는 건너뜀', [r.skipped]));
      const tail = extra.length ? ` (${extra.join(', ')})` : '';
      toast(r.added ? tl('낱말 {0}개를 불러왔습니다{1}', [r.added, tail])
        : r.updated ? tl('새 낱말은 없고, {0}', [extra.join(', ')])
        : tl('새로 넣을 낱말이 없습니다 (이미 있는 낱말 {0}개)', [r.skipped]), 3500);
      renderWordbook();
    } catch (err) { console.error(err); toast(err.message || tl('단어장 파일이 아닙니다'), 3000); }
  };
  $('wbClearMastered').onclick = () => {
    $('wbMenu').hidden = true;
    const n = wb.all().filter(w => w.mastered).length;
    if (!n) { toast(tl('외운 낱말이 없습니다')); return; }
    if (confirm(tl('외운 낱말 {0}개를 지울까요?', [n]))) { wb.replaceAll(wb.all().filter(w => !w.mastered)); renderWordbook(); }
  };
  $('rvCard').onclick = () => { if (!rvShown) revealCard(); };
  $('rvYes').onclick = () => gradeCard(true);
  $('rvNo').onclick = () => gradeCard(false);
  $('rvClose').onclick = () => { $('review').hidden = true; renderWordbook(); };
  // 화면가득 보기에서는 ‹ › 가 한 화면씩 위아래로
  const pageScroll = (el, dir) => el.scrollBy({ top: dir * el.clientHeight * 0.8, behavior: 'smooth' });
  $('tbPrev').onclick = () => (state.screen === 'original' ? pageScroll($('origScroll'), -1) : state.flow ? $('flow').scrollBy({ top: -$('flow').clientHeight * 0.8, behavior: 'smooth' }) : prev());
  $('tbNext').onclick = () => (state.screen === 'original' ? pageScroll($('origScroll'), 1) : state.flow ? $('flow').scrollBy({ top: $('flow').clientHeight * 0.8, behavior: 'smooth' }) : next());
  $('tbDone').onclick = () => setDrawMode(false);

  $('origBack').onclick = closeOriginal;
  $('origIn').onclick = () => setOrigZoom(settings.origZoom * 1.2);
  $('origOut').onclick = () => setOrigZoom(settings.origZoom / 1.2);
  $('origDim').onclick = () => { settings.dimPdf = !settings.dimPdf; saveSettings(); applySettings(); };

  // 끌어다 놓기
  addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dragging'); });
  addEventListener('dragleave', () => document.body.classList.remove('dragging'));
  addEventListener('drop', e => {
    e.preventDefault();
    document.body.classList.remove('dragging');
    const f = e.dataTransfer.files[0];
    if (f) openFile(f);
  });

  // 키보드
  addEventListener('keydown', e => {
    if ($('menu').open || e.target.matches('input, select, textarea')) return;
    if (!$('lassoSheet').hidden && e.key === 'Escape') { clearLassoSelection(); return; }
    if (state.screen === 'reader' && state.flow) {
      // 화면가득 보기: 화살표·스페이스는 그대로 스크롤
      if (e.key === 'Escape' || e.key === 'f') setFlow(false);
      else if (e.key === '+' || e.key === '=') setFlowScale(settings.flowScale * 1.1);
      else if (e.key === '-') setFlowScale(settings.flowScale / 1.1);
      return;
    }
    if (state.screen === 'reader') {
      if (e.key === 'f') { setFlow(true); return; }
      if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); next(); }
      else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); prev(); }
      else if (e.key === 'Enter' || e.key === 'o') openOriginal();
      else if (e.key === '+' || e.key === '=') setFontScale(settings.fontScale * 1.1);
      else if (e.key === '-') setFontScale(settings.fontScale / 1.1);
      else if (e.key === 'Escape') {
        if (!$('dictSheet').hidden) { closeDict(); clearWordHL(); }
        else if (speech.mode) stopSpeech();
        else if (state.dictMode) setDictMode(false);
        else if (state.drawMode) setDrawMode(false);
        else showFnBar(false);
      }
      else if (e.key === 'd') setDictMode(!state.dictMode);
      else if (e.key === 'w') openWordbook();
      else if (e.key === 't') toggleTrans();
      else if (e.key === 's') (speech.mode === 'tts' ? toggleTtsPause() : startTts());
      else if (e.key === 'm') (speech.mode === 'mic' ? stopSpeech() : startMic());
      else if (e.key === 'r') (speech.mode !== 'rec' ? startRecording() : rec.recorder?.recording ? stopRecording() : redoRecording());
      else if ((e.ctrlKey || e.metaKey) && e.key === 'z') undoStroke();
    } else if (state.screen === 'wordbook') {
      if (!$('review').hidden) {
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); rvShown ? gradeCard(true) : revealCard(); }
        else if (e.key === '1' || e.key === 'ArrowLeft') gradeCard(false);
        else if (e.key === '2' || e.key === 'ArrowRight') gradeCard(true);
        else if (e.key === 'Escape') { $('review').hidden = true; renderWordbook(); }
      } else if (e.key === 'Escape') {
        if (!$('dictSheet').hidden) closeDict(); else closeWordbook();
      }
    } else if (state.screen === 'original') {
      if (e.key === 'Escape' || e.key === 'Enter') closeOriginal();
    }
  });

  addEventListener('resize', () => {
    lassoLayer.resize();
    if (state.screen === 'reader') { applyFont(); ink.resize(); syncInkFrame(); }
    if (state.flow) { flowInk.resize(); flowInk.redraw(); }
    if (state.screen === 'original') { origInk.resize(); origInk.redraw(); }
    if (state.screen === 'original' && state.doc?.kind === 'pdf') setOrigZoom(settings.origZoom);
  });

  // 다른 앱의 "공유/열기"로 들어온 파일 (설치된 PWA, 지원하는 브라우저)
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async params => {
      const h = params.files?.[0];
      if (h) openFile(await h.getFile());
    });
  }

  renderRecent();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  syncVersionRow();
  $('mUpdate').onclick = () => (newVersion ? updateApp() : checkUpdate(true));
  // 새 버전이 있는지 본다: 시작할 때, 그리고 홈 화면 앱을 다시 볼 때마다(앱이 닫히지 않고 남아 있으면
  // 다시 불러오지 않아 예전 버전이 계속 뜨므로). 있으면 위쪽에 '눌러서 업데이트' 띠를 띄운다
  let lastCheck = 0;
  const lookForUpdate = async () => {
    if (Date.now() - lastCheck < 60000) return;
    lastCheck = Date.now();
    if (await checkUpdate(false)) {
      $('updText').textContent = tl('새 버전 v{0} — 눌러서 업데이트', [newVersion]);
      $('updBanner').hidden = false;
    }
  };
  setTimeout(lookForUpdate, 2500);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') lookForUpdate(); });
  $('updText').onclick = () => { $('updBanner').hidden = true; updateApp(); };
  $('updClose').onclick = () => { $('updBanner').hidden = true; };
}

init();

// 개발·테스트용
window.hanjeol = { state, settings, openFile, showVerse, showFnBar, setDictMode, wb, openWordbook, speech, rec };
