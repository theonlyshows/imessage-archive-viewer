// node tests/save.mjs  — checks saveFile(): share sheet on platforms with Web Share files, <a download> fallback elsewhere,
// lowercase extension, and the Safari user-activation retry (NotAllowedError -> keep bytes -> next tap shares at once).
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = 8765 + Math.floor(Math.random() * 1000);
const srv = spawn('python3', ['serve.py', String(port)], { cwd: root, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));
let fails = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; };
try {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.__shares = []; window.__downloads = []; window.__shareMode = 'ok';
    navigator.canShare = (d) => window.__shareMode !== 'none' && !!(d && d.files && d.files.length);
    navigator.share = async (d) => {
      if (window.__shareMode === 'deny') { window.__shareMode = 'ok'; const e = new Error('no activation'); e.name = 'NotAllowedError'; throw e; }
      window.__shares.push(d.files.map(f => ({ name: f.name, type: f.type, size: f.size })));
    };
    HTMLAnchorElement.prototype.click = function () { window.__downloads.push({ download: this.download, href: this.href }); };
  });
  await page.goto(`http://localhost:${port}/?mock=1`);
  await page.waitForFunction(() => window.__test && typeof window.__test.saveFile === 'function', null, { timeout: 5000 }).catch(() => {});
  const has = await page.evaluate(() => !!(window.__test && window.__test.saveFile));
  check(has, 'saveFile exposed in mock mode');
  if (has) {
    await page.evaluate(() => { window.__reads = 0; window.__test.setReadBytes(async () => { window.__reads++; return new Uint8Array([1, 2, 3]).buffer; }); });
    // 1. share path: File with lowercase extension and right mime
    await page.evaluate(() => window.__test.saveFile('Archive/x/IMG_3737.MOV'));
    let s = await page.evaluate(() => window.__shares);
    check(s.length === 1 && s[0][0].name === 'IMG_3737.mov' && s[0][0].type === 'video/quicktime' && s[0][0].size === 3, 'share sheet gets File IMG_3737.mov video/quicktime: ' + JSON.stringify(s));
    let d = await page.evaluate(() => window.__downloads);
    check(d.length === 0, 'no <a download> navigation when share is available');
    // 2. Safari activation retry: share denied after async fetch -> label asks for a second tap; second call shares without refetching
    await page.evaluate(() => { window.__shares = []; window.__reads = 0; window.__shareMode = 'deny'; document.body.insertAdjacentHTML('beforeend', '<a id="t-el">Save original</a>'); });
    await page.evaluate(() => window.__test.saveFile('Archive/x/IMG_1.HEIC', document.getElementById('t-el')));
    let label = await page.evaluate(() => document.getElementById('t-el').textContent);
    check(/tap again/i.test(label), 'after NotAllowedError the label asks to tap again: "' + label + '"');
    await page.evaluate(() => window.__test.saveFile('Archive/x/IMG_1.HEIC', document.getElementById('t-el')));
    s = await page.evaluate(() => window.__shares); const reads = await page.evaluate(() => window.__reads);
    check(s.length === 1 && s[0][0].name === 'IMG_1.heic' && reads === 1, 'second tap shares from cached bytes (reads=' + reads + ', shares=' + s.length + ')');
    label = await page.evaluate(() => document.getElementById('t-el').textContent);
    check(label === 'Save original', 'label restored after share: "' + label + '"');
    // 3. fallback: no Web Share files -> <a download> with lowercase name
    await page.evaluate(() => { window.__shares = []; window.__shareMode = 'none'; });
    await page.evaluate(() => window.__test.saveFile('Archive/x/doc.PDF'));
    d = await page.evaluate(() => window.__downloads); s = await page.evaluate(() => window.__shares);
    check(d.length === 1 && d[0].download === 'doc.pdf' && d[0].href.startsWith('blob:') && s.length === 0, 'fallback uses <a download="doc.pdf"> blob: ' + JSON.stringify(d));
  }
  await browser.close();
} finally { srv.kill(); }
console.log(fails ? `\n${fails} failing` : '\nall passing');
process.exit(fails ? 1 : 0);
