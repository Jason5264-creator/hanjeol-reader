// 문단 → 구절(문장) 나누기
// mode: 'sentence' 문장 단위 / 'clause' 긴 문장은 쉼표 등에서 한 번 더 나눔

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
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  return [s, e];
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

// opts.skipPageNums: 쪽 번호·머리말·꼬리말은 구절로 만들지 않음 (원본 보기에는 그대로 있음)
export function segmentDocument(paragraphs, mode = 'sentence', opts = {}) {
  const skip = opts.skipPageNums !== false;
  const verses = [];
  paragraphs.forEach((para, p) => {
    if (skip && (para.skip || isPageNumber(para.text, !!para.margin))) return;
    let ranges = mergeFragments(para.text, sentenceRanges(para.text));
    if (mode === 'clause') ranges = ranges.flatMap(([s, e]) => splitClauses(para.text, s, e, 40));
    for (let [s, e] of ranges) {
      [s, e] = trimRange(para.text, s, e);
      const text = para.text.slice(s, e);
      // 글자·숫자가 하나도 없는 조각(●, ─── 같은 기호만)은 구절로 보여 주지 않음
      if (e <= s || !/[\p{L}\p{N}]/u.test(text)) continue;
      if (skip && isPageNumber(text)) continue;
      verses.push({ p, s, e, text });
    }
  });
  return verses;
}

// 원본 보기에서 흐리게 보여 줄 문단인가
export function isSkippedPara(para, opts = {}) {
  return opts.skipPageNums !== false && !!(para.skip || isPageNumber(para.text, !!para.margin));
}
