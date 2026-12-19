// 내 목소리 녹음 (구절마다 한 토막씩)
import { tl } from './i18n.js';

export const recSupported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

function pickMime() {
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported?.(t)) return t;
  }
  return '';
}

const MIN_MS = 600;            // 이보다 짧으면 버림 (실수로 톡 친 경우)
const MAX_MS = 3 * 60 * 1000;  // 한 토막 최대 3분

export class VerseRecorder {
  constructor() {
    this.stream = null;
    this.rec = null;
    this.chunks = [];
    this.meta = null;
    this.t0 = 0;
    this.analyser = null;
    this.ctx = null;
    this.mime = '';
  }

  async open() {
    if (this.stream) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      throw new Error(e.name === 'NotAllowedError'
        ? tl('마이크 사용이 허용되지 않았습니다. 브라우저 설정에서 마이크를 허용해 주세요.')
        : tl('마이크를 열지 못했습니다 (') + (e.message || e.name) + ')');
    }
    this.mime = pickMime();
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 512;
      src.connect(this.analyser);
    } catch { this.analyser = null; }
  }

  get recording() { return !!this.rec && this.rec.state === 'recording'; }

  elapsed() { return this.recording ? Date.now() - this.t0 : 0; }

  // 마이크 소리 크기 0~1 (녹음 중 표시용)
  level() {
    if (!this.analyser) return 0;
    const buf = new Uint8Array(this.analyser.fftSize);
    this.analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
    return Math.min(1, Math.sqrt(sum / buf.length) * 4);
  }

  start(meta, onAutoStop) {
    if (!this.stream) throw new Error(tl('마이크가 열려 있지 않습니다'));
    this.chunks = [];
    this.meta = meta;
    const rec = this.mime ? new MediaRecorder(this.stream, { mimeType: this.mime }) : new MediaRecorder(this.stream);
    this.rec = rec;
    rec.ondataavailable = e => { if (e.data?.size) this.chunks.push(e.data); };
    rec.start(1000);
    this.t0 = Date.now();
    clearTimeout(this.maxTimer);
    this.maxTimer = setTimeout(() => onAutoStop?.(), MAX_MS);
  }

  // 지금 토막을 끝내고 { blob, duration, meta, mime } (너무 짧으면 null)
  stop() {
    clearTimeout(this.maxTimer);
    const rec = this.rec;
    if (!rec || rec.state === 'inactive') return Promise.resolve(null);
    const duration = Date.now() - this.t0;
    const meta = this.meta;
    this.rec = null;
    return new Promise(resolve => {
      rec.onstop = () => {
        const type = rec.mimeType || this.mime || 'audio/webm';
        const blob = new Blob(this.chunks, { type });
        this.chunks = [];
        resolve(duration < MIN_MS || !blob.size ? null : { blob, duration, meta, mime: type });
      };
      try { rec.stop(); } catch { resolve(null); }
    });
  }

  close() {
    clearTimeout(this.maxTimer);
    try { if (this.rec && this.rec.state !== 'inactive') this.rec.stop(); } catch {}
    this.rec = null;
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    try { this.ctx?.close(); } catch {}
    this.ctx = null;
    this.analyser = null;
  }
}

export function fmtTime(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function fileExt(mime) {
  if (/mpeg|mp3/.test(mime)) return 'mp3';
  if (/wav/.test(mime)) return 'wav';
  if (/mp4|aac|m4a/.test(mime)) return 'm4a';
  if (/ogg/.test(mime)) return 'ogg';
  return 'webm';
}
