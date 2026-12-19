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

function db() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('hanjeol-reader', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(mode, fn) {
  return db().then(d => new Promise((resolve, reject) => {
    const t = d.transaction('files', mode);
    const store = t.objectStore('files');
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
