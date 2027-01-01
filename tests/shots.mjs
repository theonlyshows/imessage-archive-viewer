// node tests/shots.mjs — screenshots of the skin with sample content (no archive needed), light + dark, four screen sizes
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] || path.join(root, 'tests', 'shots'); fs.mkdirSync(out, { recursive: true });
const port = 8765 + Math.floor(Math.random() * 1000);
const srv = spawn('python3', ['serve.py', String(port)], { cwd: root, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));
const sizes = { phone: [390, 844], duo: [750, 540], ipad: [1024, 1366], mac: [1280, 800] };
const sample = () => {
  const $ = id => document.getElementById(id);
  document.querySelectorAll('#pv, #ac').forEach(e => e.classList.remove('on'));
  document.body.classList.remove('locked');
  // index
  $('index').classList.remove('hidden'); $('conv').classList.add('hidden');
  $('status').textContent = '';
  $('stats').textContent = '773 conversations · 508,908 messages · 2014 – 2025';
  $('ypills').innerHTML = '<span class="lbl">Year</span>' + [2025, 2024, 2023, 2022, 2021, 2020, 2019].map((y, i) => `<a href="#" class="${i === 1 ? 'on' : ''}">${y}</a>`).join('');
  $('convs').innerHTML = [['Michael', 'Dec 1', 'Mason needs his walk before 7 tonight'], ['Frank', 'Nov 28', 'Worth St panel schedule is in the shared folder'], ['Mom', 'Nov 26', 'Call me when you land']].map(r => `<a class="row" href="#"><div class="top"><span class="name">${r[0]}</span><span class="when">${r[1]}</span></div><div class="snip">${r[2]}</div></a>`).join('');
  $('media').innerHTML = Array.from({ length: 6 }, (_, i) => `<div class="tile">IMG_37${30 + i}.HEIC</div>`).join('');
  $('msgs').innerHTML = '<a class="row" href="#"><div class="top"><span class="name">Michael</span><span class="when">Nov 12, 2024</span></div><div class="snip">Picked up the <mark>cabin</mark> keys from the office</div></a>';
};
const sampleConv = () => {
  const $ = id => document.getElementById(id);
  $('index').classList.add('hidden'); $('conv').classList.remove('hidden');
  $('cv-title').textContent = 'Michael'; $('cv-sub').textContent = '41,208 messages · 2019 – 2025';
  $('years').innerHTML = [2025, 2024, 2023, 2022, 2021, 2020, 2019].map((y, i) => `<a href="#" class="${i === 2 ? 'on' : ''}">${y}</a>`).join('');
  $('cmedia').classList.remove('hidden'); $('cmedia').innerHTML = '<a href="#">Photos</a><a href="#">Videos</a><a href="#">Links</a>';
  const m = (who, t, txt, hit) => `<div class="m ${who}${hit ? ' hit' : ''}"><div class="s">${who === 'me' ? 'Me' : 'Michael'}</div><div class="b">${txt}</div><div class="t">${t}</div></div>`;
  $('thread').innerHTML = '<h2 class="year">2023</h2><div class="day">Saturday, June 17, 2023</div>'
    + m('them', '9:14 AM', 'Are we still driving up to the cabin tonight?')
    + m('me', '9:20 AM', 'Yes, leaving the office at 5. Can you pack Mason\u2019s food?')
    + m('them', '9:21 AM', 'Done. Also the roofer called back, he can look at the flashing on Monday.')
    + m('me', '9:25 AM', 'Perfect, tell him 10 works. I\u2019ll bring the solar quotes so we can go through them on the porch.', true)
    + '<div class="day">Sunday, June 18, 2023</div>'
    + m('them', '8:02 AM', 'Coffee is on \u2615')
    + m('me', '8:05 AM', '\u2764\ufe0f');
  $('cv-foot').textContent = 'Showing 2023';
};
const sampleLock = () => {
  const $ = id => document.getElementById(id);
  $('conv').classList.add('hidden'); $('index').classList.remove('hidden'); document.body.classList.add('locked');
  $('status').textContent = 'Archive locked.';
  $('pv').classList.add('on'); $('pv-h').textContent = 'Unlock archive'; $('pv-p').textContent = 'Enter the archive passphrase.'; $('pv-a').placeholder = 'Passphrase'; $('pv-b').style.display = 'none'; $('pv-e').textContent = '';
  $('pv-btns').innerHTML = '<button type="button" class="ghost">Recovery key</button><button type="button" class="ghost">Face ID / Touch ID</button><button type="button">Unlock</button>';
};
const browser = await chromium.launch();
try {
  for (const scheme of ['light', 'dark']) for (const [name, [w, h]] of Object.entries(sizes)) {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2, colorScheme: scheme });
    await page.goto(`http://localhost:${port}/?mock=1`);
    await page.waitForTimeout(700);
    for (const [view, fn] of [['index', sample], ['conv', sampleConv], ['lock', sampleLock]]) {
      await page.evaluate(fn); await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(out, `${view}-${name}-${scheme}.png`) });
    }
    await page.close();
  }
} finally { srv.kill(); await browser.close(); }
console.log('shots in', out);
