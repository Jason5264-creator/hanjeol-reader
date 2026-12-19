// 문단 → 구절(문장) 나누기
// mode: 'sentence' 문장 단위 / 'clause' 긴 문장은 쉼표 등에서 한 번 더 나눔
import { placeFigures } from './figures.js';

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter('ko', { granularity: 'sentence' })
  : null;

function sentenceRanges(text) {
  const out = [];
  if (segmenter) {
    for (const s of segmenter.segment(text)) out.push([s.index, s.index + s.segment.length]);
  } else {
    const re = /[^.!?。…]+(?:[.!?。…]+["'”’)\]]*|$)\s*/g;
    let m;
    while ((m = re.exec(text)) && m[0]) out.push([m.index, m.index + m[0].length]);
  }
  // Intl 이 놓치는 경우: "다.그리고" 처럼 마침표 뒤에 띄어쓰기가 없는 한국어 문장 끝
  const fixed = [];
  for (const [s, e] of out) {
    let start = s;
    const part = text.slice(s, e);
    const re = /(?:다|요|죠|까|니다|라|자|네|군)[.!?]+(?=[가-힣])/g;
    let m;
    while ((m = re.exec(part))) {
      const cut = s + m.index + m[0].length;
      fixed.push([start, cut]);
      start = cut;
    }
    fixed.push([start, e]);
  }
  return fixed;
}

function splitClauses(text, s, e, maxLen) {
  if (e - s <= maxLen) return [[s, e]];
  const part = text.slice(s, e);
  const cuts = [];
  const re = /[,，;；:：]\s+|(?:고|며|면서|지만|는데|은데|니까|므로|어서|아서|해서)\s+/g;
  let m;
  while ((m = re.exec(part))) cuts.push(s + m.index + m[0].length);
  const out = [];
  let start = s;
  for (const c of cuts) {
    if (c - start >= maxLen * 0.45 && e - c >= 8) { out.push([start, c]); start = c; }
  }
  out.push([start, e]);
  return out;
}

function trimRange(text, s, e) {
  while (s < e && /[\s\u0000]/.test(text[s])) s++;
  while (e > s && /[\s\u0000]/.test(text[e - 1])) e--;
  return [s, e];
}

/* ---------------- 각주 번호 ---------------- */

// 글 속에서 각주 번호로 보이는 곳 [[시작, 끝], ...]
//  - 위첨자 숫자 글자: 문서이다¹ ²³
//  - 대괄호 번호: 이론이다[3], [1,2], [4-6]
//  - 문장 끝 바로 뒤 숫자: 했다.2 그리고 / 말했다."3
//  - 낱말 바로 뒤 "1)": 주장1) 이 있다
export function noteRanges(text) {
  const out = [];
  const add = re => { for (const m of text.matchAll(re)) out.push([m.index, m.index + m[0].length]); };
  add(/[¹²³⁰⁴⁵⁶⁷⁸⁹]+/g);
  add(/\[\d{1,3}(?:\s*[,\-–]\s*\d{1,3})*\]/g);
  add(/(?<=[^\d\s][.!?。”"’])\d{1,3}(?=\s|$)/g);
  add(/(?<=[가-힣A-Za-z])\d{1,2}\)(?=[\s.,]|$)/g);
  return out;
}

// 각주 번호 자리를 \u0000 으로 덮기 (글자 위치는 그대로 유지)
function maskRanges(text, ranges) {
  if (!ranges.length) return text;
  // 위치는 UTF-16 기준 (para.text 의 인덱스와 같음)
  const chars = text.split('');
  for (const [s, e] of ranges) for (let i = s; i < e && i < chars.length; i++) chars[i] = '\u0000';
  return chars.join('');
}

function cleanVerseText(t) {
  if (!t.includes('\u0000')) return t;
  return t.replace(/\u0000+/g, '\u0000')
    .replace(/ ?\u0000 ?(?=[.,!?;:)\]」』”’])/g, '')   // "낱말 [1]." → "낱말."
    .replace(/ ?\u0000 ?/g, m => (m.trim() === '\u0000' && m.length > 1 ? ' ' : ''))
    .replace(/ {2,}/g, ' ')
    .trim();
}

// 잘못 끊긴 조각 다시 붙이기: "2018. 9. 4." 같은 날짜·번호, "●" 같은 기호 하나
function mergeFragments(text, ranges) {
  const out = [];
  for (const r of ranges) {
    const last = out[out.length - 1];
    if (last) {
      const prevText = text.slice(last[0], last[1]).trim();
      const curText = text.slice(r[0], r[1]).trim();
      const numberCut = /(^|[\s(])\d{1,4}\.$/.test(prevText) && /^[\d(]/.test(curText);
      const tiny = prevText.length <= 2 && !/[.!?。]$/.test(prevText);
      const openParen = (prevText.match(/[(\[（「『“]/g) || []).length > (prevText.match(/[)\]）」』”]/g) || []).length;
      if (numberCut || tiny || openParen || !curText) { last[1] = r[1]; continue; }
    }
    out.push([...r]);
  }
  return out;
}

// 쪽 번호처럼 보이는 글: "12", "- 12 -", "12 / 340", "p. 12", "Page 3 of 10", "12쪽", "[12]"
// margin=true(쪽 가장자리)일 때만 로마 숫자(iv, xii)도 쪽 번호로 본다
export function isPageNumber(text, margin = false) {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t || t.length > 24) return false;
  // 숫자 앞뒤에 기호만 있는 경우 ("- 12 -", "·12·", PDF 글꼴 탓에 깨진 기호 포함)
  if (/^[^\p{L}\p{N}]*\d{1,4}[^\p{L}\p{N}]*$/u.test(t)) return true;
  if (/^[\[(〔<〈]\s*\d{1,4}\s*[\])〕>〉]$/.test(t)) return true;
  if (/^\d{1,4}\s*[/|]\s*\d{1,4}$/.test(t)) return true;
  if (/^(page|pg\.?|p\.)\s*\d{1,4}(\s*(of|\/)\s*\d{1,4})?$/i.test(t)) return true;
  if (/^(제\s*)?\d{1,4}\s*(쪽|페이지|면)(\s*\/\s*\d{1,4})?$/.test(t)) return true;
  if (/^-?\s*\d{1,4}\s*-?\s*(쪽|페이지)$/.test(t)) return true;
  if (margin && /^[-–—]?\s*[ivxlcdm]{1,7}\s*[-–—]?$/i.test(t)) return true;
  return false;
}

// 이 문단을 구절로 읽지 않고 건너뛰는가
// opts.skipPageNums: 쪽 번호·머리말·꼬리말 / opts.skipNotes: 각주·미주 내용
export function isSkippedPara(para, opts = {}) {
  if (para.skip === 'footnote') return opts.skipNotes !== false;
  return opts.skipPageNums !== false && !!(para.skip || isPageNumber(para.text, !!para.margin));
}

// opts.skipNoteMarks: 본문 속 각주 번호를 빼고 읽기 (원본 보기에는 그대로 있음)
// opts.figures: 그림·표 목록, opts.figMode: 'ref' 가리킨 곳 / 'inline' 원래 자리 / 'off' 표 글도 구절로(예전처럼)
export function segmentDocument(paragraphs, mode = 'sentence', opts = {}) {
  const figOn = opts.figures?.length && opts.figMode !== 'off';
  const skipNums = opts.skipPageNums !== false;
  const skipMarks = opts.skipNoteMarks !== false;
  const verses = [];
  paragraphs.forEach((para, p) => {
    if (isSkippedPara(para, opts)) return;
    if (figOn && (para.table >= 0 || para.caption >= 0)) return;   // 표·그림 한 장으로 대신 보여 줌
    const work = skipMarks ? maskRanges(para.text, [...(para.notes || []), ...noteRanges(para.text)]) : para.text;
    let ranges = mergeFragments(work, sentenceRanges(work));
    if (mode === 'clause') ranges = ranges.flatMap(([s, e]) => splitClauses(work, s, e, 40));
    for (let [s, e] of ranges) {
      [s, e] = trimRange(work, s, e);
      const text = cleanVerseText(work.slice(s, e));
      // 글자·숫자가 하나도 없는 조각(●, ─── 같은 기호만)은 구절로 보여 주지 않음
      if (e <= s || !/[\p{L}\p{N}]/u.test(text)) continue;
      if (skipNums && isPageNumber(text)) continue;
      verses.push({ p, s, e, text });
    }
  });
  return figOn ? placeFigures(verses, opts.figures, opts.figMode) : verses;
}
