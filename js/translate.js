// 구절 번역: 구글 번역(무료 주소)을 먼저 쓰고, 안 되면 MyMemory 로. 둘 다 키가 필요 없다.
// 번역할 글만 보낸다(문서 이름·필기 등은 보내지 않음).

export const TRANS_LANGS = [
  ['ko', '한국어'], ['en', 'English'], ['ja', '日本語'], ['zh-CN', '中文(简体)'], ['zh-TW', '中文(繁體)'],
  ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'], ['vi', 'Tiếng Việt'], ['ru', 'Русский'],
];

// 글에서 가장 많은 글자로 언어를 짐작
export function guessLang(text) {
  const n = re => (text.match(re) || []).length;
  const hangul = n(/[\uac00-\ud7a3\u3131-\u318e]/g);
  const kana = n(/[\u3040-\u30ff]/g);
  const han = n(/[\u4e00-\u9fff]/g);
  const latin = n(/[A-Za-z]/g);
  const cyr = n(/[\u0400-\u04ff]/g);
  const max = Math.max(hangul, kana, han, latin, cyr);
  if (!max) return 'en';
  if (max === hangul) return 'ko';
  if (kana && kana * 3 >= han) return 'ja';
  if (max === han) return 'zh-CN';
  if (max === cyr) return 'ru';
  return 'en';
}

// 고를 말이 '자동'이면: 한국어 글 → 영어, 그 밖 → 화면 언어(영어 화면에서 영어 글이면 한국어)
export function autoTarget(text, uiEn) {
  const src = guessLang(text);
  if (src === 'ko') return 'en';
  if (uiEn) return src === 'en' ? 'ko' : 'en';
  return 'ko';
}

async function getJSON(url, ms = 9000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const res = await fetch(url, { signal: ac.signal, referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally { clearTimeout(timer); }
}

async function viaGoogle(text, to) {
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t&tl='
    + encodeURIComponent(to) + '&q=' + encodeURIComponent(text);
  const d = await getJSON(url);
  const out = (d?.[0] || []).map(x => x?.[0] || '').join('').trim();
  if (!out) throw new Error('empty');
  return { text: out, from: d?.[2] || guessLang(text), by: 'Google' };
}

async function viaMyMemory(text, to) {
  const from = guessLang(text);
  const url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text.slice(0, 480))
    + '&langpair=' + encodeURIComponent(from + '|' + to);
  const d = await getJSON(url);
  const out = (d?.responseData?.translatedText || '').trim();
  if (!out || (d.responseStatus && +d.responseStatus !== 200)) throw new Error(d?.responseDetails || 'empty');
  return { text: out, from, by: 'MyMemory' };
}

const cache = new Map();

export async function translate(text, to) {
  const key = to + '\n' + text;
  if (cache.has(key)) return cache.get(key);
  let r;
  try { r = await viaGoogle(text, to); }
  catch { r = await viaMyMemory(text, to); }
  cache.set(key, r);
  return r;
}

// 번역 사이트에서 바로 열기
export function papagoURL(text, to) {
  const tk = to === 'zh-CN' ? 'zh-CN' : to === 'zh-TW' ? 'zh-TW' : to;
  return `https://papago.naver.com/?sk=auto&tk=${encodeURIComponent(tk)}&st=${encodeURIComponent(text)}`;
}
export function googleURL(text, to) {
  return `https://translate.google.com/?sl=auto&tl=${encodeURIComponent(to)}&text=${encodeURIComponent(text)}&op=translate`;
}
