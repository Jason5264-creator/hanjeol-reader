// 오프라인용 캐시: 한 번 열어 본 뒤에는 인터넷 없이도 동작
const VERSION = 'hanjeol-v0.21.0';   // js/app.js 의 APP_VERSION 과 같이 바꾼다
const SHELL = [
  './', 'index.html', 'css/style.css', 'manifest.webmanifest', 'icons/icon.svg',
  'js/app.js', 'js/parsers.js', 'js/segment.js', 'js/figures.js', 'js/translate.js', 'js/ink.js', 'js/lasso.js', 'js/storage.js', 'js/dict.js', 'js/wordbook.js', 'js/speech.js', 'js/recorder.js', 'js/csv.js', 'js/i18n.js', 'js/i18n-en.js', 'help.html',
  'vendor/jszip.min.js', 'vendor/cfb.min.js', 'vendor/pdf-lib.min.js', 'js/pdfexport.js',
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // 앱 파일: 네트워크 우선(새 버전 반영) → 실패하면 캐시
  e.respondWith(
    fetch(req, { cache: 'no-cache' })   // 브라우저 HTTP 캐시에 남은 옛 파일 대신 서버에 확인
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }))
  );
});

// 설정의 '업데이트' 단추: 기다리는 새 버전을 바로 쓰게
self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });
