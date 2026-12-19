// 온라인 공개 사전 찾기
//  - 위키낱말사전 (ko.wiktionary.org): 영어 낱말 → 한국어 뜻(영한), 한국어 낱말 → 국어 뜻
//  - Free Dictionary API (dictionaryapi.dev): 영영
//  - 영어 위키낱말사전 (en.wiktionary.org): 한국어·기타 언어 낱말 → 영어 뜻(한영), 영영 보조
// 모두 무료이며 브라우저에서 바로 불러올 수 있는(CORS 허용) 공개 서비스입니다.
import { tl } from './i18n.js';

const TIMEOUT_MS = 9000;
const cache = new Map();

export const SOURCES = {
  koWikt: tl('위키낱말사전'),
  freeDict: tl('Free Dictionary (영영)'),
  enWikt: tl('영어 위키낱말사전'),
};

export function wordLang(w) {
  if (/[가-힣]/.test(w)) return 'ko';
  if (/[A-Za-z]/.test(w)) return 'en';
  return 'other';
}

/* ---------------- 낱말 정리 · 원형 추측 ---------------- */

export function cleanWord(w) {
  w = w.normalize('NFC').trim();
  // 앞뒤 문장부호, 따옴표 제거
  w = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  // "PDF로" 처럼 영어 + 한글 조사 → 영어 부분만
  const m = w.match(/^([A-Za-z][A-Za-z'’-]*)[가-힣]{1,3}$/);
  if (m) w = m[1];
  return w.replace(/[’]/g, "'");
}

const KO_PARTICLES = [
  '에서부터', '으로부터', '이라고', '에게서', '한테서', '께서는', '에서는', '으로는', '이라는', '라는',
  '에서', '에게', '한테', '께서', '으로', '부터', '까지', '처럼', '보다', '마다', '조차', '이나', '이며',
  '라고', '하고', '이랑', '에는', '에도', '로는', '와는', '과는', '도', '만',
  '을', '를', '이', '가', '은', '는', '에', '의', '로', '와', '과', '나', '랑', '며', '야', '여',
];

const KO_VERB_ENDINGS = [
  ['했습니다', '하다'], ['합니다', '하다'], ['했다', '하다'], ['한다', '하다'], ['하는', '하다'], ['하고', '하다'],
  ['해서', '하다'], ['하여', '하다'], ['하면', '하다'], ['하며', '하다'], ['하지', '하다'], ['했던', '하다'],
  ['한', '하다'], ['할', '하다'], ['해', '하다'],
  ['됩니다', '되다'], ['되었다', '되다'], ['됐다', '되다'], ['된다', '되다'], ['되는', '되다'], ['되어', '되다'], ['된', '되다'],
  ['었습니다', '다'], ['았습니다', '다'], ['습니다', '다'], ['었다', '다'], ['았다', '다'], ['는다', '다'],
  ['어서', '다'], ['아서', '다'], ['으면', '다'], ['면서', '다'], ['지만', '다'], ['는데', '다'],
  ['었던', '다'], ['았던', '다'], ['니다', '다'], ['고', '다'], ['며', '다'], ['면', '다'], ['는', '다'], ['게', '다'], ['지', '다'],
];

export function candidates(word) {
  const w = cleanWord(word);
  if (!w) return [];
  const out = [w];
  const lang = wordLang(w);
  if (lang === 'ko') {
    for (const p of KO_PARTICLES) {
      if (w.length > p.length && w.endsWith(p)) out.push(w.slice(0, -p.length));
    }
    for (const [end, rep] of KO_VERB_ENDINGS) {
      if (w.length > end.length && w.endsWith(end)) out.push(w.slice(0, -end.length) + rep);
    }
    // 공부하다 → 공부 (명사로도 찾아보기)
    for (const c of [...out]) if (c.endsWith('하다') && c.length > 2) out.push(c.slice(0, -2));
  } else if (lang === 'en') {
    const l = w.toLowerCase();
    out.push(l);
    const add = s => s.length > 1 && out.push(s);
    if (/ies$/.test(l)) add(l.slice(0, -3) + 'y');
    if (/ied$/.test(l)) add(l.slice(0, -3) + 'y');
    if (/(s|x|z|ch|sh)es$/.test(l)) add(l.slice(0, -2));
    if (/s$/.test(l) && !/ss$/.test(l)) add(l.slice(0, -1));
    if (/ed$/.test(l)) { add(l.slice(0, -2)); add(l.slice(0, -1)); }
    if (/ing$/.test(l)) { add(l.slice(0, -3)); add(l.slice(0, -3) + 'e'); }
    if (/([bdgmnprt])\1(ed|ing)$/.test(l)) add(l.replace(/([bdgmnprt])\1(ed|ing)$/, '$1'));
    if (/ly$/.test(l)) add(l.slice(0, -2));
    if (/(er|est)$/.test(l)) { add(l.replace(/(er|est)$/, '')); add(l.replace(/(er|est)$/, 'e')); }
    if (/'s$/.test(l)) add(l.slice(0, -2));
  }
  return [...new Set(out)];
}

/* ---------------- 공통 ---------------- */

async function getJSON(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    // 위키미디어는 브라우저 앱에 Api-User-Agent 로 앱 이름을 밝히도록 요청한다
    const headers = /wiktionary\.org/.test(url) ? { 'Api-User-Agent': 'HanjeolReader/0.2 (https://github.com/Jason5264-creator/hanjeol-reader)' } : {};
    const res = await fetch(url, { signal: ctl.signal, headers });
    if (res.status === 404) return null;
    if (res.status === 429) throw new Error(tl('사전 서버에 요청이 많습니다. 잠시 뒤 다시 해 보세요'));
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}


/* ---------------- 위키낱말사전 (한국어판 · 영어판 공통) ---------------- */

// 한 요청에 글 전체를 받을 수 있는 낱말은 하나뿐이므로
// ① 후보들 중 실제로 있는 표제어를 먼저 고르고 ② 그 낱말의 본문을 받는다
const WIKT_API = host => `https://${host}/w/api.php?action=query&format=json&formatversion=2&origin=*&redirects=1`;

async function wiktionaryPage(host, cands) {
  let title = cands[0];
  if (cands.length > 1) {
    const q = await getJSON(WIKT_API(host) + '&titles=' + encodeURIComponent(cands.slice(0, 20).join('|')));
    const pages = q?.query?.pages || [];
    const map = {};
    for (const n of q?.query?.normalized || []) map[n.from] = n.to;
    for (const r of q?.query?.redirects || []) map[r.from] = r.to;
    const exists = new Set(pages.filter(p => !p.missing && !p.invalid).map(p => p.title));
    title = cands.map(c => map[map[c]] || map[c] || c).find(t => exists.has(t));
    if (!title) return null;
  }
  const data = await getJSON(WIKT_API(host) + '&prop=extracts&explaintext=1&exsectionformat=wiki&titles=' + encodeURIComponent(title));
  const page = (data?.query?.pages || [])[0];
  if (!page || page.missing || !page.extract) return null;
  return page;
}

const KO_LANG_HEAD = { en: '영어', ko: '한국어' };
const KO_SKIP = /^(번역|참고 ?문헌|외부 ?링크|같이 ?보기|관련 ?어휘|파생어|합성어|하위어|상위어|참조|각주|출처|어원|활용)$/;
const EN_LANG_HEAD = { en: 'English', ko: 'Korean', ja: 'Japanese', zh: 'Chinese' };
const EN_SKIP = /^(Etymology( \d+)?|Pronunciation|References|Further reading|See also|Anagrams|Translations|Derived terms|Related terms|Descendants|Alternative forms|Usage notes|Hypernyms|Hyponyms|Coordinate terms|Compounds|Conjugation|Inflection|Declension|Quotations|Notes|Gallery|Statistics|Collocations|Idioms|Proverbs|Phrases)$/;

async function koWiktionary(cands, lang) {
  const page = await wiktionaryPage('ko.wiktionary.org', cands);
  if (!page) return null;
  const items = parseWiktExtract(page.extract, KO_LANG_HEAD[lang], KO_SKIP);
  if (!items.length) return null;
  return { word: page.title, items, link: `https://ko.wiktionary.org/wiki/${encodeURIComponent(page.title)}` };
}

// langCode: 그 언어 부분만 (없으면 모든 언어)
async function enWiktionary(cands, langCode) {
  if (typeof cands === 'string') cands = [cands];
  const page = await wiktionaryPage('en.wiktionary.org', cands);
  if (!page) return null;
  const items = parseWiktExtract(page.extract, EN_LANG_HEAD[langCode] || null, EN_SKIP);
  if (!items.some(i => i.text)) return null;
  return { word: page.title, items, link: `https://en.wiktionary.org/wiki/${encodeURIComponent(page.title)}` };
}

// "== 영어 ==\n=== 동사 ===\n..." 에서 원하는 언어 부분만 뽑아 [{ head } | { text }] 로
function parseWiktExtract(extract, langHead, skipRe) {
  const out = [];
  let inLang = !langHead;
  let skip = false;
  for (const raw of extract.split('\n')) {
    const line = raw.trim();
    const h = line.match(/^(=+)\s*(.*?)\s*=+$/);
    if (h) {
      const level = h[1].length;
      const name = h[2].replace(/\s+/g, ' ');
      if (level <= 2) {
        inLang = !langHead || name.replace(/\s/g, '') === langHead.replace(/\s/g, '');
        skip = false;
        if (inLang && !langHead) out.push({ head: name, lang: true });
        continue;
      }
      if (!inLang) continue;
      skip = skipRe.test(name);
      if (!skip) out.push({ head: name });
      continue;
    }
    if (!inLang || skip || !line) continue;
    const text = line.replace(/^[#*:;]+\s*/, '');
    if (!text) continue;
    // 영어 예문 + 한국어 번역 줄 ("He is reading a newspaper. 그는 신문을 읽고 있다.") → 앞 뜻의 예문으로
    const prev = out[out.length - 1];
    if (/^[A-Z"“'][^가-힣]*[.!?]["”']?\s+.*[가-힣]/.test(text) && prev?.text) {
      if (!prev.example) prev.example = text;
      continue;
    }
    out.push({ text });
  }
  // 내용 없는 제목 빼기: 제목 뒤에 다음 언어 제목이 나오기 전까지 글이 하나도 없으면 뺀다
  const keep = out.map((x, i) => {
    if (x.text) return true;
    for (let j = i + 1; j < out.length && !out[j].lang; j++) if (out[j].text) return true;
    return false;
  });
  const cleaned = out.filter((_, i) => keep[i]);
  // 같은 제목이 연달아 나오면 하나만
  return cleaned.filter((x, i) => !(x.head && cleaned[i + 1]?.head === x.head)).slice(0, 40);
}

/* ---------------- Free Dictionary API (영영) ---------------- */

async function freeDictionary(word) {
  const data = await getJSON('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word.toLowerCase()));
  if (!Array.isArray(data) || !data.length) return null;
  const items = [];
  const phon = data.map(e => e.phonetic || e.phonetics?.find(p => p.text)?.text).find(Boolean);
  const audio = data.flatMap(e => e.phonetics || []).map(p => p.audio).find(Boolean);
  for (const entry of data) {
    for (const m of entry.meanings || []) {
      items.push({ head: m.partOfSpeech });
      for (const d of (m.definitions || []).slice(0, 5)) {
        items.push({ text: d.definition, example: d.example });
      }
      if (m.synonyms?.length) items.push({ text: tl('비슷한 말: ') + m.synonyms.slice(0, 6).join(', '), small: true });
    }
  }
  return {
    word: data[0].word, phonetic: phon, audio, items: items.slice(0, 40),
    link: data[0].sourceUrls?.[0] || `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}`,
  };
}

/* ---------------- 바깥 사전 바로가기 ---------------- */

export function externalLinks(word, lang) {
  const q = encodeURIComponent(word);
  const links = [];
  if (lang === 'en') {
    links.push([tl('네이버 영어사전'), `https://en.dict.naver.com/#/search?query=${q}`]);
    links.push([tl('다음 사전'), `https://dic.daum.net/search.do?q=${q}&dic=eng`]);
    links.push(['Cambridge', `https://dictionary.cambridge.org/dictionary/english/${q}`]);
  } else if (lang === 'ko') {
    links.push([tl('표준국어대사전'), `https://stdict.korean.go.kr/search/searchResult.do?searchKeyword=${q}`]);
    links.push([tl('우리말샘'), `https://opendict.korean.go.kr/search/searchResult?query=${q}`]);
    links.push([tl('네이버 국어사전'), `https://ko.dict.naver.com/#/search?query=${q}`]);
    links.push([tl('네이버 한영'), `https://en.dict.naver.com/#/search?query=${q}`]);
  } else {
    links.push([tl('위키낱말사전'), `https://ko.wiktionary.org/wiki/${q}`]);
    links.push([tl('네이버 사전'), `https://dict.naver.com/search.dict?query=${q}`]);
  }
  return links;
}

/* ---------------- 찾기 (결과가 오는 대로 onPart 호출) ---------------- */

// enabled: { koWikt, freeDict, enWikt } 켜고 끄기
export async function lookup(rawWord, enabled, onPart) {
  const cands = candidates(rawWord);
  if (!cands.length) return;
  const lang = wordLang(cands[0]);
  const key = lang + ':' + cands[0];
  const cached = cache.get(key);
  if (cached) { cached.forEach(p => onPart(p)); return; }

  const parts = [];
  const emit = p => { parts.push(p); onPart(p); };
  const run = async (id, label, fn) => {
    try {
      const r = await fn();
      emit({ id, label, result: r });
      return r;
    } catch (e) {
      emit({ id, label, error: navigator.onLine === false ? tl('인터넷에 연결되어 있지 않습니다') : e.name === 'AbortError' ? tl('응답이 없습니다 (시간 초과)') : /요청이 많|busy/.test(e.message) ? e.message : e.name === 'TypeError' ? tl('사전 서버에 연결하지 못했습니다. 잠시 뒤 다시 해 보세요') : tl('불러오지 못했습니다 (') + e.message + ')' });
      return null;
    }
  };

  // 위키낱말사전에서 원형을 먼저 찾고, 그 원형으로 다른 사전도 찾는다
  let base = lang === 'en' ? cands.find(c => /^[a-z]/.test(c)) || cands[0] : cands[0];
  const jobs = [];
  if (lang === 'en') {
    if (enabled.koWikt) {
      const r = await run('koWikt', tl('영한 · 위키낱말사전'), () => koWiktionary(cands, 'en'));
      if (r) base = r.word;
    }
    if (enabled.freeDict) {
      jobs.push(run('freeDict', tl('영영 · Free Dictionary'), async () => {
        for (const c of [base, ...cands.slice(1)].filter((v, i, a) => a.indexOf(v) === i).slice(0, 4)) {
          const r = await freeDictionary(c);
          if (r) return r;
        }
        // 없으면 영어 위키낱말사전으로
        return enabled.enWikt ? enWiktionary([base, ...cands], 'en') : null;
      }));
    } else if (enabled.enWikt) {
      jobs.push(run('enWikt', tl('영영 · 영어 위키낱말사전'), () => enWiktionary([base, ...cands], 'en')));
    }
  } else if (lang === 'ko') {
    if (enabled.koWikt) {
      const r = await run('koWikt', tl('국어 · 위키낱말사전'), () => koWiktionary(cands, 'ko'));
      if (r) base = r.word;
    }
    if (enabled.enWikt) {
      jobs.push(run('enWikt', tl('한영 · 영어 위키낱말사전'), () =>
        enWiktionary([base, ...cands].filter((v, i, a) => a.indexOf(v) === i), 'ko')));
    }
  } else {
    if (enabled.enWikt) jobs.push(run('enWikt', tl('영어 위키낱말사전'), () => enWiktionary(cands, null)));
    if (enabled.koWikt) jobs.push(run('koWikt', tl('위키낱말사전'), () => koWiktionary(cands, null)));
  }
  await Promise.all(jobs);
  if (parts.some(p => p.result)) cache.set(key, parts);
  return { lang, base };
}
