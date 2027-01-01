// 離線：全部檔案先抓齊才算裝好；之後一律從 iPad 上讀。
// 版本號由 tools/stamp.js 依內容產生，內容有變才會更新。
const VERSION = '343215f62c';
const FILES = ['./', 'index.html', 'style.css', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'js/main.js', 'js/fields.js', 'js/model.js', 'js/db.js', 'js/zip.js', 'js/backup.js', 'js/images.js', 'js/stamps.js', 'js/shape.js', 'js/kit.js', 'js/merge.js', 'js/report.js', 'js/xlsx.js', 'js/scan.js', 'js/scanui.js', 'js/monitor.js', 'js/demo.js', 'js/ocr-worker.js', 'js/form.js', 'js/ctc.js', 'js/trad.js', 'ocr/cmaps/90ms-RKSJ-H.bcmap', 'ocr/cmaps/Adobe-CNS1-UCS2.bcmap', 'ocr/cmaps/Adobe-GB1-UCS2.bcmap', 'ocr/cmaps/Adobe-Japan1-UCS2.bcmap', 'ocr/cmaps/B5pc-H.bcmap', 'ocr/cmaps/ETen-B5-H.bcmap', 'ocr/cmaps/ETenms-B5-H.bcmap', 'ocr/cmaps/GBK-EUC-H.bcmap', 'ocr/cmaps/GBK2K-H.bcmap', 'ocr/cmaps/HKscs-B5-H.bcmap', 'ocr/cmaps/UniCNS-UCS2-H.bcmap', 'ocr/cmaps/UniCNS-UTF16-H.bcmap', 'ocr/cmaps/UniCNS-UTF8-H.bcmap', 'ocr/cmaps/UniGB-UCS2-H.bcmap', 'ocr/cmaps/UniGB-UTF16-H.bcmap', 'ocr/cmaps/UniJIS-UCS2-H.bcmap', 'ocr/cmaps/UniJIS-UTF16-H.bcmap']; // cmaps：PDF 裡沒有附字型的中文字要靠它才畫得出來
const CACHE = `vfx-log-${VERSION}`;
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('vfx-log-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('message', e => { if (e.data === 'go') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (e.request.url.endsWith('?fresh')) return; // 重新下載辨識檔：一定要去網路上拿
  if (new URL(e.request.url).pathname.includes('/ocr/')) return e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request))); // 手寫辨識檔：第一次用時才下載，不跟著每次更新重抓
  e.respondWith(caches.open(CACHE).then(async c => (await c.match(e.request, { ignoreSearch: true })) || (e.request.mode === 'navigate' ? await c.match('index.html') : null) || fetch(e.request)));
});
