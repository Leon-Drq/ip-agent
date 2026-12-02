// Standalone UI regression. Run with Playwright and Chromium on the test machine:
// node tests/script-history.browser.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_BIN});
  try {
    for (const width of [1440, 390]) {
      const context = await browser.newContext({viewport: {width, height: 900}});
      const page = await context.newPage();
      const rows = Array.from({length: 5}, (_, index) => ({
        id: String(index), status: 'completed', revision: 1,
        created_at: '2026-01-01', updated_at: '2026-01-01',
        title: '测试标题' + index, script: '测试正文' + index, request: {mode: 'topic'}
      }));
      const staticDir = path.resolve(__dirname, '../backend/static');
      let offline = false;
      await context.route('**/*', route => {
        const {hostname, pathname} = new URL(route.request().url());
        if (hostname !== '127.0.0.1') return route.abort();
        if (pathname === '/') return route.fulfill({path: path.join(staticDir, 'studio.html')});
        if (pathname.startsWith('/static/')) return route.fulfill({path: path.join(staticDir, pathname.slice(8))});
        if (offline) return route.fulfill({status: 503, json: {detail: '工作室离线'}});
        let json = [];
        if (pathname === '/api/scripts/capabilities') json = {version: 4, configured: true, models: []};
        if (pathname === '/api/scripts') json = rows.map(({script, request, ...summary}) => summary);
        if (/^\/api\/scripts\/\d$/.test(pathname)) json = rows[Number(pathname.split('/').pop())];
        return route.fulfill({json});
      });
      const click = id => page.locator('[data-script-id="' + id + '"]').click();
      const body = page.locator('#script-body');
      await page.goto('http://127.0.0.1/#scripts');
      const sidebar = page.locator('#sidebar');
      assert.equal(await sidebar.locator('a[href="#topics"]').count(), 0);
      assert.equal(await sidebar.locator('a[href="#scripts"]').count(), 1);
      await click(1);
      await page.waitForFunction(() => document.activeElement.id === 'script-title');
      assert.equal(await body.inputValue(), rows[1].script);
      offline = true;
      await click(0);
      await page.waitForFunction(() => document.querySelector('#script-body').value === '测试正文0');
      await click(4);
      await page.waitForFunction(() => document.querySelector('#script-history-status').textContent.includes('重试'));
      assert.equal(await body.inputValue(), rows[0].script);
      offline = false;
      await click(4);
      await page.waitForFunction(() => document.querySelector('#script-body').value === '测试正文4');
      assert.ok(await page.locator('#script-title').evaluate(el => {
        const box = el.getBoundingClientRect();
        return document.activeElement === el && box.top >= 0 && box.bottom <= innerHeight;
      }));
      await context.close();
    }
    console.log('History open, offline read, failure and retry passed on desktop and mobile.');
  } finally {await browser.close();}
})().catch(error => {console.error(error); process.exitCode = 1;});
