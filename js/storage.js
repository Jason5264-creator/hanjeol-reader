// 읽던 위치·설정·필기(localStorage) + 최근 문서 파일(IndexedDB)

const P = 'hanjeol:';

export function load(key, fallback) {
  try {
    const v = localStorage.getItem(P + key);
    return v == null ? fallback : JSON.parse(v);
  } catch { return fallback; }
}

export function save(key, value) {
  try { localStorage.setItem(P + key, JSON.stringify(value)); }
  catch (e) { console.warn('저장 실패', e); }
}

export function remove(key) { localStorage.removeItem(P + key); }

export async function docId(file) {
  // 이름·크기·앞부분 내용으로 문서를 구분 (같은 파일을 다시 열면 필기가 이어짐)
  const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  let h = 2166136261 >>> 0;
  for (let i = 0; i < head.length; i++) { h ^= head[i]; h = Math.imul(h, 16777619) >>> 0; }
  return `${file.size.toString(36)}-${h.toString(36)}`;
}

/* ---------- IndexedDB: 최근 문서 ---------- */

let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('hanjeol-reader', 3);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('recordings')) {
          const st = d.createObjectStore('recordings', { keyPath: 'id' });
          st.createIndex('docId', 'docId');
        }
        if (!d.objectStoreNames.contains('assets')) d.createObjectStore('assets', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbPromise = null; reject(req.error); };
    });
  }
  return dbPromise;
}

function tx(mode, fn, storeName = 'files') {
  return db().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(storeName, mode);
    const store = t.objectStore(storeName);
    const r = fn(store);
    t.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
    t.onerror = () => reject(t.error);
  }));
}

const MAX_RECENT = 12;

export async function addRecent(id, file) {
  try {
    await tx('readwrite', s => s.put({ id, name: file.name, size: file.size, time: Date.now(), blob: file }));
    const all = await listRecent();
    for (const old of all.slice(MAX_RECENT)) await removeRecent(old.id);
  } catch (e) { console.warn('최근 문서 저장 실패', e); }
}

export async function listRecent() {
  try {
    const all = await tx('readonly', s => s.getAll());
    return (all || []).sort((a, b) => b.time - a.time);
  } catch { return []; }
}

export async function getRecent(id) {
  return tx('readonly', s => s.get(id));
}

export async function removeRecent(id) {
  await tx('readwrite', s => s.delete(id));
}

/* ---------- IndexedDB: 내 목소리 녹음 ---------- */
// { id: "문서id|구절키", docId, key, doc, text, blob, mime, duration, time }

/* ---------- 그 밖의 파일 (배경 사진 등) ---------- */
export function saveAsset(id, blob) {
  return tx('readwrite', s => s.put({ id, blob, time: Date.now() }), 'assets');
}
export async function getAsset(id) {
  const r = await tx('readonly', s => s.get(id), 'assets');
  return r?.blob || null;
}
export function removeAsset(id) {
  return tx('readwrite', s => s.delete(id), 'assets');
}

export const recId = (docId, key) => `${docId}|${key}`;

export function saveRecording(rec) {
  return tx('readwrite', s => s.put({ ...rec, id: recId(rec.docId, rec.key), time: Date.now() }), 'recordings');
}

export function getRecording(docId, key) {
  return tx('readonly', s => s.get(recId(docId, key)), 'recordings');
}

export function removeRecording(docId, key) {
  return tx('readwrite', s => s.delete(recId(docId, key)), 'recordings');
}

// 이 문서에서 녹음이 있는 구절 키들
export async function recordingKeys(docId) {
  try {
    const keys = await tx('readonly', s => s.index('docId').getAllKeys(docId), 'recordings');
    return new Set((keys || []).map(k => k.slice(k.indexOf('|') + 1)));
  } catch { return new Set(); }
}

export async function recordingStats() {
  try {
    const all = await tx('readonly', s => s.getAll(), 'recordings');
    return { count: all.length, bytes: all.reduce((n, r) => n + (r.blob?.size || 0), 0) };
  } catch { return { count: 0, bytes: 0 }; }
}

// 녹음 전부 (docId 를 주면 그 문서 것만)
export async function allRecordings(docId) {
  return tx('readonly', s => (docId ? s.index('docId').getAll(docId) : s.getAll()), 'recordings');
}

// 녹음 하나를 그대로 넣기 (불러오기용 — 시각 유지)
export function putRecording(rec) {
  return tx('readwrite', s => s.put({ ...rec, id: recId(rec.docId, rec.key), time: rec.time || Date.now() }), 'recordings');
}

export function clearRecordings() {
  return tx('readwrite', s => s.clear(), 'recordings');
}
