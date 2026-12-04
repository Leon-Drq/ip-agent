// Run with Playwright and Chromium. An optional studio URL tests its deployed UI.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');

(async () => {
  const url = process.argv[2];
  const origin = url || 'http://127.0.0.1';
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN,
    ...(url?.startsWith('https:') && process.env.TEST_PROXY
      ? {proxy: {server: process.env.TEST_PROXY}} : {})
  });
  try {
    const page = await browser.newPage();
    await page.addInitScript(()=>{
      const key='ip-agent.script-profile.v1:旧科技档案';
      if(!localStorage.getItem(key)){
        localStorage.setItem(key,JSON.stringify({revision:'old',settings:{
          ip_name:'旧科技档案',industry:'科技',mode:'plan',topic_sources:['youtube']
        }}));
      }
    });
    let online = false;
    let submissions = 0;
    let input;
    const model = 'google/gemini-3.1-pro-preview';
    const draft = {id:'test-history', status:'completed', revision:1, title:'旧稿', script:'旧正文',
      created_at:'2026-01-01', updated_at:'2026-01-01', request:{ip_name:'旧档案', mode:'plan'}};
    await page.route('**/*', route => {
      const request = route.request();
      const {pathname, origin: requestOrigin} = new URL(request.url());
      if (requestOrigin !== origin) return route.abort();
      if (pathname.startsWith('/api/scripts')) {
        if (!online) return route.fulfill({status:503, json:{detail:'工作室离线'}});
        if (pathname.endsWith('/capabilities')) return url ? route.continue()
          : route.fulfill({json:{configured:true, version:4, topic_sources:true, trend_search:true, models:[{id:model,name:'测试模型'}], default_model:model}});
        if (pathname === '/api/scripts' && request.method() === 'POST') {
          submissions++;
          input = request.postDataJSON();
          return route.fulfill({json:{id:'test-plan', status:'choosing', revision:1, request:input,
            title:'本轮选题', created_at:'2026-01-02', ideas:Array.from({length:10},(_,i)=>({topic:'选题'+i, angle:'测试角度',
              source:{platform:'aihot', title:'原始报道',url:'https://example.org/news',canonical:'https://aihot.news/items/test',
                date:'2026-01-01',outlet:'测试媒体'}}))}});
        }
        return route.fulfill({json: pathname === '/api/scripts' ? [draft] : draft});
      }
      if (request.method() !== 'GET') return route.abort();
      if (url) return route.continue();
      const staticDir = path.resolve(__dirname, '../backend/static');
      if (pathname === '/') return route.fulfill({path:path.join(staticDir,'studio.html')});
      if (pathname.startsWith('/static/')) return route.fulfill({path:path.join(staticDir,pathname.slice(8))});
      return route.fulfill({json: pathname === '/api/health' ? {ready:true} : []});
    });
    await page.goto(origin+'/#scripts', {waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>!document.querySelector('#script-profile-select').disabled);
    const generate = page.locator('#script-generate');
    assert.equal(await generate.isDisabled(), true);
    assert.equal(await page.locator('#script-service-notice').isVisible(), true);
    await page.locator('#script-ip-name').fill('恢复测试');
    await page.locator('#script-prefix').fill('保留当前提示词');
    assert.equal(await page.locator('#script-trend-mode').isChecked(),false);
    await page.locator('#script-industry').fill('AI 科技分享');
    await page.locator('#script-trend-mode').check();
    await page.locator('#script-trend-options summary').click();
    await page.locator('#script-sources input[value="aihot"]').check();
    await page.locator('#script-sources input[value="youtube"]').check();
    online = true;
    await page.waitForFunction(()=>!document.querySelector('#script-generate').disabled, null, {timeout:16000});
    await page.locator('[data-script-id="test-history"]').waitFor();
    assert.equal(await page.locator('#script-ip-name').inputValue(), '恢复测试');
    assert.equal(await page.locator('#script-prefix').inputValue(), '保留当前提示词');
    assert.equal(await page.locator('#script-error').isVisible(), false);
    assert.equal(await page.locator('#script-service-notice').isVisible(), false);
    assert.equal(submissions, 0);
    await generate.click();
    await page.waitForFunction(()=>document.querySelectorAll('#script-ideas input').length===10);
    assert.equal(submissions, 1);
    assert.equal(input.mode, 'plan');
    assert.equal(input.trend_mode,true);
    assert.deepEqual(input.topic_sources,['aihot','youtube']);
    const first = page.locator('#script-ideas label').first();
    assert.equal(await first.getByRole('link',{name:'原始报道'}).getAttribute('href'),'https://example.org/news');
    assert.equal(await first.getByRole('link',{name:'AIHOT 阅读页'}).getAttribute('href'),'https://aihot.news/items/test');
    await page.locator('#script-trend-mode').uncheck();
    assert.equal(await page.locator('#script-trend-options').isVisible(),false);
    await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/scripts')&&r.request().method()==='POST'),generate.click()]);
    assert.equal(submissions,2);
    assert.equal(input.trend_mode,undefined);
    assert.equal(input.topic_sources,undefined);
    const profile=page.locator('#script-profile-select'), trend=page.locator('#script-trend-mode');
    await profile.selectOption({label:'旧科技档案'});
    await page.waitForFunction(()=>document.querySelector('#script-trend-mode').checked);
    await trend.uncheck();
    await page.locator('#script-profile-save').click();
    await page.waitForFunction(()=>document.querySelector('#script-profile-status').textContent.includes('已保存'));
    await page.locator('#script-profile-new').click();
    await profile.selectOption({label:'旧科技档案'});
    await page.waitForFunction(()=>document.querySelector('#script-ip-name').value==='旧科技档案');
    assert.equal(await trend.isChecked(),false);
    assert.equal(await page.locator('#script-sources input[value="youtube"]').isChecked(),true);
    await trend.check();
    await page.locator('#script-profile-save').click();
    await page.locator('#script-profile-new').click();
    await profile.selectOption({label:'旧科技档案'});
    await page.waitForFunction(()=>document.querySelector('#script-trend-mode').checked);
    assert.equal(input.ip_name, '恢复测试');
    assert.equal(input.prefix_prompt, '保留当前提示词');
    console.log('PASS: reconnected without reload, preserved form, generated 10 fixture topics on a single click');
  } finally {await browser.close();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
