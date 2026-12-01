// End-to-end browser run against a deployed URL. Usage: node test/e2e.cjs <url> <shots-dir>
// Needs playwright (or playwright-core via PW=<path>) and a Chrome install.
const path = require('node:path'), fs = require('node:fs');
let pw; try { pw = require(process.env.PW || 'playwright'); } catch { pw = require('playwright-core'); }
const url = process.argv[2] || 'http://localhost:4173/', out = path.resolve(process.argv[3] || 'shots');
fs.mkdirSync(out, { recursive: true });
const log = [];
const ok = (c, m) => { log.push(`${c ? 'PASS' : 'FAIL'} ${m}`); console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) process.exitCode = 1; };

(async () => {
  const browser = await pw.chromium.launch({ channel: 'chrome' });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(String(e)));
  page.on('requestfailed', r => errors.push('requestfailed ' + r.url()));

  await page.goto(url, { waitUntil: 'networkidle' });
  ok((await page.title()) === 'Evidence Desk', 'title');
  await page.screenshot({ path: path.join(out, '1-landing.png') });

  // --- live AI run
  await page.click('#run');
  await page.waitForSelector('#trace li.ev', { timeout: 60000 });
  await page.waitForSelector('.card.verified', { timeout: 120000 });
  await page.screenshot({ path: path.join(out, '2-agents-working.png') });
  await page.waitForSelector('#stats:not([hidden])', { timeout: 180000 });
  const stats = await page.$$eval('#stats .tile b', n => n.map(x => x.textContent));
  console.log('stats tiles', stats);
  const statuses = await page.$$eval('.card', n => n.map(c => c.className));
  ok(statuses.length === 8, '8 cards');
  ok(statuses.filter(c => c.includes('verified')).length >= 4, '>=4 verified answers');
  ok(statuses.filter(c => c.includes('not_covered')).length >= 1, 'at least one honest gap');
  const quotes = await page.$$eval('.card.verified blockquote', n => n.length);
  ok(quotes >= 4, 'verified cards show citations');
  const agentsSeen = await page.$$eval('#trace .a', n => [...new Set(n.map(x => x.textContent.split(' ')[0]))]);
  ok(['planner', 'retriever', 'answerer', 'verifier', 'auditor'].every(a => agentsSeen.includes(a)), 'trace shows all agent roles: ' + agentsSeen.join(','));
  await page.click('.card.verified .linkbtn');
  await page.locator('.card.verified').first().scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo({ top: 520 }));
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(out, '3-verified-answers.png') });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exp-md')]);
  ok(/answers\.md$/.test(dl.suggestedFilename()), 'markdown export downloads');
  const brief = await page.textContent('#brief');
  console.log('brief:', brief.trim());

  // --- outage / fallback path
  await page.evaluate(() => window.scrollTo({ top: 0 }));
  await page.check('#outage');
  await page.click('#run');
  await page.waitForSelector('#stats:not([hidden])', { timeout: 60000 });
  const fb = await page.$$eval('.card.fallback', n => n.length);
  ok(fb >= 5, `fallback cards flagged (${fb})`);
  ok(await page.isVisible('.banner'), 'degraded banner visible');
  await page.evaluate(() => window.scrollTo({ top: 380 }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, '4-ai-outage-fallback.png') });

  // --- how it works section
  await page.uncheck('#outage');
  await page.evaluate(() => document.querySelector('#how').scrollIntoView());
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, '5-how-it-works.png') });

  // --- mobile
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const mp = await m.newPage();
  await mp.goto(url, { waitUntil: 'networkidle' });
  const overflow = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(overflow <= 1, 'no horizontal scroll on mobile (overflow ' + overflow + 'px)');
  await mp.screenshot({ path: path.join(out, 'mobile.png') });

  ok(errors.length === 0, 'no console errors / failed requests ' + JSON.stringify(errors));
  await browser.close();
  fs.writeFileSync(path.join(out, 'e2e-log.txt'), log.join('\n') + '\n');
})().catch(e => { console.error(e); process.exit(1); });
