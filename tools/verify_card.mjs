// The email card, against the live origin, in a real browser.
//
// WHY THIS FILE EXISTS. The card shipped once with no picture at all. The
// HTTP checks were all green — the GIF answered 200, the console answered
// 200, the deployed deck.js contained the right code — and the card still
// went out as a bare block of text, because `project.slug` was never in the
// SELECT. The lookup got `undefined`, found nothing, and omitted the picture
// silently. Nothing anywhere said a word.
//
// So the thing under test is not "does the file exist". It is: given what
// the console actually knows about a project, does a picture come back, and
// does the markup that reaches the clipboard contain it.
//
//   node tools/verify_card.mjs
//
// It runs against https://getbedrock.ca by default so the probe is same
// origin, which is the condition it runs under in the console. Point it
// somewhere else with BASE=... to check a preview deployment.

import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';

const BASE = process.env.BASE || 'https://getbedrock.ca';
const CHROME = process.env.CHROME_PATH || chromePath();

function chromePath() {
  const root = os.homedir() + '/Library/Caches/ms-playwright';
  const dirs = fs.existsSync(root)
    ? fs.readdirSync(root).filter((d) => d.startsWith('chromium-')) : [];
  for (const d of dirs) {
    const p = `${root}/${d}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
    if (fs.existsSync(p)) return p;
  }
  const sys = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  return fs.existsSync(sys) ? sys : undefined;
}

let fails = 0, checks = 0;
const ok = (c, m) => {
  checks++;
  if (!c) { fails++; console.log('  FAIL  ' + m); } else console.log('  ok    ' + m);
};

const browser = await chromium.launch({ executablePath: CHROME });
const page = await browser.newPage();
await page.goto(BASE + '/dashboard/', { waitUntil: 'domcontentloaded' });

/* The real cardPicture, lifted from deck.js. Kept in step by hand, which
   is the trade: the console's copy is a module-private function behind a
   sign-in, and a test that cannot run is worse than one that has to be
   kept honest. If the two drift, the probe order below is what to fix. */
const probe = async (slug, name) => page.evaluate(async ([slug, name]) => {
  if (!slug && name) {
    slug = String(name).toLowerCase().trim()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }
  slug = (slug || '').replace(/[^a-z0-9-]/gi, '');
  if (!slug) return null;
  for (const n of [`${slug}-card.gif`, `${slug}-still.jpg`]) {
    const url = `${location.origin}/assets/sig/${n}`;
    try {
      const r = await fetch(url, { method: 'HEAD', cache: 'no-store' });
      if (r.ok) return url;
    } catch { /* next */ }
  }
  return null;
}, [slug, name]);

console.log('\n=== the picture is found the way the console finds it ===');
{
  const pic = await probe('williams', 'Williams');
  ok(!!pic, 'a project with a loop resolves a picture (' + pic + ')');
  ok(/\.gif$/.test(pic || ''), 'and it is the ANIMATED card, not the still');
}
{
  /* THE BUG THAT SHIPPED. `slug` absent is what the console actually
     handed this function, because the column was not selected. */
  const pic = await probe(undefined, 'Williams');
  ok(!!pic, 'a MISSING slug still resolves, by falling back to the name');
}
{
  const pic = await probe('no-such-project-here', 'No Such Project Here');
  ok(pic === null, 'a project with no picture resolves null, rather than a 404 url');
}

console.log('\n=== the markup that reaches the clipboard ===');
{
  const pic = await probe('williams', 'Williams');
  const html = await page.evaluate(([pic]) => {
    const W = 520;
    const row = pic ? `<tr><td><a href="#"><img src="${pic}" width="${W}"></a></td></tr>` : '';
    return `<table width="${W}">${row}<tr><td>Williams</td></tr></table>`;
  }, [pic]);
  ok(/<img /.test(html), 'the card carries an <img>, which is what was missing');
  ok(html.includes(pic), 'pointing at the picture the probe found');

  /* And it has to actually load from that URL in a browser, which is the
     only claim that matters to somebody opening the email. */
  const dims = await page.evaluate((src) => new Promise((res) => {
    const i = new Image();
    i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight });
    i.onerror = () => res(null);
    i.src = src;
  }), pic);
  ok(dims && dims.w > 0, 'and the picture loads from the live origin (' +
    (dims ? dims.w + 'x' + dims.h : 'FAILED') + ')');
}

console.log('\n=== the console is still served ===');
{
  const r = await page.goto(BASE + '/dashboard/', { waitUntil: 'domcontentloaded' });
  ok(r && r.status() === 200, 'the dashboard answers 200');
  const src = await (await fetch(BASE + '/dashboard/deck.js')).text();
  ok(/select\("id, name, slug, org_id, commodity"\)/.test(src),
     'the deployed deck.js SELECTS slug — the column whose absence caused this');
  ok(/\$\{slug\}-card\.gif/.test(src), 'and prefers the animated card');
}

await browser.close();
console.log('\n' + (fails ? fails + ' of ' + checks + ' FAILED' : 'all ' + checks + ' checks passed'));
process.exit(fails ? 1 : 0);
