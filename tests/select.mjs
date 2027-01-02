// node tests/select.mjs — selecting many photos on a synthetic vault: tap, sideways drag, vertical swipe still scrolls, long press,
// edge scroll, month, select all, across years, bulk private, saving as share batches (phone) and as a zip (computer).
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

import fs from 'node:fs'; import os from 'node:os'; import zlib from 'node:zlib'; import { execFileSync } from 'node:child_process';
const files = {}; let rev = 0, downloads = [], uploads = 0;
const put = (l, text) => { files[opq(l)] = { rev: 'r' + (++rev), buf: enc(text), logical: l }; };
const T = 1797000000;
const meta = convs => `ARCHIVE_META(${JSON.stringify({ conversations: convs, messages: convs.length, media: 0, shards: 1, media_shards: 0, first: T, last: T, generated: 'test' })});`;
const conv = n => [n.toLowerCase() + '.html', n, '+1555', 1, T, T, 0];
const shard = rows => `ARCHIVE_SHARD(1,${JSON.stringify(rows)});`;

let fails = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; };
const srv = spawn('python3', ['serve.py', String(port)], { cwd: root, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));
try {
  const browser = await chromium.launch(), mk_ = o => browser.newContext({ serviceWorkers: 'block', ...o });
  const N = 700, OLD = 5, rows = [], T0 = Date.UTC(2026, 11, 20, 12) / 1000;
  const pic = (i, w = 48, h2 = w) => {   // small PNG gradient, a different colour for each photo
    const raw = Buffer.alloc((w * 3 + 1) * h2), f = k => 128 + 100 * Math.sin(i * k); for (let y = 0; y < h2; y++) for (let x = 0; x < w; x++) [f(1.3), f(2.1), f(3.7)].forEach((c, k) => { raw[y * (w * 3 + 1) + 1 + x * 3 + k] = Math.min(255, Math.max(0, c + (y - 24) * 1.6 + ((x - 24) ** 2 + (y - 30) ** 2 < 150 ? 50 : 0))); });
    const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(8 + b.length); o.writeUInt32BE(d.length, 0); b.copy(o, 4); o.writeUInt32BE(zlib.crc32(b), 4 + b.length); return o; }, h = Buffer.alloc(13); h.writeUInt32BE(w, 0); h.writeUInt32BE(h2, 4); h[8] = 8; h[9] = 2;
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', h), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
  for (let i = 0; i < N + OLD; i++) {
    const ts = i < N ? T0 - i * 3600 * 6 : T0 - 86400 * 400 - i, p = `raw/Attachments/${String(i).padStart(4, '0')}/IMG_${String(i % 50).padStart(4, '0')}.JPG`;
    rows.push([0, i + 1, ts, encodeURIComponent(p), 'i', 'IMG.JPG']); if (i !== 3) put(p, i === 5 ? pic(i, 900, 1600) : i === 6 ? pic(i, 1600, 700) : i === 7 ? pic(i, 500, 2400) : 'photo ' + i);
    put('thumbs/' + p + '.jpg', pic(i));
  }
  const other = ['v', 'a'].flatMap((k, j) => [T0 - 50, T0 - 86400 * 400].map((ts, i) => [0, 9000 + j * 10 + i, ts, encodeURIComponent(`raw/Attachments/x/${k}${i}.${k === 'v' ? 'MOV' : 'm4a'}`), k, k + i]));
  put('search/meta.js', `ARCHIVE_META(${JSON.stringify({ conversations: [conv('Bob')], messages: 1, media: rows.length, shards: 1, media_shards: 1, first: T0 - 86400 * 500, last: T0, generated: 'test' })});`);
  put('search/shard-0001.js', shard([[0, 1, T, 'Bob', 'hi'], ...[T0, T0 - 86400 * 400].map((ts, i) => [0, 8000 + i, ts, 'Bob', 'https://example.com/page' + i])]));
  put('search/media-0001.js', `ARCHIVE_MEDIA(1,${JSON.stringify([...rows, ...other])});`);
  async function session(o) {
  const ctx = await mk_(o);
  await ctx.addInitScript(() => {
    localStorage.setItem('dbx_tok', JSON.stringify({ access: 'x', exp: Date.now() + 1e9, refresh: 'x' }));
    localStorage.setItem('enc_bio_no', String(Date.now()));
  });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  await ctx.route(/dropboxapi\.com/, async route => {
    const q = route.request(), u = q.url();
    if (q.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
    if (u.includes('/files/upload')) { uploads++; return route.fulfill({ status: 200, headers: cors, json: {} }); }
    const p = u.includes('/files/download') ? JSON.parse(q.headers()['dropbox-api-arg']).path : (JSON.parse(q.postData() || '{}') || {}).path;
    if (u.includes('/files/download')) {
      if (p === ARCHIVE + '/keys.json') return route.fulfill({ status: 200, headers: cors, body: keys });
      if (files[p]) { downloads.push(files[p].logical); return route.fulfill({ status: 200, headers: cors, body: files[p].buf }); }
    }
    if (u.includes('/files/get_metadata') && files[p]) return route.fulfill({ status: 200, headers: cors, json: { rev: files[p].rev } });
    return route.fulfill({ status: 409, headers: cors, body: 'path/not_found/' });
  });
  const page = await ctx.newPage(), errs = [];
  page.on('pageerror', e => check(false, 'page error: ' + e.message));
  await page.addInitScript(() => { window.__sh = []; window.__mode = 'ok'; navigator.canShare = () => true; navigator.share = async d => { if (window.__mode !== 'ok') { const e = new Error('x'); e.name = window.__mode; window.__mode = 'ok'; throw e; } window.__sh.push(d.files.map(f => f.name)); }; });
  await page.goto(`http://localhost:${port}/`); await page.fill('#pv-a', PASS); await page.click('#pv button:has-text("Unlock")');
  await page.waitForFunction(() => /conversations/.test(document.getElementById('stats').textContent)); await page.evaluate(() => { location.hash = '#b/photos'; });
  await page.waitForSelector('#b-body .tile img'); await page.waitForTimeout(300);
  const x = { ctx, page,
    n: () => page.evaluate(() => { const m = document.querySelector('#selbar .n'); return m ? +(m.textContent.match(/^[\d,]+/) || ['0'])[0].replace(/,/g, '') : -1; }),
    sel: () => page.evaluate(() => [...document.querySelectorAll('#b-body .tile')].flatMap((t, i) => t.classList.contains('sel') ? [i] : [])),
    note: () => page.textContent('#selbar'), at: i => page.locator('#b-body .tile').nth(i).boundingBox().then(b => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })), act: a => page.click(`#selbar [data-s="${a}"]`) };
  return x; }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b), range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

  async function phone() {
    const { ctx, page, n, sel, note, at, act } = await session({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const cdp = await ctx.newCDPSession(page), touch = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
    const swipe = async (a, b, { hold = 0, end = true, steps = 12 } = {}) => { await touch('touchStart', a); if (hold) await page.waitForTimeout(hold); for (let i = 1; i <= steps; i++) { await touch('touchMove', { x: a.x + (b.x - a.x) * i / steps, y: a.y + (b.y - a.y) * i / steps }); await page.waitForTimeout(12); } if (end) { await touch('touchEnd'); await page.waitForTimeout(150); } };
    await page.tap('#b-body .tile >> nth=0'); await page.waitForTimeout(200); check(await page.isVisible('#lb'), 'without Select a tap still opens the photo'); await page.tap('#lbx');
    await page.tap('#b-sel'); check(await n() === 0, 'Select turns on the toolbar');
    await page.tap('#b-body .tile >> nth=1'); check(same(await sel(), [1]) && !(await page.isVisible('#lb')), 'a tap selects'); await page.waitForTimeout(400); await page.tap('#b-body .tile >> nth=1'); check(same(await sel(), []), 'a second tap deselects');
    await swipe(await at(0), await at(2)); check(same(await sel(), [0, 1, 2]), 'sideways drag selects a row: ' + await sel());
    await swipe(await at(3), { x: (await at(4)).x, y: (await at(4)).y }, { end: false }); const p7 = await at(10); await touch('touchMove', p7); await page.waitForTimeout(60); const wide = await sel(); await touch('touchMove', await at(4)); await page.waitForTimeout(60); const back = await sel(); await touch('touchEnd');
    check(same(wide, range(0, 10)) && same(back, range(0, 4)), 'dragging down adds rows, dragging back gives them up: ' + wide.length + ' -> ' + back.length);
    if (process.env.SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: process.env.SHOTS + '/select-phone.png' }); }
    await swipe(await at(0), await at(2)); check(same(await sel(), [3, 4]), 'a drag that starts on a selected photo deselects');
    const y0 = await page.evaluate(() => scrollY), c = await at(7); await swipe(c, { x: c.x, y: c.y - 200 }); check(await page.evaluate(() => scrollY) > y0 + 50 && same(await sel(), [3, 4]), 'an up/down swipe still scrolls');
    await page.waitForTimeout(500); await page.tap('#b-sel'); check(!(await page.isVisible('#selbar')) && (await sel()).length === 0, 'Done clears the selection');
    await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(200);
    await swipe(await at(1), await at(7), { hold: 550 }); check(same(await sel(), range(1, 7)) && !(await page.isVisible('#lb')), 'long press then drag selects without the button: ' + await sel());
    const s = await at(8); await swipe(s, { x: s.x + 40, y: s.y }, { end: false }); await touch('touchMove', { x: s.x, y: 740 }); await page.waitForTimeout(3500); await touch('touchEnd'); const far = await n();
    check(far > 40 && await page.evaluate(() => scrollY) > 500, 'holding near the bottom keeps scrolling and selecting: ' + far);
    await page.waitForTimeout(400); await act('all'); check(await n() === N, 'Select all takes the whole year, also what is not loaded yet: ' + await n());
    await page.tap('#b-years a >> nth=1'); await page.waitForTimeout(400); check(await n() === N, 'changing the year keeps the selection'); await act('all'); check(await n() === N + OLD, 'and adds to it'); await act('all'); check(await n() === N, 'Deselect all only drops the year shown');
    await page.tap('#b-sel'); await page.tap('#b-years a >> nth=0'); await page.waitForTimeout(300); await page.tap('#b-sel'); await page.tap('.month button >> nth=0'); const dec = rows.filter(r => new Date(r[2] * 1000).getUTCMonth() === 11 && r[2] > T0 - 40 * 86400).length; check(Math.abs(await n() - dec) <= 1, 'Select month: ' + await n());
    // save: photo 3 is missing from the vault; 25 per share, one tap each; a cancelled sheet can be repeated
    await page.tap('.month button >> nth=0'); check(await n() === 0, 'month toggles off'); await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(400);
    const p29 = await at(29); await swipe(await at(0), await at(1), { end: false }); await touch('touchMove', { x: p29.x, y: 700 }); for (let k = 0; k < 40 && await n() < 30; k++) await page.waitForTimeout(50); await touch('touchEnd'); await page.waitForTimeout(400);
    check(await n() >= 30, 'one drag takes 30 photos: ' + await n());
    const cnt = await n(); await act('save'); await page.waitForSelector('[data-s="go"]'); await page.evaluate(() => { window.__mode = 'AbortError'; }); await act('go'); await page.waitForTimeout(150); check(/Not saved yet/.test(await note()), 'a cancelled share sheet can be tried again');
    while (await page.isVisible('[data-s="go"]')) { await act('go'); await page.waitForTimeout(500); }
    const sh = await page.evaluate(() => window.__sh); check(sh.flat().length === cnt - 1 && sh.every(b => b.length <= 25 && new Set(b).size === b.length), `share sheet got ${sh.map(b => b.length)} of ${cnt}, no repeated names`); check(/1 could not be read/.test(await note()), 'a missing original is reported, not hidden: ' + await note());
    // private
    uploads = 0; await act('priv'); await page.fill('#pv-a', 'abcd'); await page.fill('#pv-b', 'abcd'); await page.click('#pv button:has-text("Save")'); await page.waitForTimeout(700); if (await page.isVisible('#pv')) await page.click('#pv button:has-text("Not now")'); await page.waitForTimeout(400);
    check(new RegExp(cnt + ' marked private').test(await note()) && uploads === 1, 'marks them all private with one upload: ' + await note());
    await page.click('.lockb:visible'); await page.waitForTimeout(100); check(await page.locator('#b-body .tile.priv').count() === cnt, 'they are blurred when locked');
    await act('save'); await page.waitForTimeout(200); check(await page.isVisible('#pv'), 'saving hidden photos asks for the password'); await page.click('#pv button:has-text("Cancel")');
    await act('priv'); await page.fill('#pv-a', 'abcd'); await page.click('#pv button:has-text("Unlock")'); await page.waitForTimeout(600); if (await page.isVisible('#pv')) await page.click('#pv button:has-text("Not now")'); await page.waitForTimeout(300); check(await page.locator('#b-body .tile.priv').count() === 0 && /removed from private/.test(await note()), 'and removes them again after unlocking');
    await page.evaluate(() => { location.hash = '#b/links'; }); await page.waitForTimeout(200); check(!(await page.isVisible('#selbar')) && !(await page.isVisible('#b-sel')), 'leaving the photos ends selecting');
  }
  async function computer() {
    const { page, n, sel, at, act } = await session({ viewport: { width: 1100, height: 800 }, acceptDownloads: true, colorScheme: 'dark' });
    await page.click('#b-sel'); const a = await at(1), b = await at(12); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up(); check(same(await sel(), range(1, 12)), 'mouse drag selects'); await page.waitForTimeout(100);
    await page.click('#b-body .tile >> nth=20', { modifiers: ['Shift'] }); check(same(await sel(), range(1, 20)), 'shift-click extends');
    if (process.env.SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: process.env.SHOTS + '/select-desktop.png' }); }
    await act('all'); const [d] = await Promise.all([page.waitForEvent('download'), (async () => { await act('all'); await page.waitForTimeout(100); for (const i of [0, 1, 50, 51]) await page.click(`#b-body .tile >> nth=${i}`); await act('save'); })()]);
    const f = path.join(os.tmpdir(), 'sel' + port + '.zip'); await d.saveAs(f); const z = JSON.parse(execFileSync('python3', ['-I', '-c', 'import zipfile,json,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps({n:z.read(n).decode() for n in z.namelist()}))', f])); fs.unlinkSync(f);
    check(Object.keys(z).length === 4 && z['IMG_0000 (2).jpg'] === 'photo 0' && z['IMG_0000.jpg'] === 'photo 50', 'zip holds the originals: ' + JSON.stringify(z));
    await page.keyboard.press('Escape'); check(!(await page.isVisible('#selbar')), 'Esc ends selecting');
    await page.evaluate(() => { location.hash = ''; }); await page.fill('#q', 'bob'); await page.waitForTimeout(600); await page.click('#m-sel'); await page.click('#media .tile >> nth=2'); check(await n() === 1, 'search results can be selected too'); await act('all'); check(await n() === N + OLD + other.length, 'and Select all there: ' + await n()); await page.click('#vlock'); check(!(await page.isVisible('#selbar')), 'locking the archive ends selecting');
  }
  // iPhone Duo opened, landscape (951x585 in Safari): the camera and status area take a strip at one side, not at the top
  async function duo() {
    const { ctx, page } = await session({ viewport: { width: 951, height: 585 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const cdp = await ctx.newCDPSession(page), W = 951, H = 585;
    for (const [side, l, r] of [['right', 0, 84], ['left', 84, 0]]) {
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: l, right: r, bottom: 21, topMax: 0, leftMax: l, rightMax: r, bottomMax: 21 } });
      const inside = async (what, q) => { await page.waitForTimeout(150); const bad = await page.evaluate(([q, l, x, y]) => [...document.querySelectorAll(q)].map(e => [e, e.getBoundingClientRect()]).filter(([e, b]) => b.width && b.top < innerHeight && (b.left < l || b.right > x || (getComputedStyle(e.closest('#selbar') || e).position === 'fixed' && b.bottom > y))).map(([e, b]) => `${e.id || e.className || e.tagName} ${Math.round(b.left)}-${Math.round(b.right)}`), [q, l, W - r, H - 21]); check(!bad.length, `${what} clear of a ${side} cutout` + (bad.length ? ': ' + bad.slice(0, 4) : '')); };
      await page.evaluate(() => { location.hash = '#b/photos'; }); await page.waitForSelector('#b-body .tile img');
      await inside('Select and the photo grid are', '#b-sel, #b-back, #b-years a, #b-body .tile');
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/duo-${side}.png` });
      await page.tap('#b-sel'); await inside('the selection toolbar is', '#selbar button, #selbar .n'); await page.tap('#b-sel');
      await page.tap('#b-body .tile >> nth=0'); await inside('the photo view close button is', '#lbx'); await page.tap('#lbx');
      await page.evaluate(() => { location.hash = '#c/bob.html'; }); await inside('a conversation is', '#conv .back, #conv .star, #conv .m, #conv .cvs button, #conv .cvs input');
      await page.evaluate(() => { location.hash = ''; }); await inside('the main page is', '#index button, #index .star, #index input, #index a, #stats');
      await page.click('#acb'); await inside('the account panel is', '#ac .sheet'); await page.keyboard.press('Escape');
    }
  }
  // the photo view: whatever the photo's shape, its buttons stay on screen and nothing sits on top of anything else
  async function viewer() {
    const { ctx, page } = await session({ viewport: { width: 669, height: 902 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const cdp = await ctx.newCDPSession(page);
    for (const [name, w, h, t, r, b] of [['Duo open, upright', 669, 951, 82, 0, 21], ['Duo open, landscape', 951, 669, 0, 84, 21], ['Duo closed, landscape', 594, 382, 0, 84, 21], ['iPhone', 390, 844, 59, 0, 34], ['small phone', 320, 568, 20, 0, 0]]) {
      await page.setViewportSize({ width: w, height: h });
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: t, left: 0, right: r, bottom: b, topMax: t, leftMax: 0, rightMax: r, bottomMax: b } });
      const bad = [];
      for (const [i, shape] of [[5, 'tall'], [6, 'wide'], [7, 'very tall']]) {
        await page.evaluate(i => document.querySelectorAll('#b-body .tile')[i].click(), i);
        await page.waitForFunction(() => { const m = document.querySelector('#lbm img'); return m && m.naturalWidth > 400 && document.getElementById('lbp'); }); await page.waitForTimeout(80);
        const q = await page.evaluate(() => { const R = e => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; }, m = document.querySelector('#lbm img'); return { img: R(m), ratio: m.naturalWidth / m.naturalHeight, ctl: [...document.querySelectorAll('#lbs,#lbp,#lbf,#lbc a,#lbx')].map(e => [e.id || 'link', R(e)]) }; });
        for (const [id, c] of q.ctl) if (c.t < t || c.l < 0 || c.r > w - r || c.b > h - b) bad.push(`${shape}: ${id} off screen (${Math.round(c.t)}-${Math.round(c.b)} of ${h - b})`); else if (id !== 'lbx' && c.t < q.img.b - 1) bad.push(`${shape}: ${id} over the photo`);
        const iw = q.img.r - q.img.l, ih = q.img.b - q.img.t; if (q.img.t < t - 1 || Math.abs(iw / ih - q.ratio) > 0.03 || Math.max(iw / (w - r), ih / (h - t - b)) < 0.55) bad.push(`${shape}: photo ${Math.round(iw)}x${Math.round(ih)} at ${Math.round(q.img.t)}`);
        if (process.env.SHOTS && i === 5) await page.screenshot({ path: `${process.env.SHOTS}/view-${w}x${h}.png` });
        await page.click('#lbx');
      }
      check(!bad.length, `${name}: photo and all its buttons fit` + (bad.length ? ' -> ' + bad.join('; ') : ''));
    }
    await page.evaluate(() => document.querySelectorAll('#b-body .tile')[7].click()); await page.waitForSelector('#lbp'); await page.mouse.click(8, 250); check(!(await page.isVisible('#lb')), 'tapping beside the photo still closes it');
  }
  // "View all" inside one conversation: every year in one list that loads as you scroll and lets go of thumbnails far away
  async function viewAll() {
    const { page, n, act } = await session({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    check(!(await page.textContent('#b-years')).includes('View all'), 'the main Photos page is unchanged');
    for (const kind of ['photos', 'videos', 'links', 'audio']) {
      await page.evaluate(k => { location.hash = '#cb/bob.html/' + k; }, kind); await page.waitForTimeout(200);
      check(await page.textContent('#b-years a >> nth=0') === 'View all' && await page.textContent('#b-years a.on') === '2026', kind + ' has View all, and still opens on the latest year');
      await page.tap('#b-years a >> nth=0'); await page.waitForTimeout(400);
      if (kind === 'photos') continue;
      check(await page.locator('#b-body .row, #b-body .tile').count() === 2 && await page.locator('#b-body .month').count() === 2, kind + ': View all shows both years');
    }
    await page.evaluate(() => { location.hash = '#cb/bob.html/photos'; }); await page.waitForTimeout(200); await page.tap('#b-years a >> nth=0'); await page.waitForTimeout(700);
    const tiles = () => page.locator('#b-body .tile').count(), imgs = () => page.locator('#b-body .tile img').count();
    check(await page.textContent('#b-years a.on') === 'View all' && await page.textContent('#b-sub') === `Bob \u00b7 ${N + OLD} in all`, 'View all is marked and the count covers every year: ' + await page.textContent('#b-sub'));
    check(await tiles() === 240, 'it does not load everything at once: ' + await tiles());
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/all-phone.png' });
    let most = 0; for (let k = 0; k < 90 && !(await page.evaluate(() => innerHeight + scrollY >= document.documentElement.scrollHeight - 2 && !document.getElementById('b-more'))); k++) { await page.evaluate(() => scrollBy(0, 450)); await page.waitForTimeout(150); most = Math.max(most, await imgs()); }
    check(await tiles() === N + OLD, 'scrolling reaches the oldest photo without a button: ' + await tiles());
    check(most < 400, 'thumbnails far from the screen are let go, at most ' + most + ' held');
    const shown = () => page.evaluate(() => { const v = [...document.querySelectorAll('#b-body .tile')].filter(t => { const b = t.getBoundingClientRect(); return b.bottom > 0 && b.top < innerHeight; }); return v.length > 0 && v.every(t => { const i = t.querySelector('img'); return i && i.complete && i.naturalWidth > 0; }); });
    await page.waitForTimeout(500); check(await shown(), 'the oldest photos show');
    await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(900); check(await shown(), 'the newest show again after scrolling back');
    await page.tap('#b-years a:has-text("2026")'); await page.waitForTimeout(900); check(await shown() && await tiles() === 240, 'and again in a single year');
    await page.tap('#b-years a >> nth=0'); await page.waitForTimeout(400); await page.tap('#b-sel'); await act('all'); check(await n() === N + OLD, 'Select all takes every year'); await page.tap('#b-sel');
    await page.tap('#b-body .tile >> nth=0'); await page.waitForTimeout(300); check(await page.isVisible('#lbf') && await page.isVisible('#lbp'), 'a photo opens with its usual buttons'); await page.tap('#lbx');
    await page.tap('#b-back'); await page.waitForTimeout(200); check(/^#c\/bob/.test(await page.evaluate(() => location.hash)), 'back goes to the conversation');
  }
  await Promise.all([phone(), computer(), duo(), viewer(), viewAll()]);
  await browser.close();
} finally { srv.kill(); }
console.log(fails ? `\n${fails} failing` : '\nall passing');
process.exit(fails ? 1 : 0);
