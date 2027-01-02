// node tests/passkey.mjs — unlocks a synthetic encrypted vault with a virtual Face ID / Touch ID authenticator (faked Dropbox API,
// real unlock code): enroll, unlock, lose the passkey, recover with the passphrase and enroll again.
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

  const page = await ctx.newPage(); page.on('pageerror', e => console.log('PAGEERR', e.message));
  put('search/meta.js', meta([conv('Bob')])); put('search/shard-0001.js', shard([[0, 1, T, 'Bob', 'pineapple']]));
  const cdp = await ctx.newCDPSession(page); await cdp.send('WebAuthn.enable');
  const add = prf => cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol:'ctap2', ctap2Version:'ctap2_1', transport:'internal', hasResidentKey:true, hasUserVerification:true, isUserVerified:true, automaticPresenceSimulation:true, hasPrf:prf } });
  const st = () => page.evaluate(() => ({locked:document.body.classList.contains('locked'), dlg:document.getElementById('pv').className, h:document.getElementById('pv-h').textContent, e:document.getElementById('pv-e').textContent, stats:document.getElementById('stats').textContent.slice(0,20), bio:localStorage.getItem('enc_bio')?JSON.parse(localStorage.getItem('enc_bio')).prf:null, btns:[...document.querySelectorAll('#pv-btns button')].map(b=>b.textContent)}));
  const go = async () => { await page.goto(`http://localhost:${port}/`); await page.waitForTimeout(1500); };
  const click = async t => { await page.click(`#pv button:has-text("${t}")`); await page.waitForTimeout(1500); };
  for (const prf of [true, false]) {   // passkey with PRF, and the device-key fallback without it
    const { authenticatorId: id } = await add(prf), tag = `[prf=${prf}] `;
    await go(); await page.evaluate(() => localStorage.removeItem('enc_bio'));
    await go(); await page.fill('#pv-a', PASS); await click('Unlock'); await click('Set up');
    await go(); let s = await st();
    check(!s.locked && !s.dlg && s.bio === prf, tag + 'passkey unlocks on load');
    await cdp.send('WebAuthn.clearCredentials', { authenticatorId: id });
    await go(); s = await st();
    check(s.locked && /did not work/.test(s.e), tag + 'a lost passkey says so: "' + s.e + '"');
    await page.fill('#pv-a', PASS); await click('Unlock'); s = await st();
    check(!s.locked && /again/.test(s.h) && s.dlg === 'on', tag + 'after the passphrase, setup is offered again: "' + s.h + '"');
    if (s.dlg === 'on') await click('Set up');
    await go(); s = await st();
    check(!s.locked && !s.dlg, tag + 'the new passkey unlocks on the next load');
    await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: id });
  }
  // password manager extensions: PRF is reported as enabled, but the output is not an ArrayBuffer
  const { authenticatorId: xid } = await add(true);
  await page.addInitScript(() => {
    const get = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = async o => {
      const c = await get(o), shape = localStorage.getItem('shape'), r = c.getClientExtensionResults();
      if (shape === 'cancel' && r.prf) throw new DOMException('x', 'NotAllowedError');
      if (!shape || !r.prf) return c;
      const u = new Uint8Array(r.prf.results.first), b = btoa(String.fromCharCode(...u));
      const first = { base64: b, base64url: b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, ''), array: [...u], object: { ...u }, view: u,
        empty: {}, short: [1, 2, 3], junk: 'not a key!' }[shape];
      c.getClientExtensionResults = () => ({ prf: shape === 'missing' ? {} : { results: { first } } });
      return c;
    };
  });
  const enroll = async shape => {
    await go(); await page.evaluate(s => { localStorage.removeItem('enc_bio'); localStorage.setItem('shape', s); }, shape);
    await go(); await page.fill('#pv-a', PASS); await click('Unlock'); await click('Set up'); return st();
  };
  for (const [shape, prf] of [['base64', true], ['base64url', true], ['array', true], ['object', true], ['view', true], ['empty', false], ['short', false], ['junk', false], ['missing', false]]) {
    let s = await enroll(shape); const e = s.e;
    await go(); s = await st();
    check(!s.locked && !s.dlg && s.bio === prf, `[output=${shape}] sets up and unlocks on load, ${prf ? 'PRF key' : 'device key'}${e ? ': ' + e : ''}`);
    if (prf) { await page.evaluate(() => localStorage.setItem('shape', '')); await go(); s = await st(); check(!s.locked && !s.dlg, `[output=${shape}] same key when the output is a normal ArrayBuffer`); }
  }
  let c = await enroll('cancel');
  check(c.bio === null && c.dlg === 'on' && c.e === 'Not confirmed', '[cancelled] nothing is saved: "' + c.e + '"');
  await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: xid });
  await browser.close();
} finally { srv.kill(); }
console.log(fails ? `\n${fails} failing` : '\nall passing');
process.exit(fails ? 1 : 0);
