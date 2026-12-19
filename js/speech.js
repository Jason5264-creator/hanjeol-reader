// 읽어주기(음성 합성) · 내가 읽기(음성 인식) 도우미
// 둘 다 브라우저 내장 Web Speech API 를 쓴다 (추가 설치·가입 없음).
import { tl } from './i18n.js';

/* ---------------- 언어 판별 ---------------- */

export function verseLang(text) {
  const ko = (text.match(/[가-힣]/g) || []).length;
  const en = (text.match(/[A-Za-z]/g) || []).length;
  if (!ko && !en) return 'ko';
  // 한글 1글자 ≈ 영어 2~3글자 분량
  return ko * 2.5 >= en ? 'ko' : 'en';
}

export const LANG_TAG = { ko: 'ko-KR', en: 'en-US' };

/* ---------------- 읽어주기 (speechSynthesis) ---------------- */

export const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;

export function voicesFor(lang) {
  if (!ttsSupported) return [];
  const tag = LANG_TAG[lang] || lang;
  return speechSynthesis.getVoices().filter(v => v.lang.replace('_', '-').toLowerCase().startsWith(tag.slice(0, 2).toLowerCase()));
}

export function onVoicesReady(fn) {
  if (!ttsSupported) return;
  if (speechSynthesis.getVoices().length) fn();
  speechSynthesis.addEventListener?.('voiceschanged', fn);
}

// 한 구절 읽기. 끝나면 onEnd(true), 중간에 멈추면 onEnd(false)
// onWord(시작, 끝): 지금 읽는 낱말 (지원하는 목소리만)
export function speakVerse(text, { lang, rate = 1, voiceURI, onWord, onEnd }) {
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = LANG_TAG[lang] || 'ko-KR';
  u.rate = rate;
  const voice = voicesFor(lang).find(v => v.voiceURI === voiceURI) || defaultVoice(lang);
  if (voice) u.voice = voice;
  let finished = false;
  const done = ok => { if (!finished) { finished = true; onEnd?.(ok); } };
  u.onboundary = e => {
    if (e.name && e.name !== 'word') return;
    const start = e.charIndex;
    let end = e.charLength ? start + e.charLength : start;
    if (!e.charLength) {
      const m = text.slice(start).match(/^[^\s.,!?;:"“”'‘’()\[\]]+/);
      end = start + (m ? m[0].length : 1);
    }
    onWord?.(start, end);
  };
  u.onend = () => done(true);
  u.onerror = e => done(e.error === 'interrupted' || e.error === 'canceled' ? false : true);
  speechSynthesis.speak(u);
  return { cancel: () => { finished = true; speechSynthesis.cancel(); } };
}

function defaultVoice(lang) {
  const vs = voicesFor(lang);
  // 기기 안 목소리(오프라인)를 먼저, 그다음 기본값
  return vs.find(v => v.localService && v.default) || vs.find(v => v.localService) || vs.find(v => v.default) || vs[0] || null;
}

/* ---------------- 내가 읽기 (SpeechRecognition) ---------------- */

const SR = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
export const sttSupported = !!SR;

// 비교용으로 글자만 남기기 (띄어쓰기·문장부호 없이, 소문자). map[i] = 원문에서의 위치
export function compress(text) {
  let s = '';
  const map = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/[\p{L}\p{N}]/u.test(ch)) { s += ch.toLowerCase(); map.push(i); }
  }
  return { s, map };
}

// 들은 말 R 이 구절 V 의 앞에서부터 어디까지를 읽은 것인지 (편집 거리 기반 정렬)
// → { j: 구절에서 읽은 글자 수, dist: 틀린 정도, i: 구절 끝까지 맞춘 경우 R 에서 쓴 글자 수 }
export function alignProgress(V, R) {
  const n = V.length, m = R.length;
  if (!n) return { j: 0, dist: 0, i: 0 };
  if (!m) return { j: 0, dist: 0, i: 0 };
  let prev = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  const lastCol = [n]; // lastCol[i] = 들은 말 앞 i 글자와 구절 전체의 거리
  for (let i = 1; i <= m; i++) {
    const cur = new Array(n + 1);
    cur[0] = i;
    const r = R[i - 1];
    for (let j = 1; j <= n; j++) {
      const sub = prev[j - 1] + (V[j - 1] === r ? 0 : 1);
      cur[j] = Math.min(sub, prev[j] + 1, cur[j - 1] + 1);
    }
    lastCol.push(cur[n]);
    prev = cur;
  }
  // 들은 말 전체에 가장 잘 맞는 구절 앞부분 (같으면 더 긴 쪽)
  let bestJ = 0, bestD = prev[0];
  for (let j = 1; j <= n; j++) if (prev[j] <= bestD) { bestD = prev[j]; bestJ = j; }
  // 구절 전체에 가장 잘 맞는 들은 말 앞부분 (다음 구절로 넘길 나머지 계산용)
  let bestI = m, bestDi = lastCol[m];
  for (let i = 0; i <= m; i++) if (lastCol[i] < bestDi) { bestDi = lastCol[i]; bestI = i; }
  // 전혀 다른 말을 들었으면 읽은 것으로 치지 않음
  if (bestD > Math.max(2, bestJ * 0.45)) bestJ = 0;
  return { j: bestJ, dist: bestD, i: bestI, distFull: bestDi };
}

// 구절을 다 읽었다고 볼 것인가
export function verseComplete(V, a) {
  const n = V.length;
  if (!n) return true;
  // 들은 말의 어떤 앞부분이 구절 전체와 거의 같으면 (인식 오류 25%까지 허용)
  return a.distFull <= Math.max(1, Math.round(n * 0.25));
}

// 계속 듣기: 브라우저가 말이 끊기면 멈추므로 자동으로 다시 시작
export class Listener {
  constructor({ onText, onState, onError }) {
    this.onText = onText;     // (지금까지 들은 글자 압축본, 마지막으로 들은 문장 원문)
    this.onState = onState;
    this.onError = onError;
    this.active = false;
    this.lang = 'ko';
    this.prevFinal = '';      // 이전 세션들에서 확정된 말 (압축)
    this.rec = null;
  }

  start(lang) {
    if (!SR) return false;
    this.active = true;
    this.lang = lang;
    this._open();
    return true;
  }

  setLang(lang) {
    if (lang === this.lang) return;
    this.lang = lang;
    if (this.active && this.rec) { this._switching = true; try { this.rec.stop(); } catch {} }
  }

  _open() {
    const rec = new SR();
    this.rec = rec;
    rec.lang = LANG_TAG[this.lang] || 'ko-KR';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let sessionFinal = '';
    rec.onresult = e => {
      let fin = '', interim = '', lastRaw = '';
      for (let k = 0; k < e.results.length; k++) {
        const t = e.results[k][0].transcript;
        if (e.results[k].isFinal) fin += t; else interim += t;
        lastRaw = t;
      }
      sessionFinal = compress(fin).s;
      this.onText(this.prevFinal + sessionFinal + compress(interim).s, lastRaw);
    };
    rec.onstart = () => this.onState?.('listening');
    rec.onerror = e => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.active = false;
        this.onError?.(tl('마이크 사용이 허용되지 않았습니다. 브라우저 설정에서 마이크를 허용해 주세요.'));
      } else if (e.error === 'network') {
        this.onError?.(tl('음성 인식 서버에 연결하지 못했습니다 (인터넷 연결 필요)'));
      } else if (e.error === 'language-not-supported') {
        this.onError?.(tl('이 기기에서 지원하지 않는 언어입니다'));
        this.active = false;
      }
    };
    rec.onend = () => {
      this.prevFinal += sessionFinal;
      sessionFinal = '';
      if (this.active) {
        // 잠깐 쉬었다가 다시 듣기 (너무 빨리 다시 열면 오류가 나는 브라우저가 있음)
        setTimeout(() => { if (this.active) { try { this._open(); } catch {} } }, this._switching ? 50 : 250);
        this._switching = false;
      } else {
        this.onState?.('stopped');
      }
    };
    try { rec.start(); } catch (e) { this.onError?.(tl('음성 인식을 시작하지 못했습니다')); }
  }

  stop() {
    this.active = false;
    try { this.rec?.abort(); } catch {}
    this.rec = null;
  }
}

/* ---------------- 화면 꺼짐 방지 ---------------- */

let wakeLock = null;
export async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch { /* 지원하지 않거나 거부됨: 무시 */ }
}
