// node tests/index-cache.mjs — opens a small synthetic encrypted vault through a faked Dropbox API (real unlock, download and
// decrypt code), then updates it the way the Mac script does. Dropbox uploads file by file, so meta.js can be new while a
// shard is still old: an index file fetched in that window must not stay cached once its own new version has arrived.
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

const files = {}; let rev = 0, downloads = [];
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
  const browser = await chromium.launch(), ctx = await browser.newContext({ serviceWorkers: 'block' });
  await ctx.addInitScript(() => {
    localStorage.setItem('dbx_tok', JSON.stringify({ access: 'x', exp: Date.now() + 1e9, refresh: 'x' }));
    localStorage.setItem('enc_bio_no', String(Date.now()));
  });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  await ctx.route(/dropboxapi\.com/, async route => {
    const q = route.request(), u = q.url();
    if (q.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
    const p = u.includes('/files/download') ? JSON.parse(q.headers()['dropbox-api-arg']).path : (JSON.parse(q.postData() || '{}') || {}).path;
    if (u.includes('/files/download')) {
      if (p === ARCHIVE + '/keys.json') return route.fulfill({ status: 200, headers: cors, body: keys });
      if (files[p]) { downloads.push(files[p].logical); return route.fulfill({ status: 200, headers: cors, body: files[p].buf }); }
    }
    if (u.includes('/files/get_metadata') && files[p]) return route.fulfill({ status: 200, headers: cors, json: { rev: files[p].rev } });
    return route.fulfill({ status: 409, headers: cors, body: 'path/not_found/' });
  });
  const page = await ctx.newPage(), errs = [];
  page.on('pageerror', e => errs.push(e.message));
  async function open(term) {   // fresh load, unlock, search; returns what the user sees
    downloads = [];
    await page.goto(`http://localhost:${port}/`);
    await page.fill('#pv-a', PASS);
    await page.click('#pv button:has-text("Unlock")');
    await page.waitForFunction(() => /conversations/.test(document.getElementById('stats').textContent) || document.getElementById('status').className === 'err', null, { timeout: 15000 });
    await page.fill('#q', term); await page.waitForTimeout(600);
    return page.evaluate(() => ({ status: document.getElementById('status').textContent, stats: document.getElementById('stats').textContent, msgs: document.getElementById('msgs').textContent }));
  }
  put('search/meta.js', meta([conv('Bob'), conv('Carol')]));
  put('search/shard-0001.js', shard([[0, 1, T, 'Bob', 'pineapple']]));
  let r = await open('pineapple');
  check(/Bob/.test(r.msgs) && /pineapple/.test(r.msgs), 'vault unlocks and search works: ' + JSON.stringify(r));
  await open('pineapple');
  check(!downloads.some(l => l.startsWith('search/')), 'unchanged index comes from the cache: ' + downloads.filter(l => l.startsWith('search/')));

  // a merge adds Alice at position 0; meta.js reaches Dropbox before the shard does, and the viewer is opened in between
  put('search/meta.js', meta([conv('Alice'), conv('Bob'), conv('Carol')]));
  await open('pineapple');
  put('search/shard-0001.js', shard([[1, 1, T, 'Bob', 'pineapple'], [0, 2, T, 'Alice', 'mango']]));
  r = await open('mango');
  check(/mango/.test(r.msgs), 'after the upload finishes, a new message is found: ' + JSON.stringify(r.msgs));
  r = await open('pineapple');
  check(/Bob/.test(r.msgs) && !/Alice/.test(r.msgs), 'an old message is under the right conversation: ' + JSON.stringify(r.msgs));
  check(errs.length === 0, 'no page errors: ' + errs.join('; '));
  await browser.close();
} finally { srv.kill(); }
console.log(fails ? `\n${fails} failing` : '\nall passing');
process.exit(fails ? 1 : 0);
