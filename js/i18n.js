// 화면 글자 한국어 / English
// - 코드와 index.html 의 글은 한국어로 쓰고, 영어일 때 EN 사전(한국어 → 영어)으로 바꾼다
// - t('구절 {n}에 녹음을 넣었습니다', { n: 3 }) 처럼 {이름} 자리에 값을 넣는다
// - 언어: 설정의 lang ('auto' | 'ko' | 'en'). auto 는 기기 언어가 한국어면 한국어, 아니면 영어
import { EN } from './i18n-en.js';

function savedLang() {
  try { return JSON.parse(localStorage.getItem('hanjeol:settings') || '{}').lang || 'auto'; } catch { return 'auto'; }
}

export function resolveLang(pref = savedLang()) {
  if (pref === 'ko' || pref === 'en') return pref;
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language || 'ko'];
  return /^ko\b/i.test(langs[0] || '') ? 'ko' : 'en';
}

export const lang = resolveLang();
export const isEn = lang === 'en';
export const locale = isEn ? 'en-US' : 'ko-KR';

const fill = (s, p) => (p ? s.replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : s);

export function tl(ko, params) {
  if (!isEn) return fill(ko, params);
  const en = EN[ko];
  if (en == null && typeof console !== 'undefined' && location.hostname === 'localhost') console.warn('[i18n] 번역 없음:', ko);
  return fill(en ?? ko, params);
}

// 한국어 → 영어 (설정과 상관없이)
export const enOf = ko => EN[ko] ?? ko;

// 영어 → 한국어 (파일 불러오기에서 영어로 저장된 이름도 알아보도록)
let REV = null;
export function koOf(s) {
  if (s == null) return s;
  if (!REV) { REV = {}; for (const [k, v] of Object.entries(EN)) if (!(v in REV)) REV[v] = k; }
  return REV[s] ?? s;
}

// 정적 HTML(index.html)의 글·속성을 영어로. 처음 한 번만
export function translateDOM(root = document.body) {
  document.documentElement.lang = lang;
  document.body.dataset.lang = lang;
  if (!isEn) return;
  const norm = s => s.replace(/\s+/g, ' ').trim();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    if (n.parentElement?.closest('[data-noi18n], script, style')) continue;
    const key = norm(n.nodeValue);
    if (!key || !/[가-힣]/.test(key)) continue;
    const en = EN[key];
    if (en == null) continue;
    const lead = n.nodeValue.match(/^\s*/)[0], trail = n.nodeValue.match(/\s*$/)[0];
    n.nodeValue = lead + en + trail;
  }
  for (const el of root.querySelectorAll('[title], [aria-label], [placeholder]')) {
    if (el.closest('[data-noi18n]')) continue;
    for (const a of ['title', 'aria-label', 'placeholder']) {
      const v = el.getAttribute(a);
      if (v && EN[norm(v)] != null) el.setAttribute(a, EN[norm(v)]);
    }
  }
  const title = EN[norm(document.title)];
  if (title) document.title = title;
  const desc = document.querySelector('meta[name="description"]');
  if (desc && EN[norm(desc.content)]) desc.content = EN[norm(desc.content)];
}
