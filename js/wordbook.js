// 단어장: 저장한 낱말, 복습(간격 반복), 내보내기
// 낱말: { id, word, base, lang, meaning, sentence, doc, docId, key, added,
//         box, due, mastered, reviews }

import { tl } from './i18n.js';
import * as store from './storage.js';
import { parseCSV, guessDelimiter } from './csv.js';
import { wordLang } from './dict.js';

const KEY = 'words';
let words = store.load(KEY, []);
const listeners = new Set();

const DAY = 86400000;
// 상자 번호별 다음 복습까지 간격 (0번 상자 = 바로)
const INTERVALS = [0, 1, 3, 7, 14, 30].map(d => d * DAY);
export const MAX_BOX = INTERVALS.length - 1;

function persist() {
  store.save(KEY, words);
  listeners.forEach(fn => fn());
}

export function onChange(fn) { listeners.add(fn); }

export const norm = (s, lang) => (lang === 'en' ? s.toLowerCase() : s).normalize('NFC');
const keyOf = (base, lang) => lang + ':' + norm(base, lang);

export function all() { return words; }

export function find(base, lang) {
  const k = keyOf(base, lang);
  return words.find(w => keyOf(w.base, w.lang) === k);
}

// 겉모양(문서에 나온 꼴) 또는 기본형으로 찾기
export function findAny(surface, base, lang) {
  return find(base || surface, lang) || words.find(w => w.lang === lang && norm(w.word, lang) === norm(surface, lang));
}

export function add(entry) {
  const exist = findAny(entry.word, entry.base, entry.lang);
  if (exist) return exist;
  const w = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    word: entry.word,
    base: entry.base || entry.word,
    lang: entry.lang,
    meaning: entry.meaning || '',
    sentence: entry.sentence || '',
    doc: entry.doc || '',
    docId: entry.docId || null,
    key: entry.key || null,
    added: Date.now(),
    box: 0,
    due: Date.now(),
    mastered: false,
    reviews: 0,
  };
  words.unshift(w);
  persist();
  return w;
}

export function update(id, patch) {
  const w = words.find(x => x.id === id);
  if (!w) return null;
  Object.assign(w, patch);
  persist();
  return w;
}

export function remove(id) {
  words = words.filter(w => w.id !== id);
  persist();
}

export function replaceAll(list) {
  words = list;
  persist();
}

/* ---------- 복습 ---------- */

// 오늘 복습할 낱말 (외운 낱말 제외, 오래 기다린 순)
export function dueList(now = Date.now()) {
  return words.filter(w => !w.mastered && w.due <= now).sort((a, b) => a.due - b.due);
}

export function learningList() {
  return words.filter(w => !w.mastered).sort((a, b) => a.box - b.box || a.due - b.due);
}

// 알아요 → 다음 상자 (마지막 상자를 넘기면 외운 낱말) / 몰라요 → 0번 상자
export function grade(id, known, now = Date.now()) {
  const w = words.find(x => x.id === id);
  if (!w) return;
  w.reviews = (w.reviews || 0) + 1;
  if (known) {
    if (w.box >= MAX_BOX) w.mastered = true;
    else w.box++;
  } else {
    w.box = 0;
  }
  w.due = now + INTERVALS[Math.min(w.box, MAX_BOX)];
  persist();
}

/* ---------- 내보내기 · 가져오기 ---------- */

const csvCell = s => /[",\n]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : String(s);

// Anki 등 낱말 카드 앱에서 가져올 수 있는 CSV (낱말, 뜻, 예문, 문서)
export function toCSV(list = words) {
  const rows = [[tl('낱말'), tl('기본형'), tl('뜻'), tl('예문'), tl('문서'), tl('저장한 날')]];
  for (const w of list) {
    rows.push([w.word, w.base, w.meaning, w.sentence, w.doc, new Date(w.added).toISOString().slice(0, 10)]);
  }
  return '\uFEFF' + rows.map(r => r.map(c => csvCell(c ?? '')).join(',')).join('\r\n');
}

export function toJSON() {
  return JSON.stringify({ app: 'hanjeol-reader', type: 'wordbook', version: 1, words });
}

export function importJSON(text) {
  const data = JSON.parse(text);
  if (data.app !== 'hanjeol-reader' || data.type !== 'wordbook' || !Array.isArray(data.words)) throw new Error(tl('단어장 파일이 아닙니다'));
  let added = 0;
  for (const w of data.words) {
    if (!w.word || !w.lang) continue;
    if (findAny(w.word, w.base, w.lang)) continue;
    words.push({ ...w, id: w.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 6) });
    added++;
  }
  persist();
  return added;
}

/* ---------- 파일에서 불러오기: 백업 .json · 표 .csv/.tsv · 글 .txt ---------- */
// 돌려줌: { added: 새로 넣은 수, updated: 뜻이 비어 있던 낱말에 뜻을 채운 수, skipped: 이미 있어서 건너뛴 수 }

const HEADS = {
  word: ['낱말', '단어', '어휘', 'word', 'term', 'front', 'vocabulary', 'expression'],
  base: ['기본형', '원형', 'base', 'lemma', 'base form'],
  meaning: ['뜻', '의미', '풀이', 'meaning', 'definition', 'back', 'translation', '해석'],
  sentence: ['예문', '문장', 'example', 'sentence', 'context'],
  doc: ['문서', '출처', 'source', 'doc', 'document'],
  added: ['저장한 날', '날짜', 'date', 'added', 'saved'],
};

function headIndex(header) {
  const h = header.map(x => x.trim().toLowerCase());
  const idx = {};
  for (const [k, names] of Object.entries(HEADS)) {
    const i = h.findIndex(x => names.includes(x));
    if (i >= 0) idx[k] = i;
  }
  return idx;
}

function addOne(e, res) {
  const word = (e.word || '').trim();
  if (!word) return;
  const lang = e.lang || wordLang(word);
  const exist = findAny(word, e.base || word, lang);
  if (exist) {
    if (!exist.meaning && e.meaning) { exist.meaning = e.meaning; if (!exist.sentence && e.sentence) exist.sentence = e.sentence; res.updated++; }
    else res.skipped++;
    return;
  }
  const t = e.added ? Date.parse(e.added) : NaN;
  words.push({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    word, base: (e.base || word).trim(), lang,
    meaning: (e.meaning || '').trim(), sentence: (e.sentence || '').trim(), doc: (e.doc || '').trim(),
    docId: null, key: null,
    added: isNaN(t) ? Date.now() : t, box: 0, due: Date.now(), mastered: false, reviews: 0,
  });
  res.added++;
}

export function importFile(name, text) {
  text = text.replace(/^\ufeff/, '');
  const ext = (name.match(/\.([a-z]+)$/i)?.[1] || '').toLowerCase();
  const res = { added: 0, updated: 0, skipped: 0 };
  // 백업 .json
  if (ext === 'json' || text.trimStart().startsWith('{')) {
    const data = JSON.parse(text);
    if (data.app !== 'hanjeol-reader' || data.type !== 'wordbook' || !Array.isArray(data.words)) throw new Error(tl('한절 리더 단어장 백업 파일이 아닙니다'));
    for (const w of data.words) {
      if (!w.word || !w.lang) continue;
      const exist = findAny(w.word, w.base, w.lang);
      if (exist) {
        if (!exist.meaning && w.meaning) { exist.meaning = w.meaning; res.updated++; } else res.skipped++;
        continue;
      }
      words.push({ ...w, id: w.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 6) });   // 복습 기록까지 그대로
      res.added++;
    }
  } else if (ext === 'csv' || ext === 'tsv' || /[,\t;]/.test(text.split(/\r?\n/, 1)[0])) {
    // 표: 첫 줄이 머리글이면 이름으로 칸을 찾고, 아니면 1칸 낱말 · 2칸 뜻 · 3칸 예문
    const rows = parseCSV(text, ext === 'tsv' ? '\t' : guessDelimiter(text));
    let idx = headIndex(rows[0] || []);
    if (idx.word !== undefined) rows.shift();
    else idx = { word: 0, meaning: 1, sentence: 2 };
    for (const r of rows) {
      const g = k => (idx[k] !== undefined ? r[idx[k]] || '' : '');
      addOne({ word: g('word'), base: g('base'), meaning: g('meaning'), sentence: g('sentence'), doc: g('doc'), added: g('added') }, res);
    }
  } else {
    // 글: 한 줄에 낱말 하나. "낱말 - 뜻", "낱말 : 뜻", "낱말 = 뜻", "낱말<탭>뜻" 도 됨
    for (const line of text.split(/\r?\n/)) {
      const l = line.trim();
      if (!l || l.startsWith('#')) continue;
      const m = l.match(/^(.+?)\s*(?:\t|\s[-–—:=]\s|:\s|=)\s*(.+)$/);
      addOne(m ? { word: m[1], meaning: m[2] } : { word: l }, res);
    }
  }
  if (res.added || res.updated) persist();
  return res;
}

/* ---------- 읽기 화면에서 저장한 낱말 표시용 ---------- */

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let cachedRe = null;
onChange(() => { cachedRe = null; });

// 문장 안에서 저장한 낱말이 나오는 범위들 [[시작, 끝], ...]
export function savedRanges(text) {
  if (!words.length) return [];
  if (!cachedRe) {
    const en = new Set(), ko = new Set();
    for (const w of words) {
      for (const f of [w.word, w.base]) {
        if (!f) continue;
        if (w.lang === 'en') en.add(esc(f.toLowerCase()));
        else if (f.length >= 2 || w.lang !== 'ko') ko.add(esc(f));
      }
    }
    // 긴 것부터 맞춰 보기
    const sortLen = s => [...s].sort((a, b) => b.length - a.length);
    const parts = [];
    if (en.size) parts.push(`(?<![A-Za-z])(?:${sortLen(en).join('|')})(?![A-Za-z])`);
    if (ko.size) parts.push(`(?:${sortLen(ko).join('|')})`);
    cachedRe = new RegExp(parts.join('|'), 'giu');
  }
  const out = [];
  cachedRe.lastIndex = 0;
  let m;
  while ((m = cachedRe.exec(text))) {
    if (!m[0]) { cachedRe.lastIndex++; continue; }
    out.push([m.index, m.index + m[0].length]);
  }
  return out;
}
