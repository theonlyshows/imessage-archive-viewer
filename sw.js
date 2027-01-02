// Service worker for the Messages Archive web app.
// 1. Offline shell: network first, cache fallback; same-origin only (Dropbox is never cached here).
// 2. Encrypted media: requests to __enc/<opaque>/<name> are answered from the encrypted archive (format IMA1),
//    decrypting only the chunks a Range request needs, so video and audio stream without a full download.
//    The page hands over the HKDF key (non-extractable), the Dropbox token and the mode; nothing is persisted.
var CACHE = 'shell-v5';
var SHELL = ['./', './index.html', './manifest.webmanifest', './apple-touch-icon.png', './icon-192.png', './icon-512.png', './icon.svg', './favicon-32.png', './favicon.ico'];
var V = null, HDR = {}, LINKS = {}, TE = new TextEncoder();
var MIME = {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',heic:'image/heic',mov:'video/quicktime',mp4:'video/mp4',m4v:'video/mp4',m4a:'audio/mp4',caf:'audio/x-caf',mp3:'audio/mpeg',aac:'audio/aac',wav:'audio/wav',amr:'audio/amr',pdf:'application/pdf'};
function mimeOf(name){ var e = String(name).split('.').pop().toLowerCase(); return MIME[e] || 'application/octet-stream'; }

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('message', function (e) {
  var d = e.data || {};
  if (d.type === 'vault') { V = d; }
  else if (d.type === 'lock') { V = null; HDR = {}; LINKS = {}; }
});
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== 'GET') return;
  var m = u.pathname.match(/\/__enc\/([0-9a-f]{32})\/([^\/]+)$/);
  if (m) { e.respondWith(serveEnc(e.request, m[1], decodeURIComponent(m[2]))); return; }
  // cache:'no-cache' revalidates with the server (ETag) instead of trusting the HTTP cache, so a new shell shows up on the next launch
  e.respondWith(fetch(e.request, {cache:'no-cache'}).then(function (r) {
    if (r.ok) { var copy = r.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, copy); }); }
    return r;
  }).catch(function () {
    return caches.match(e.request, { ignoreSearch: true }).then(function (r) { return r || caches.match('./index.html'); });
  }));
});

async function askVault(){
  var cs = await self.clients.matchAll({type:'window', includeUncontrolled:true});
  cs.forEach(function (c) { c.postMessage({type:'need-vault'}); });
  for (var i = 0; i < 50 && !V; i++) await new Promise(function (r) { setTimeout(r, 100); });
  return V;
}
function ivOf(i){ var iv = new Uint8Array(12); new DataView(iv.buffer).setUint32(8, i); return iv; }
async function fileKey(h){ var bits = await crypto.subtle.deriveBits({name:'HKDF', hash:'SHA-256', salt:h.id, info:TE.encode('imessage-archive/file')}, V.hkdf, 256); return crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['decrypt']); }
async function srcUrl(opq){
  if (V.mode === 'local') return V.base + 'o/' + opq.slice(0, 2) + '/' + opq;
  var l = LINKS[opq]; if (l && Date.now() < l.exp) return l.url;
  var r = await fetch('https://api.dropboxapi.com/2/files/get_temporary_link', {method:'POST', headers:{Authorization:'Bearer ' + V.token, 'Content-Type':'application/json'}, body: JSON.stringify({path: V.archive + '/o/' + opq.slice(0, 2) + '/' + opq})});
  if (r.status === 401) { V = null; if (!(await askVault())) throw new Error('locked'); return srcUrl(opq); }
  if (!r.ok) throw new Error('link ' + r.status + ' ' + (await r.text()).slice(0, 120));
  var j = await r.json(); LINKS[opq] = {url: j.link, exp: Date.now() + 3.5 * 3600e3}; return j.link;
}
async function fetchRange(url, a, b){
  var r = await fetch(url, {headers:{Range:'bytes=' + a + '-' + b}});
  if (r.status === 206) return r.arrayBuffer();
  if (r.status === 200) { var all = await r.arrayBuffer(); return all.slice(a, b + 1); }   // server ignored the range
  throw new Error('fetch ' + r.status);
}
async function header(opq){
  if (HDR[opq]) return HDR[opq];
  var buf = await fetchRange(await srcUrl(opq), 0, 32), v = new DataView(buf);
  if (buf.byteLength < 33 || v.getUint32(0) !== 0x494D4131 || v.getUint8(4) !== 1) throw new Error('not an encrypted archive file');
  return HDR[opq] = {cs: v.getUint32(5), len: Number(v.getBigUint64(9)), id: buf.slice(17, 33), aad: buf.slice(0, 33)};
}
async function serveEnc(req, opq, name){
  if (!V && !(await askVault())) return new Response('Archive is locked', {status:403});
  try {
    var h = await header(opq), key = await fileKey(h), len = h.len, cs = h.cs;
    var range = req.headers.get('Range'), a = 0, b = len - 1, status = 200;
    if (range) { var m = /bytes=(\d*)-(\d*)/.exec(range); if (m && (m[1] || m[2])) { if (m[1]) { a = +m[1]; b = m[2] ? Math.min(+m[2], len - 1) : len - 1; } else { a = Math.max(0, len - (+m[2])); b = len - 1; } status = 206; } }
    if (len === 0) return new Response(new Uint8Array(0), {status:200, headers:{'Content-Type':mimeOf(name), 'Content-Length':'0', 'Accept-Ranges':'bytes'}});
    if (a > b || a >= len) return new Response(null, {status:416, headers:{'Content-Range':'bytes */' + len}});
    var c0 = Math.floor(a / cs), c1 = Math.floor(b / cs), url = await srcUrl(opq), ci = c0, encSize = 33 + len + 16 * Math.ceil(len / cs);
    var stream = new ReadableStream({
      async pull(ctrl){
        if (ci > c1) { ctrl.close(); return; }
        var cn = Math.min(c1, ci + 3);                       // up to 4 chunks (4 MiB) per request
        var off = 33 + ci * (cs + 16), end = Math.min(33 + (cn + 1) * (cs + 16) - 1, encSize - 1);
        var buf = await fetchRange(url, off, end), o = 0;
        for (var i = ci; i <= cn; i++) {
          var plainLen = Math.min(cs, len - i * cs);
          var p = new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM', iv:ivOf(i), additionalData:h.aad}, key, buf.slice(o, o + plainLen + 16)));
          o += plainLen + 16;
          var ps = i * cs, s0 = Math.max(a, ps) - ps, s1 = Math.min(b, ps + plainLen - 1) - ps + 1;
          ctrl.enqueue(p.subarray(s0, s1));
        }
        ci = cn + 1;
      }
    });
    var hdrs = {'Content-Type': mimeOf(name), 'Accept-Ranges':'bytes', 'Content-Length': String(b - a + 1), 'Cache-Control':'no-store'};
    if (status === 206) hdrs['Content-Range'] = 'bytes ' + a + '-' + b + '/' + len;
    return new Response(stream, {status: status, headers: hdrs});
  } catch (err) { return new Response(String(err && err.message || err), {status: 502}); }
}
