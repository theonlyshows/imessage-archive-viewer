// node tests/favorites.mjs — favorites on a synthetic vault with a small fake Dropbox (revisions, conflicts, offline): stars on
// conversations, messages, photos and videos, the Favorites screen, private photos, two devices, and never losing the saved file.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = 8765 + Math.floor(Math.random() * 1000);
const PASS = 'test passphrase', mk = crypto.randomBytes(32), ARCHIVE = '/iMessage Archive Encrypted';
const hkdf = (salt, info) => Buffer.from(crypto.hkdfSync('sha256', mk, salt, info, 32));
const nameKey = hkdf(Buffer.alloc(0), 'imessage-archive/name');
const opq = l => { const n = crypto.createHmac('sha256', nameKey).update(l).digest('hex').slice(0, 32); return `${ARCHIVE}/o/${n.slice(0, 2)}/${n}`; };
function gcm(key, iv, aad, data) { const c = crypto.createCipheriv('aes-256-gcm', key, iv); c.setAAD(aad); return Buffer.concat([c.update(data), c.final(), c.getAuthTag()]); }
function enc(text) {   // IMA1, single chunk
  const d = Buffer.from(text), id = crypto.randomBytes(16), h = Buffer.alloc(33);
  h.write('IMA1', 0); h[4] = 1; h.writeUInt32BE(1048576, 5); h.writeBigUInt64BE(BigInt(d.length), 9); id.copy(h, 17);
  return Buffer.concat([h, gcm(hkdf(id, 'imessage-archive/file'), Buffer.alloc(12), h, d)]);
}
const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), iter = 1000;
const wrapped = { iv: iv.toString('base64'), ct: gcm(crypto.pbkdf2Sync(PASS, salt, iter, 32, 'sha256'), iv, Buffer.from('imessage-archive/mk'), mk).toString('base64') };
const keys = JSON.stringify({ salt: salt.toString('base64'), iter, mk_pw: wrapped, rec_salt: salt.toString('base64'), rec_iter: iter, mk_rec: wrapped });

import zlib from 'node:zlib';
const dec = buf => { const h = buf.subarray(0, 33), c = crypto.createDecipheriv('aes-256-gcm', hkdf(h.subarray(17, 33), 'imessage-archive/file'), Buffer.alloc(12)); c.setAAD(h); c.setAuthTag(buf.subarray(-16)); return Buffer.concat([c.update(buf.subarray(33, -16)), c.final()]).toString(); };
const files = {}; let rev = 0, offline = false, onUpload = null, fails = 0;
const put = (l, d) => { files[opq(l)] = { rev: 'r' + (++rev), buf: enc(d) }; };
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; };
const FAV = opq('viewer-favorites.json'), stored = () => files[FAV] ? JSON.parse(dec(files[FAV].buf)).items : {}, on = () => Object.entries(stored()).filter(([, v]) => v.on).map(([k]) => k).sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const pic = (i, w = 48, h2 = w) => {   // small PNG gradient, a different colour for each photo
    const raw = Buffer.alloc((w * 3 + 1) * h2), f = k => 128 + 100 * Math.sin(i * k); for (let y = 0; y < h2; y++) for (let x = 0; x < w; x++) [f(1.3), f(2.1), f(3.7)].forEach((c, k) => { raw[y * (w * 3 + 1) + 1 + x * 3 + k] = Math.min(255, Math.max(0, c + (y - 24) * 1.6 + ((x - 24) ** 2 + (y - 30) ** 2 < 150 ? 50 : 0))); });
    const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(8 + b.length); o.writeUInt32BE(d.length, 0); b.copy(o, 4); o.writeUInt32BE(zlib.crc32(b), 4 + b.length); return o; }, h = Buffer.alloc(13); h.writeUInt32BE(w, 0); h.writeUInt32BE(h2, 4); h[8] = 8; h[9] = 2;
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', h), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
const T0 = Date.UTC(2026, 11, 20, 12) / 1000, media = [], P = i => `raw/Attachments/${String(i).padStart(3, '0')}/IMG_${i}.${i === 2 ? 'MOV' : 'JPG'}`;
for (let i = 0; i < 90; i++) { media.push([i % 2, 1000 + i, T0 - i * 7200, encodeURIComponent(P(i)), i === 2 ? 'v' : 'i', P(i).split('/').pop()]); put(P(i), pic(i, 300, 400)); put('thumbs/' + P(i) + '.jpg', pic(i)); }
const C = ['bob.html', 'ann & co.html'], msg = (id, who, body, t = '9:14 AM') => `<div class="m ${who}" id="m${id}">${body}${t ? `<div class="t" title="2026-12-20 09:14:00">${t}</div>` : ''}</div>`;
const att = i => `<div class="att"><a href="../${P(i)}"><img src="../${P(i)}" alt="IMG_${i}"></a></div>`;
const html = b => `<html><body><main class="thread"><h2 class="year" id="y2026">2026</h2>${b}</main><footer class="foot">end</footer></body></html>`;
put('conversations/' + C[0], html(msg(1, 'them', '<div class="b">See you at the cabin</div>') + msg(2, 'me', '<div class="b">Bring Mason &lt;3</div>', '') + msg(1000, 'them', att(0)) + msg(1002, 'them', `<div class="att"><video src="../${P(2)}"></video></div>`) + msg(5, 'me', att(4) + '<div class="b">with words</div>')));
put('conversations/' + C[1], html(msg(7, 'them', '<div class="b">Hello</div>')));
put('search/meta.js', `ARCHIVE_META(${JSON.stringify({ conversations: [[C[0], 'Bob', '+1555', 5, T0 - 9e6, T0, 0], [C[1], 'Ann', '+1666', 1, T0 - 9e6, T0 - 50, 0]], messages: 6, media: media.length, shards: 1, media_shards: 1, first: T0 - 9e6, last: T0, generated: 'test' })});`);
put('search/shard-0001.js', `ARCHIVE_SHARD(1,${JSON.stringify([[0, 1, T0 - 500, 'Bob', 'See you at the cabin'], [0, 2, T0 - 400, 'Me', 'Bring Mason <3'], [0, 5, T0 - 300, 'Me', 'with words'], [1, 7, T0 - 50, 'Ann', 'Hello']])});`);
put('search/media-0001.js', `ARCHIVE_MEDIA(1,${JSON.stringify(media)});`);
const before = JSON.stringify(Object.entries(files).map(([k, v]) => [k, v.rev]));
const srv = spawn('python3', ['serve.py', String(port)], { cwd: root, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));
const browser = await chromium.launch(), cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
async function device(o) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', ...o });
  await ctx.addInitScript(() => { localStorage.setItem('dbx_tok', JSON.stringify({ access: 'x', exp: Date.now() + 1e9, refresh: 'x' })); localStorage.setItem('enc_bio_no', String(Date.now())); });
  await ctx.route(/dropboxapi\.com/, async route => {
    const q = route.request(), u = q.url(), no = () => route.fulfill({ status: 409, headers: cors, body: 'path/not_found/' });
    if (q.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
    if (u.includes('/files/upload')) {
      const a = JSON.parse(q.headers()['dropbox-api-arg']); if (offline) return route.abort();
      if (onUpload) { const f = onUpload; onUpload = null; f(); }
      const cur = files[a.path], ok = a.mode === 'overwrite' || (a.mode === 'add' ? !cur : cur && a.mode.update === cur.rev);
      if (!ok) return route.fulfill({ status: 409, headers: cors, body: 'path/conflict/file/' });
      files[a.path] = { rev: 'r' + (++rev), buf: q.postDataBuffer() }; return route.fulfill({ status: 200, headers: cors, json: { rev: files[a.path].rev } });
    }
    const dl = u.includes('/files/download'), p = dl ? JSON.parse(q.headers()['dropbox-api-arg']).path : (JSON.parse(q.postData() || '{}') || {}).path;
    if (p === ARCHIVE + '/keys.json') return route.fulfill({ status: 200, headers: cors, body: keys });
    if (offline && p === FAV) return route.abort();
    if (!files[p]) return no();
    return dl ? route.fulfill({ status: 200, headers: cors, body: files[p].buf }) : route.fulfill({ status: 200, headers: cors, json: { rev: files[p].rev } });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => check(false, 'page error: ' + e.stack));
  const unlock = async () => { await page.fill('#pv-a', PASS); await page.click('#pv button:has-text("Unlock")'); await page.waitForFunction(() => /conversations/.test(document.getElementById('stats').textContent)); await page.waitForTimeout(500); };
  await page.goto(`http://localhost:${port}/`); await unlock();
  return { ctx, page, unlock, go: async h => { await page.evaluate(h => { location.hash = h; }, h); await page.waitForTimeout(450); }, wait: () => page.waitForTimeout(450), starred: s => page.locator(s).evaluateAll(l => l.map(e => e.classList.contains('on'))) };
}
try {
  const a = await device({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }), p = a.page;
  check(!files[FAV], 'opening the archive writes nothing'); await a.go('#f'); check(/Nothing here yet/.test(await p.textContent('#f-none')), 'the empty screen says how to start'); await a.go('');
  await p.tap('#convs .rw >> nth=0 >> .star'); await a.wait(); check(same(on(), ['c:1']) && !(await p.isVisible('#conv')), 'star on a conversation row, without opening it'); check(/Favorites \(1\)/.test(await p.textContent('#favp')), 'the menu shows the count');
  await a.go('#c/' + encodeURIComponent(C[0])); check(same(await a.starred('#cv-fav'), [true]), 'the open conversation shows it too'); check(await p.locator('#thread .star').count() === 5, 'every message has a star, with or without a time line');
  await p.tap('#m2 .star'); await p.tap('#m1000 .star'); await p.tap('#m1002 .star'); await p.tap('#m5 .star'); await a.wait();
  const kp = i => 'p:' + P(i).toLowerCase(); check(same(on(), ['c:1', 'm:2', 'm:5', kp(0), kp(2)]), 'photo and video messages star the photo and video, messages with words star the message: ' + on());
  const m2 = stored()['m:2']; check(m2.x === 'Bring Mason <3' && m2.who === 'Me' && m2.ts === T0 - 400, 'the words, sender and time are kept with it');
  if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/fav-conv.png' });
  await a.go('#b/photos'); check(await p.locator('#b-body .tile.fav').count() === 1, 'photo grid shows the star');
  await p.tap('#b-body .tile >> nth=1'); await p.waitForSelector('#lbf'); await p.tap('#lbf'); await a.wait(); check(on().includes(kp(1)) && /\u2605/.test(await p.textContent('#lbf')), 'star in the photo view'); await p.tap('#lbx');
  await p.tap('#b-sel'); await p.tap('#b-body .tile >> nth=4'); await p.tap('#b-body .tile >> nth=5'); await p.tap('[data-s="fav"]'); await a.wait(); check(/2 added to favorites/.test(await p.textContent('#selbar')) && on().length === 8, 'many at once: ' + on().length);
  await p.tap('[data-s="fav"]'); await a.wait(); check(/2 removed/.test(await p.textContent('#selbar')) && on().length === 6, 'and off again');
  if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/fav-sel.png' });
  for (const w of [320, 390]) { await p.setViewportSize({ width: w, height: 844 }); const o = await p.evaluate(() => [...document.querySelectorAll('#selbar button')].filter(b => b.getBoundingClientRect().right > innerWidth || b.scrollWidth > b.clientWidth + 1).length); check(!o, 'selection bar fits at ' + w); } await p.tap('#b-sel');
  await a.go('#f'); check(await p.locator('#f-convs .row').count() === 1 && await p.locator('#f-media .tile').count() === 3 && await p.locator('#f-msgs .row').count() === 2, 'Favorites groups all three: ' + await p.textContent('#f-sub'));
  check(await p.locator('#f-media img').count() === 3, 'with thumbnails'); if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/fav-phone.png' });
  await p.tap('#f-media .tile >> nth=0'); await p.waitForSelector('#lbf'); check(await p.isVisible('#lbm img'), 'a photo opens from Favorites'); await p.tap('#lbx');
  await p.tap('#f-msgs .row >> nth=1'); await a.wait(); check(await p.locator('#m2.hit').count() === 1, 'a message opens in its conversation'); check(/Favorites/.test(await p.textContent('#conv .back')), 'and back leads to Favorites'); await p.tap('#conv .back'); await a.wait(); check(await p.isVisible('#fview'), 'it does');
  await p.tap('#f-pills a:has-text("Messages")'); await a.wait(); check(!(await p.isVisible('#fs-p')) && await p.isVisible('#fs-m'), 'pills narrow it to one group'); await a.go('#f');
  await p.tap('#f-msgs .star >> nth=0'); await a.wait(); check(!on().includes('m:5') && await p.locator('#f-msgs .row').count() === 2, 'unstarring keeps the row until the next visit'); await p.tap('#f-msgs .star >> nth=0'); await a.wait(); check(on().includes('m:5'), 'so it can be undone');
  // private
  await p.tap('#f-media .tile >> nth=0'); await p.waitForSelector('#lbp'); await p.tap('#lbp'); await p.fill('#pv-a', 'abcd'); await p.fill('#pv-b', 'abcd'); await p.click('#pv button:has-text("Save")'); await p.waitForTimeout(700); if (await p.isVisible('#pv')) await p.click('#pv button:has-text("Not now")'); await p.tap('#lbx'); await p.click('#fview .lockb'); await a.wait();
  check(await p.locator('#f-media .tile.priv').count() === 1, 'a private photo is blurred in Favorites'); await p.tap('#f-media .tile >> nth=0'); await p.waitForTimeout(200); check(await p.isVisible('#pv') && !(await p.isVisible('#lb')), 'and asks for the password'); await p.click('#pv button:has-text("Cancel")');
  await a.go('#b/photos'); await a.go('#f'); check(await p.locator('#f-media .tile.priv').count() === 1, 'also when the screen is drawn again');
  // a second device, and both changing things at the same moment
  const b = await device({ viewport: { width: 1180, height: 820 } }), q = b.page; await b.go('#f'); check(await q.locator('#f-media .tile').count() === 3 && await q.locator('#f-msgs .row').count() === 2, 'the second device shows the same favorites'); check(await q.locator('#f-media .tile.priv').count() === 1, 'and keeps private ones hidden');
  if (process.env.SHOTS) await q.screenshot({ path: process.env.SHOTS + '/fav-wide.png' });
  await b.go(''); onUpload = () => { const it = stored(); it['m:7'] = { on: 1, t: Date.now(), c: C[1], r: 7, ts: T0 - 50, who: 'Ann', x: 'Hello' }; put('viewer-favorites.json', JSON.stringify({ v: 1, items: it })); };
  await q.click('#convs .rw >> nth=1 >> .star'); await b.wait(); check(on().includes('c:7') && on().includes('m:7'), 'a save that collides with another device keeps both changes');
  await b.go('#c/' + encodeURIComponent(C[0])); await q.hover('#m2'); await q.click('#m2 .star'); await b.wait(); check(!on().includes('m:2'), 'removed on one device');
  await a.go(''); await p.tap('#convs .rw >> nth=1 >> .star'); await p.tap('#convs .rw >> nth=1 >> .star'); await a.wait(); check(!on().includes('m:2') && on().includes('c:1'), 'the other device does not bring it back');
  // offline: kept, encrypted, across a reload
  offline = true; await a.go('#c/' + encodeURIComponent(C[0])); await p.tap('#m1 .star'); await a.wait(); await a.go('#f'); check(/saved on this device/.test(await p.textContent('#f-note')), 'offline is said plainly');
  const plain = await p.evaluate(async () => { const db = await new Promise(r => { const o = indexedDB.open('imessage-archive', 1); o.onsuccess = () => r(o.result); }); const rec = await new Promise(r => { const g = db.transaction('files').objectStore('files').get('enc:viewer-favorites.json'); g.onsuccess = () => r(g.result); }); return new TextDecoder('latin1').decode(rec.buf).includes('cabin') || JSON.stringify(localStorage).includes('cabin'); }); check(!plain, 'the copy on the device is encrypted');
  await p.reload(); await a.unlock(); check(await p.locator('#f-msgs .row:has-text("cabin")').count() === 1, 'an offline change survives a reload'); offline = false; await p.evaluate(() => window.dispatchEvent(new Event('online'))); await a.wait(); check(on().includes('m:1') && await p.textContent('#f-note') === '', 'and is sent once back online');
  await p.evaluate(() => { location.hash = ''; }); await p.tap('#vlock'); check(!/cabin/.test(await p.evaluate(() => document.body.innerText + document.getElementById('fview').innerHTML)), 'locking clears the screen');
  // the archiver can rename every page: a contact is renamed, and an earlier conversation shifts the numbers. Ids and paths stay.
  const kept = { ...files }, R = ['c00002-robert.html', 'c00003-ann.html'], move = l => l.map(x => [x[0] + 1, ...x.slice(1)]);
  delete files[opq('conversations/' + C[0])]; delete files[opq('conversations/' + C[1])]; put('conversations/' + R[0], dec(kept[opq('conversations/' + C[0])].buf)); put('conversations/' + R[1], dec(kept[opq('conversations/' + C[1])].buf));
  put('search/meta.js', `ARCHIVE_META(${JSON.stringify({ conversations: [[C[0], 'Someone new', '+1999', 1, T0, T0, 0], [R[0], 'Robert', '+1555', 5, T0 - 9e6, T0, 0], [R[1], 'Ann', '+1666', 1, T0 - 9e6, T0 - 50, 0]], messages: 7, media: media.length, shards: 1, media_shards: 1, first: T0 - 9e6, last: T0, generated: 'later' })});`);
  put('search/shard-0001.js', `ARCHIVE_SHARD(1,${JSON.stringify([[0, 5000, T0, 'New', 'first message'], ...move([[0, 1, T0 - 500, 'Bob', 'See you at the cabin'], [0, 2, T0 - 400, 'Me', 'Bring Mason <3'], [0, 5, T0 - 300, 'Me', 'with words'], [1, 7, T0 - 50, 'Ann', 'Hello']])])});`); put('search/media-0001.js', `ARCHIVE_MEDIA(1,${JSON.stringify(move(media))});`);
  { const it = stored(); it['c:7'] = { ...it['c:7'], on: 1, t: Date.now() }; put('viewer-favorites.json', JSON.stringify({ v: 1, items: it })); }
  const was = on(), d = await device({ viewport: { width: 390, height: 844 } }), v = d.page; await d.go('#f');
  const names = await v.locator('#f-convs .name').allTextContents(); check(same(names.sort(), ['Ann', 'Robert']), 'after a rename the starred conversations are still the right ones: ' + names);
  await v.click('#f-msgs .row:has-text("cabin")'); await d.wait(); check(await v.locator('#m1.hit').count() === 1 && await v.textContent('#cv-title') === 'Robert' && same(await d.starred('#m1 .star, #cv-fav'), [true, true]), 'a starred message opens on the renamed page, with its stars');
  await d.go('#f'); await v.click('#f-media .tile >> nth=2'); await v.waitForSelector('#lbf'); check(/Robert/.test(await v.textContent('#lbc')), 'a starred photo names the right conversation'); await v.click('#lbx');
  check(same(on(), was), 'nothing had to be rewritten'); await d.go(''); check(same(await v.locator('#convs .rw').evaluateAll(l => l.filter(e => e.querySelector('.star.on')).map(e => e.querySelector('.name').textContent).sort()), ['Ann', 'Robert']), 'a new conversation that took over the old file name is not starred');
  await v.click('#convs .rw:has-text("Robert") .star'); await d.wait(); check(!on().includes('c:1') && on().includes('c:7'), 'and the star can be taken off under the new name');
  for (const k of Object.keys(files)) if (k !== FAV && !kept[k]) delete files[k]; for (const k of Object.keys(kept)) if (k !== FAV) files[k] = kept[k];
  // a file that cannot be read is never replaced
  const junk = Buffer.from('not an archive file, but thirty-three bytes long'); files[FAV] = { rev: 'bad', buf: junk }; const c = await device({ viewport: { width: 390, height: 844 } }); await c.page.click('#convs .star >> nth=0'); await c.wait(); check(files[FAV].buf === junk, 'an unreadable favorites file is left alone');
  delete files[FAV]; delete files[opq('viewer-private.json')]; check(JSON.stringify(Object.entries(files).map(([k, v]) => [k, v.rev]).sort()) === JSON.stringify(JSON.parse(before).sort()), 'no archive file was touched');
  await browser.close();
} finally { srv.kill(); }
console.log(fails ? `\n${fails} failing` : '\nall passing');
process.exit(fails ? 1 : 0);
