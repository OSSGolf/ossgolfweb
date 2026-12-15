// Browser checks for the Tempo page, in Chromium and WebKit, at phone and desktop sizes.
//
//   python3 -m http.server 8641 --directory _site &          (or any server for _site)
//   PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs node tests/tempo/e2e.mjs
//
// TEMPO_URL points it at another copy of the site (https://ossgolf.com checks the live page).
// SHOTS=<dir> also saves screenshots there. Playwright is not a dependency of this repo, so
// PLAYWRIGHT names an installed copy; without it, "playwright" must resolve.
const { chromium, webkit } = await import(process.env.PLAYWRIGHT ?? "playwright");
const SITE = (process.env.TEMPO_URL ?? "http://127.0.0.1:8641").replace(/\/$/, ""), URL = SITE + "/utilities/tempo/";
const OUT = process.env.SHOTS ? process.env.SHOTS.replace(/\/?$/, "/") : null;
const STORE = "ossgolf-tempo";
const shot = (p, name, o = {}) => OUT ? p.screenshot({ path: OUT + name, ...o }) : null;
const fails = [], ok = m => console.log('ok  ', m), bad = m => { fails.push(m); console.log('FAIL', m); };
const check = (c, m) => c ? ok(m) : bad(m);
async function page(browser, w, h, touch = true) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch });
  const p = await ctx.newPage();
  p.on('pageerror', e => bad('pageerror ' + e.message)); p.on('console', m => { if (m.type() === 'error') bad('console ' + m.text()); });
  await p.goto(URL); await p.waitForTimeout(500);
  if (!(await p.evaluate(() => document.querySelector('.tabs-mode [data-mode=click]').getAttribute('aria-selected') === 'true'))) bad('first visit does not open on the metronome');
  return p;
}
const metrics = p => p.evaluate(() => {
  const r = id => { const b = document.getElementById(id)?.getBoundingClientRect(); return b && { w: Math.round(b.width), h: Math.round(b.height), top: Math.round(b.top), bottom: Math.round(b.bottom) }; };
  return { overflow: document.documentElement.scrollWidth - innerWidth, canvas: r('canvas-wrap'), play: r('btn-play'), stop: r('btn-stop'), edit: r('btn-edit'), sound: r('btn-sound'), dl: r('btn-dl'), dock: r('dock'), vh: innerHeight,
    small: [...document.querySelectorAll('button, select')].filter(b => { const q = b.getBoundingClientRect(); return q.width && q.height && (q.height < 44 || q.width < 44) && !b.closest('.seg-club, .sheet-body') && !b.classList.contains('node-btn') && q.top < innerHeight; }).map(b => b.id || b.className) };
});
for (const [name, eng] of [['chromium', chromium], ['webkit', webkit]]) {
    const b = await eng.launch();
    let p = await page(b, 393, 659);
    let m = await metrics(p); console.log(name, JSON.stringify(m));
    check(m.overflow <= 0, name + ' no sideways overflow 393');
    check(m.dock.bottom <= m.vh + 1, name + ' dock above the fold');
    check(m.play.h >= 64 && m.play.w >= 80, name + ' play is large');
    check(m.small.length === 0, name + ' targets >= 44: ' + m.small);
    { const sb = await p.locator('#btn-sound').boundingBox(), pb = await p.locator('#btn-play').boundingBox(), vb = await p.locator('#volume').boundingBox(); check(sb.y > pb.y && vb.y > pb.y && vb.width > 120, name + ' level and sound sit under the play controls, slider ' + Math.round(vb.width)); await p.locator('#volume').fill('40'); await p.waitForTimeout(350); check(await p.evaluate(k => JSON.parse(localStorage.getItem(k)).volume, STORE) === 0.4, name + ' level is saved'); await p.tap('#btn-mute'); check(await p.getAttribute('#btn-mute', 'aria-pressed') === 'true' && await p.inputValue('#volume') === '0', name + ' mute'); await p.tap('#btn-mute'); check(await p.inputValue('#volume') === '40', name + ' unmute restores'); await p.locator('#volume').fill('100'); }
    await shot(p, `phone-${name}.png`); if (name === 'chromium') await shot(p, 'phone-full.png', { fullPage: true });
    // Metronome face
    check(await p.isVisible('#metro') && !(await p.isVisible('#canvas-wrap')), name + ' metronome shows its face, not the curve');
    check(await p.textContent('#m-bpm b') === '54', name + ' opens on the tour full-swing average, 54 bpm');
    check(/Tour full swing 45 to 64 bpm/.test(await p.textContent('#m-range')), name + ' tour range is labelled: ' + await p.textContent('#m-range'));
    check(!(await p.isVisible('#golfer')) && !(await p.isVisible('#btn-rev')) && !(await p.isVisible('#btn-edit')), name + ' metronome hides the golfer and the swing controls');
    await p.tap('#m-plus'); check(await p.textContent('#m-bpm b') === '55', name + ' plus adds 1 bpm');
    await p.locator('#m-slider').fill('72'); check(await p.textContent('#m-bpm b') === '72', name + ' slider sets the tempo');
    await p.tap('#clubs [data-club=putt]'); await p.waitForTimeout(200);
    check(await p.textContent('#m-bpm b') === '61' && /Tour putting 54 to 70 bpm/.test(await p.textContent('#m-range')), name + ' putting: 61 bpm, ' + await p.textContent('#m-range'));
    await p.tap('#m-minus'); await p.tap('#m-avg'); check(await p.textContent('#m-bpm b') === '61', name + ' tour average button resets');
    await p.tap('#clubs [data-club=full]'); await p.waitForTimeout(2400);
    await p.tap('#btn-play');
    await p.waitForFunction(() => document.querySelector('.m-beats i.on'), null, { timeout: 6000 }).then(() => ok(name + ' a beat light comes on'), () => bad(name + ' no beat light'));
    { const seen = new Set(); for (let k = 0; k < 30; k++) { seen.add(await p.evaluate(() => [...document.querySelectorAll('.m-beats i')].findIndex(e => e.classList.contains('on')))); await p.waitForTimeout(120); } check(seen.size >= 3, name + ' the lights step along: ' + [...seen]); }
    if (name === 'chromium') await shot(p, 'phone-metro-playing.png');
    await p.tap('#btn-play'); check(await p.getAttribute('#btn-play', 'aria-pressed') === 'false', name + ' play again stops it');
    await p.tap('#btn-sound'); await p.waitForTimeout(400); if (name === 'chromium') await shot(p, 'phone-metro-sheet.png'); await p.tap('.sbtn-close'); await p.waitForTimeout(350);
    await p.tap(".tabs-mode [data-mode=sweep]"); await p.waitForTimeout(400);
    check(await p.isVisible('#canvas-wrap') && !(await p.isVisible('#metro')), name + ' swing sound shows the curve');
    if (name === 'chromium') await shot(p, 'phone-swing.png');
    // Edit opens the sheet
    await p.tap('#btn-edit'); await p.waitForTimeout(400);
    check(await p.evaluate(() => document.getElementById('panel').classList.contains('open')), name + ' edit opens sheet');
    m = await metrics(p); console.log(' sheet canvas', JSON.stringify(m.canvas)); check(m.overflow <= 0, name + ' no overflow with sheet');
    if (name === 'chromium') await shot(p, 'phone-sheet.png');
    await p.tap('.sbtn-close'); await p.waitForTimeout(350);
    check(!(await p.evaluate(() => document.getElementById('panel').classList.contains('open'))), name + ' close works');
    // Sound button
    await p.tap('#btn-sound'); await p.waitForTimeout(400);
    check((await p.textContent('.sheet-title h2')).length > 0 && await p.evaluate(() => document.getElementById('panel').classList.contains('open')), name + ' sound opens: ' + await p.textContent('.sheet-title h2'));
    if (name === 'chromium') await shot(p, 'phone-sound.png');
    await p.tap('.sbtn-close'); await p.waitForTimeout(350);
    // Tap a time under the curve
    const box = await p.locator('#curve').boundingBox();
    await p.touchscreen.tap(box.x + box.width * 0.45, box.y + box.height - 12); await p.waitForTimeout(400);
    check(await p.evaluate(() => document.getElementById('panel').classList.contains('open')), name + ' tapping a time opens: ' + await p.textContent('.sheet-title h2'));
    await p.tap('.sbtn-close'); await p.waitForTimeout(350);
    // Empty plot tap selects only
    await p.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.8); await p.waitForTimeout(300);
    check(!(await p.evaluate(() => document.getElementById('panel').classList.contains('open'))), name + ' empty tap does not open');
    // Download
    await p.tap('#btn-dl'); await p.waitForTimeout(400);
    check(await p.evaluate(() => document.getElementById('panel').classList.contains('is-download')), name + ' download opens');
    await p.tap('.sbtn-close'); await p.waitForTimeout(300);
    // Play toggles
    await p.tap('#btn-play'); await p.waitForTimeout(600);
    check(await p.getAttribute('#btn-play', 'aria-pressed') === 'true', name + ' play pressed');
    if (name === 'chromium') await shot(p, 'phone-playing.png');
    await p.tap('#btn-stop'); await p.waitForTimeout(200);
    // Metronome
    check(await p.getAttribute('.tabs-mode .tab:first-child', 'data-mode') === 'click', name + ' metronome is the first tab');
    // A golfer with a pause
    // Golfers are "Pro golfer" with initials, every label carries its times, and no brand is named.
    { const opts = await p.evaluate(() => [...document.querySelectorAll('#preset optgroup:not(:first-child) option')].map(o => o.textContent));
      check(opts.length > 10 && opts.every(o => /\d+ \/ \d+ ms/.test(o)), name + ' every golfer label has its times: ' + opts[opts.length - 1]);
      check(opts.some(o => /^24\/8 · Pro golfers TW, EE, FC · 800 \/ 267 ms$/.test(o)), name + ' golfers are named by initials');
      check(!/tour tempo|novosel|woods|matsuyama/i.test(await p.evaluate(() => document.body.innerText + [...document.querySelectorAll('option, optgroup')].map(o => o.textContent + o.label).join(' '))), name + ' no brand or golfer names on the page');
      check(/^800 \/ 267 ms · /.test(await p.textContent('#g-eyebrow')), name + ' the card shows the times: ' + await p.textContent('#g-eyebrow')); }
    const val = await p.evaluate(() => [...document.querySelectorAll('#preset option')].find(o => /Pro golfer HM/.test(o.textContent))?.value);
    // Picking a golfer changes the card's times and the graph shows the change.
    if (val) { await p.selectOption('#preset', val); check(await p.evaluate(() => document.getElementById('canvas-wrap').classList.contains('updated')), name + ' the graph lights up when a golfer is picked'); await shot(p, `phone-updated-${name}.png`);
      check(/^1015 \/ 240 ms \+200 · /.test(await p.textContent('#g-eyebrow')), name + ' the card follows: ' + await p.textContent('#g-eyebrow'));
      await p.waitForTimeout(1100); check(!(await p.evaluate(() => document.getElementById('canvas-wrap').classList.contains('updated'))), name + ' and settles'); }
    if (val) { await p.selectOption('#preset', val); await p.waitForTimeout(400); if (name === 'chromium') await shot(p, 'phone-pause.png'); }
    await p.context().close();
    p = await page(b, 375, 548); m = await metrics(p); console.log(name, 'SE', JSON.stringify(m));
    check(m.overflow <= 0, name + ' no overflow SE'); check(m.dock.bottom <= m.vh + 1, name + ' SE dock above fold'); check(m.small.length === 0, name + ' SE targets: ' + m.small);
    if (name === 'chromium') { await shot(p, 'phone-se.png'); await p.tap('.tabs-mode [data-mode=sweep]'); await p.waitForTimeout(300); await shot(p, 'phone-se-swing.png'); await p.tap('#btn-edit'); await p.waitForTimeout(400); await shot(p, 'phone-se-sheet.png'); }
    await p.context().close();
    p = await page(b, 320, 568); m = await metrics(p); check(m.overflow <= 0, name + ' no overflow 320 (' + m.overflow + ')'); await p.context().close();
    p = await page(b, 1280, 800, false); m = await metrics(p); console.log(name, 'desktop', JSON.stringify(m.canvas)); check(m.overflow <= 0, name + ' no overflow desktop');
    if (name === 'chromium') { await shot(p, 'desktop.png'); await p.click('.tabs-mode [data-mode=sweep]'); await p.waitForTimeout(300); await shot(p, 'desktop-swing.png'); }
    // Desktop: the download is a WAV file, and the way back to the site is in the header.
    { await p.click('#btn-dl'); await p.waitForTimeout(300); const [d] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), p.click('#panel .primary')]); check(/^ossgolf-.*\.wav$/.test(d.suggestedFilename()), name + ' download: ' + d.suggestedFilename()); }
    check(await p.getAttribute('header.site .crumbs a', 'href') === '/utilities/' && await p.getAttribute('header.site .site-mark', 'href') === '/', name + ' header links home and to Utilities');
    await p.context().close();
    // The Utilities page lists Tempo, and every page's header links to Utilities.
    { const ctx = await b.newContext({ viewport: { width: 393, height: 659 } }), q = await ctx.newPage(); q.on('pageerror', e => bad('pageerror ' + e.message)); q.on('console', m => { if (m.type() === 'error') bad('console ' + m.text()); });
      await q.goto(SITE + '/'); check(await q.locator('header a[href="/utilities/"]').count() === 1, name + ' home header links to Utilities');
      await q.click('header a[href="/utilities/"]'); await q.waitForLoadState(); check(/Utilities/.test(await q.title()), name + ' utilities page title: ' + await q.title());
      check(await q.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, name + ' utilities page: no sideways overflow');
      await shot(q, `utilities-${name}.png`);
      // Tempo is a card: its screenshot, its name and an Open button.
      await q.locator('.util-card .util-shot img').scrollIntoViewIfNeeded(); // it loads when it nears the screen
      await q.waitForFunction(() => { const i = document.querySelector('.util-card .util-shot img'); return i.complete && i.naturalWidth > 600; }, null, { timeout: 15000 }).then(() => ok(name + ' the Tempo card shows its screenshot'), () => bad(name + ' the Tempo card has no screenshot'));
      { const o = await q.locator('.util-card .util-open').boundingBox(); check(o && o.height >= 44, name + ' the Open button is a full touch target: ' + Math.round(o?.height)); }
      await q.click('.util-card .util-open'); await q.waitForLoadState(); check(q.url().endsWith('/utilities/tempo/'), name + ' the Tempo link opens the page'); await ctx.close(); }
    await b.close();
  }
console.log(fails.length ? `\n${fails.length} FAILED` : '\nall passed');
process.exit(fails.length ? 1 : 0);
