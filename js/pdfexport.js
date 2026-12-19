// 원본 보기 필기를 PDF 로 내보내기
// - PDF 문서: 원래 PDF 를 그대로 두고, 필기한 쪽 위에 필기 그림(투명 PNG)만 얹는다 → 글자는 원래 품질 그대로
//   (암호가 걸렸거나 쪽이 돌려져 있어 그대로 얹기 어려우면 쪽마다 그림으로 다시 그린다)
// - 글 문서(워드·한글·글 파일 등): 원본 보기와 같은 비율로 A4 쪽에 글을 다시 배치하고 문단에 붙은 필기를 함께 그린다
import { tl } from './i18n.js';
import { InkLayer } from './ink.js';

let libPromise = null;
function loadPdfLib() {
  if (!libPromise) {
    libPromise = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = new URL('../vendor/pdf-lib.min.js', import.meta.url).href;
      el.onload = () => resolve(window.PDFLib);
      el.onerror = () => { libPromise = null; reject(new Error(tl('PDF 만들기 도구를 불러오지 못했습니다 (인터넷 연결 확인)'))); };
      document.head.appendChild(el);
    });
  }
  return libPromise;
}

const INK_ON_PAPER = '#1d1d1f';

// 흰 종이에서 안 보이는 밝은 색(흰 색연필, 어두운 배경의 글자색 등)은 짙게
function paperColor(c) {
  if (!c || c === 'fg') return INK_ON_PAPER;
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return c;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [n >> 16 & 255, n >> 8 & 255, n & 255];
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.82 ? '#3a3a3a' : c;
}

// canvas 위에 획들을 그린다. box: 획 좌표 0~1 의 기준 상자, origin: 캔버스 왼쪽 위의 좌표
function drawInk(canvas, strokes, box, origin, em) {
  const layer = new InkLayer(canvas, canvas);
  layer.dpr = 1;
  layer.scratch.width = canvas.width;
  layer.scratch.height = canvas.height;
  layer.origin = origin;
  layer.box = box;
  layer.em = em;
  for (const s of strokes) layer.drawStroke({ ...s, color: paperColor(s.color) });
}

const toBytes = (canvas, type, q) => new Promise((res, rej) =>
  canvas.toBlob(b => (b ? b.arrayBuffer().then(a => res(new Uint8Array(a))) : rej(new Error(tl('그림을 만들지 못했습니다')))), type, q));

/* ---------- PDF 문서 ---------- */

async function pdfWithInk(doc, origInk, progress) {
  const PDFLib = await loadPdfLib();
  const n = doc.pdf.numPages;
  const first = (await doc.pdf.getPage(1)).getViewport({ scale: 1 });
  const inked = [];
  for (let pn = 1; pn <= n; pn++) if (origInk['g' + pn]?.length) inked.push(pn);

  let out = null;
  try {
    out = await PDFLib.PDFDocument.load(await doc.pdf.getData(), { ignoreEncryption: true, updateMetadata: false });
    const pages = out.getPages();
    if (pages.length !== n || inked.some(pn => pages[pn - 1].getRotation().angle % 360)) out = null;
  } catch { out = null; }

  if (out) {
    const pages = out.getPages();
    let k = 0;
    for (const pn of inked) {
      progress(tl('필기 얹는 중… {0} / {1}쪽', [++k, inked.length]));
      const vp = (await doc.pdf.getPage(pn)).getViewport({ scale: 1 });
      const S = 3;   // 필기 그림 해상도 (pt 당 3픽셀)
      const cv = document.createElement('canvas');
      cv.width = Math.round(vp.width * S); cv.height = Math.round(vp.height * S);
      drawInk(cv, origInk['g' + pn], { left: 0, top: 0, width: cv.width, height: cv.height }, { left: 0, top: 0 },
        cv.width * first.width / (vp.width * 40));
      const img = await out.embedPng(await toBytes(cv, 'image/png'));
      const page = pages[pn - 1];
      const crop = page.getCropBox();
      page.drawImage(img, { x: crop.x, y: crop.y, width: crop.width, height: crop.height });
    }
    return out.save();
  }

  // 그대로 얹을 수 없으면: 쪽마다 그림으로
  out = await PDFLib.PDFDocument.create();
  for (let pn = 1; pn <= n; pn++) {
    progress(tl('쪽 그리는 중… {0} / {1}', [pn, n]));
    const page = await doc.pdf.getPage(pn);
    const vp1 = page.getViewport({ scale: 1 });
    const S = 2;
    const vp = page.getViewport({ scale: S });
    const cv = document.createElement('canvas');
    cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    if (origInk['g' + pn]?.length) {
      drawInk(cv, origInk['g' + pn], { left: 0, top: 0, width: cv.width, height: cv.height }, { left: 0, top: 0 },
        cv.width * first.width / (vp1.width * 40));
    }
    const img = await out.embedJpg(await toBytes(cv, 'image/jpeg', 0.9));
    out.addPage([vp1.width, vp1.height]).drawImage(img, { x: 0, y: 0, width: vp1.width, height: vp1.height });
  }
  return out.save();
}

/* ---------- 글 문서 ---------- */

// 원본 보기와 같은 규칙으로 줄 나누기: 띄어쓰기에서만 끊고(keep-all), 너무 긴 낱말은 글자 단위로
function wrapLines(ctx, text, width) {
  const fits = t => ctx.measureText(t).width <= width;
  const lines = [];
  for (const raw of String(text).split('\n')) {
    let line = '';
    for (const tok of raw.split(/(\s+)/).filter(Boolean)) {
      if (fits(line + tok)) { line += tok; continue; }
      if (/^\s+$/.test(tok)) { lines.push(line); line = ''; continue; }   // 줄 끝 띄어쓰기는 버림
      if (line) { lines.push(line.trimEnd()); line = ''; }
      if (fits(tok)) { line = tok; continue; }
      for (const ch of tok) {
        if (line && !fits(line + ch)) { lines.push(line); line = ''; }
        line += ch;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

async function textWithInk(contentEl, origInk, title, progress) {
  const PDFLib = await loadPdfLib();
  const PW = 595.28, PH = 841.89, S = 2;            // A4 (pt), 그림 배율
  const W = Math.round(PW * S), H = Math.round(PH * S);
  const M = Math.round(W * 0.08);                    // 여백
  const cw = W - 2 * M, ch = H - 2 * M;
  const paras = [...contentEl.children];
  const firstP = contentEl.querySelector('p');
  const cs = getComputedStyle(firstP || contentEl);
  const domW = firstP ? firstP.getBoundingClientRect().width : contentEl.clientWidth;
  const domF = parseFloat(cs.fontSize) || 18;
  const k = cw / domW;
  const F = domF * k;
  const LH = (parseFloat(cs.lineHeight) || domF * 1.8) * k;
  const family = cs.fontFamily || 'sans-serif';
  const meas = document.createElement('canvas').getContext('2d');

  // 1) 배치: 쪽 k 는 가상 세로좌표 [k*ch, (k+1)*ch)
  const items = [];   // { lines:[{t,y}], font, color, box?, key? }
  let y = 0;
  const pageEnd = v => (Math.floor(v / ch) + 1) * ch;
  for (const el of paras) {
    const head = el.classList.contains('pagehead');
    const f = head ? F * 0.75 : F, lh = head ? f * 1.6 : LH;
    if (head) y += F * 1.2;
    meas.font = `${f}px ${family}`;
    const lines = wrapLines(meas, el.textContent, cw);
    const h = lines.length * lh;
    // 한 쪽에 들어가는 문단은 쪽을 넘기지 않게
    if (h <= ch && y + h > pageEnd(y) && y % ch !== 0) y = pageEnd(y);
    const top = y;
    const ls = lines.map(t => {
      if (y + lh > pageEnd(y) && y % ch !== 0) y = pageEnd(y);
      const r = { t, y }; y += lh; return r;
    });
    items.push({
      lines: ls, font: `${f}px ${family}`, lh,
      color: head || el.classList.contains('skipped') ? '#8a8a8a' : '#111',
      key: el.dataset.p != null ? 'p' + el.dataset.p : null,
      box: { left: M, top, width: cw, height: y - top },
    });
    y += head ? F * 0.6 : F;   // 문단 사이 (1em)
  }
  const pages = Math.max(1, Math.ceil(y / ch));

  // 2) 쪽마다 그림으로
  const out = await PDFLib.PDFDocument.create();
  out.setTitle(title);
  for (let pi = 0; pi < pages; pi++) {
    progress(tl('쪽 만드는 중… {0} / {1}', [pi + 1, pages]));
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    const top = pi * ch, bottom = top + ch;
    ctx.textBaseline = 'middle';
    for (const it of items) {
      ctx.font = it.font; ctx.fillStyle = it.color;
      for (const l of it.lines) if (l.y >= top && l.y < bottom) ctx.fillText(l.t, M, M + (l.y - top) + it.lh / 2);
    }
    // 필기: 이 쪽에 걸친 문단의 획 (쪽 밖으로 나간 부분은 잘림)
    for (const it of items) {
      const strokes = it.key && origInk[it.key];
      if (!strokes?.length || it.box.top - ch > bottom || it.box.top + it.box.height + ch < top) continue;
      drawInk(cv, strokes, it.box, { left: 0, top: top - M }, F);
    }
    const img = await out.embedJpg(await toBytes(cv, 'image/jpeg', 0.9));
    out.addPage([PW, PH]).drawImage(img, { x: 0, y: 0, width: PW, height: PH });
    if (pi % 4 === 3) await new Promise(r => setTimeout(r));   // 화면이 멈추지 않게
  }
  return out.save();
}

export async function exportOriginalPdf({ doc, origInk, contentEl, title, progress = () => {} }) {
  const bytes = doc.kind === 'pdf'
    ? await pdfWithInk(doc, origInk || {}, progress)
    : await textWithInk(contentEl, origInk || {}, title, progress);
  return new Blob([bytes], { type: 'application/pdf' });
}
