// node tests/account.mjs — account panel against a synthetic vault and a faked Dropbox that enforces upload revisions: change the
// passphrase (and what must survive it), refuse on conflict, lost reply, passkey set up / remove, recovery key test, private password.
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
const REC = 'ABCD-EFGH-2345';
function gcmRec() { return { iv: iv.toString('base64'), ct: gcm(crypto.pbkdf2Sync(REC.replace(/-/g, ''), salt, iter, 32, 'sha256'), iv, Buffer.from('imessage-archive/mk'), mk).toString('base64') }; }
const keys = JSON.stringify({ salt: salt.toString('base64'), iter, mk_pw: wrapped, rec_salt: salt.toString('base64'), rec_iter: iter, mk_rec: gcmRec(), check: 'keep-me', v: 1, created: 'x' });
let keyRev = 'k1', keyText = keys, uploads = [], failMode = '';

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
  const browser = await chromium.launch(), ctx = await browser.newContext({ serviceWorkers: 'block', deviceScaleFactor: 2 });
  await ctx.addInitScript(() => {
    if (!localStorage.getItem('t')) { localStorage.setItem('t', '1'); localStorage.setItem('enc_bio_no', String(Date.now())); }
    localStorage.setItem('dbx_tok', JSON.stringify({ access: 'x', exp: Date.now() + 1e9, refresh: 'x' }));
  });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  await ctx.route(/dropboxapi\.com/, async route => {
    const q = route.request(), u = q.url();
    if (q.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
    if (u.includes('get_current_account')) return route.fulfill({ status: 200, headers: cors, json: { name: { display_name: 'Test Person' }, email: 'test@example.com' } });
    if (u.includes('get_space_usage')) return route.fulfill({ status: 200, headers: cors, json: { used: 172e9, allocation: { '.tag': 'individual', allocated: 2e12 } } });
    if (u.includes('/files/upload')) {
      const a = JSON.parse(q.headers()['dropbox-api-arg']), body = q.postDataBuffer();
      if (a.path === ARCHIVE + '/keys.json') {
        uploads.push(a);
        if (failMode === 'conflict') return route.fulfill({ status: 409, headers: cors, body: 'path/conflict/file/' });
        if (a.mode['.tag'] !== 'update' || a.mode.update !== keyRev) return route.fulfill({ status: 409, headers: cors, body: 'path/conflict/file/' });
        keyText = body.toString(); keyRev = 'k' + Math.random();
        if (failMode === 'lost') return route.abort();
      } else files[a.path] = { rev: 'u' + Math.random(), buf: body, logical: 'uploaded' };
      return route.fulfill({ status: 200, headers: cors, json: {} });
    }
    const p = u.includes('/files/download') ? JSON.parse(q.headers()['dropbox-api-arg']).path : JSON.parse(q.postData() || '{}').path;
    if (u.includes('/files/download')) {
      if (p === ARCHIVE + '/keys.json') return route.fulfill({ status: 200, headers: cors, body: keyText });
      if (files[p]) { downloads.push(files[p].logical); return route.fulfill({ status: 200, headers: cors, body: files[p].buf }); }
    }
    if (u.includes('/files/get_metadata') && p === ARCHIVE + '/keys.json') return route.fulfill({ status: 200, headers: cors, json: { rev: keyRev } });
    if (u.includes('/files/get_metadata') && files[p]) return route.fulfill({ status: 200, headers: cors, json: { rev: files[p].rev } });
    return route.fulfill({ status: 409, headers: cors, body: 'path/not_found/' });
  });

  const page = await ctx.newPage(); page.on('pageerror', e => check(false, 'page error: ' + e.message));
  put('search/meta.js', meta([conv('Bob')])); put('search/shard-0001.js', shard([[0, 1, T, 'Bob', 'pineapple']]));
  const cdp = await ctx.newCDPSession(page); await cdp.send('WebAuthn.enable');
  const add = prf => cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol:'ctap2', ctap2Version:'ctap2_1', transport:'internal', hasResidentKey:true, hasUserVerification:true, isUserVerified:true, automaticPresenceSimulation:true, hasPrf:prf } });
  const st = () => page.evaluate(() => ({locked:document.body.classList.contains('locked'), dlg:document.getElementById('pv').className, h:document.getElementById('pv-h').textContent, e:document.getElementById('pv-e').textContent, stats:document.getElementById('stats').textContent.slice(0,20), bio:localStorage.getItem('enc_bio')?JSON.parse(localStorage.getItem('enc_bio')).prf:null, btns:[...document.querySelectorAll('#pv-btns button')].map(b=>b.textContent)}));
  const go = async () => { await page.goto(`http://localhost:${port}/`); await page.waitForTimeout(1500); };
  const click = async t => { await page.click(`#pv button:has-text("${t}")`); await page.waitForTimeout(1500); };
  const msg = () => page.textContent('#ac-msg'), act = async a => { await page.click(`#ac [data-a="${a}"]`); await page.waitForTimeout(300); };
  const quick = async t => { await page.click(`#pv button:has-text("${t}")`); await page.waitForTimeout(500); };
  const login = async pw => { await page.goto(`http://localhost:${port}/`); await page.waitForSelector('#pv.on'); await page.fill('#pv-a', pw); await quick('Unlock'); };
  const change = async (oldPw, a, b = a) => { await act('pass'); await page.fill('#pv-a', oldPw); await quick('Continue'); if (!(await page.isVisible('#pv-b'))) return; await page.fill('#pv-a', a); await page.fill('#pv-b', b); await quick('Save'); };
  await add(true);
  await login(PASS); await page.click('#acb'); await page.waitForTimeout(400);
  check(/Test Person/.test(await page.textContent('#ac-name')) && /172 GB of 2.0 TB/.test(await page.textContent('#ac-sto')), 'panel shows the Dropbox account and storage');
  // passphrase: guards
  await change('wrong one', 'x'); check(/Wrong passphrase/.test((await st()).e) && !uploads.length, 'a wrong current passphrase is refused'); await quick('Cancel');
  await change(PASS, 'short'); check(/12 characters/.test((await st()).e) && !uploads.length, 'a short passphrase is refused'); await quick('Cancel');
  await change(PASS, 'brand new passphrase', 'brand new passphrasf'); check(/differ/.test((await st()).e) && !uploads.length, 'a mistyped repeat is refused'); await quick('Cancel');
  failMode = 'conflict'; await change(PASS, 'brand new passphrase');
  check(/Nothing was changed/.test((await st()).e) && keyText === keys, 'a conflict changes nothing: "' + (await st()).e + '"'); await quick('Cancel'); failMode = '';
  // passkey set up first, so it can be shown to survive the change
  await act('bio'); await quick('Set up'); check((await st()).bio === true && /Passkey is on/.test(await msg()), 'passkey is set up from the panel');
  await change(PASS, 'brand new passphrase'); check(/Passphrase changed/.test(await msg()), 'passphrase changed: "' + await msg() + '"');
  const o = JSON.parse(keys), n = JSON.parse(keyText);
  check(n.mk_pw.ct !== o.mk_pw.ct && n.salt !== o.salt && ['iter', 'rec_iter', 'rec_salt', 'mk_rec', 'check', 'v', 'created'].every(k => JSON.stringify(n[k]) === JSON.stringify(o[k])), 'only salt and mk_pw changed in keys.json');
  await go(); check(!(await st()).locked, 'the existing passkey still unlocks after the change');
  await page.click('#acb'); await act('rec'); await page.fill('#pv-a', 'NOPE'); await quick('Test'); check(/does not open/.test((await st()).e), 'a wrong recovery key is reported');
  await page.fill('#pv-a', REC.toLowerCase()); await quick('Test'); check(/recovery key works/.test(await msg()), 'the recovery key still works');
  // reply lost after Dropbox saved the file
  failMode = 'lost'; await change('brand new passphrase', 'third long passphrase'); failMode = '';
  check(/Passphrase changed/.test(await msg()), 'a lost reply is resolved by reading the file back');
  // private photos password
  await act('priv'); await page.fill('#pv-a', 'abcd'); await page.fill('#pv-b', 'abcd'); await quick('Save'); if ((await st()).dlg) await quick('Not now');
  check(/Password added/.test(await msg()), 'private photos password added');
  await act('priv'); await page.fill('#pv-a', 'bad'); await quick('Continue'); check(/Wrong/.test((await st()).e), 'changing it needs the current one');
  await page.fill('#pv-a', 'abcd'); await quick('Continue'); await page.fill('#pv-a', 'efgh'); await page.fill('#pv-b', 'efgh'); await quick('Save');
  check(/password changed/.test(await msg()), 'private photos password changed');
  await act('biooff'); await quick('Remove'); check((await st()).bio === null, 'passkey removed');
  await login('brand new passphrase'); check((await st()).locked && /Wrong/.test((await st()).e), 'the old passphrase no longer unlocks');
  await page.fill('#pv-a', 'third long passphrase'); await quick('Unlock'); check(!(await st()).locked, 'the new passphrase unlocks');
  if (process.env.SHOTS) for (const [name, w, h, scheme] of [['phone', 390, 844, 'light'], ['desktop-dark', 1100, 860, 'dark']]) {
    await page.setViewportSize({ width: w, height: h }); await page.emulateMedia({ colorScheme: scheme }); if ((await st()).dlg) await quick('Not now');
    await page.screenshot({ path: `${process.env.SHOTS}/${name}-closed.png` });
    await page.click('#acb'); await page.waitForTimeout(500); await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); await page.click('#ac-x');
  }
  await browser.close();
} finally { srv.kill(); }
console.log(fails ? `\n${fails} failing` : '\nall passing');
process.exit(fails ? 1 : 0);
