// Run with Playwright and Chromium. All writing requests use local fixtures.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');

const model = 'google/gemini-3.1-pro-preview';
const archive = {ip_name:'测试 IP', industry:'科技', audience:'新手', strengths:'', bio:'',
  prefix_prompt:'口播专属提示', mode:'plan', duration:90, structure:'story', model,
  variant_prompts:['','',''], trend_mode:false};
const key = 'ip-agent.script-profile.v1:测试 ip';

(async () => {
  const base = process.env.STUDIO_URL || 'http://127.0.0.1';
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN,
    ...(new URL(base).protocol === 'https:' && process.env.TEST_PROXY ? {proxy:{server:process.env.TEST_PROXY}} : {})});
  try {
    for (const width of [1440, 390]) {
      const context = await browser.newContext({viewport:{width,height:900},permissions:['clipboard-read','clipboard-write']});
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.stack));
      await page.addInitScript(({key, archive}) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({revision:'v1',settings:archive}));
      }, {key, archive});
      let row = null;
      const drafts = [];
      const ideas = Array.from({length:10}, (_,i) => ({topic:'文章选题 '+i,angle:'读者提问 '+i}));
      const staticDir = path.resolve(__dirname, '../backend/static');
      await context.route('**/*', async route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== new URL(base).origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) {
          if (process.env.STUDIO_URL) return route.continue();
          if (url.pathname === '/') return route.fulfill({path:path.join(staticDir,'studio.html')});
          if (url.pathname.startsWith('/static/')) return route.fulfill({path:path.join(staticDir,url.pathname.slice(8))});
          return route.abort();
        }
        let json = [];
        if (url.pathname === '/api/model-settings') json = {revision:1, selected:{}};
        if (url.pathname === '/api/remixes/config') json = {models:[]};
        if (url.pathname === '/api/scripts/capabilities') json = {articles:true,version:4,configured:true,models:[{id:model,name:'写作模型'}],default_model:model};
        if (url.pathname === '/api/scripts' && req.method()==='GET') json = row && url.searchParams.get('kind')==='article' ? [row] : [];
        if (url.pathname === '/api/scripts' && req.method()==='POST') {
          const input = req.postDataJSON();
          assert.equal(input.content_kind,'article');
          assert.equal(input.mode,'plan');
          assert.equal(input.article_length,800);
          assert.equal(input.structure,'news_analysis');
          assert.equal(input.prefix_prompt,'文章专属提示');
          row = {id:'fixture',revision:1,status:'choosing',title:'一轮选题',request:input,ideas,created_at:'2026-01-01',updated_at:'2026-01-01'};
          json = row;
        }
        if (url.pathname === '/api/scripts/fixture/write') {
          const body = req.postDataJSON();
          assert.deepEqual(body.indices,[1,3]);
          assert.equal(body.settings.content_kind,'article');
          assert.equal(body.settings.structure,'news_analysis');
          for (const i of body.indices) drafts.push({idea_index:i,topic:ideas[i].topic,title:'标题 '+i,script:'这是第 '+i+' 篇的第一段。\n\n这是第二段。'});
          row = {...row,...drafts[0],drafts,selected_index:0,revision:2,status:'completed'};
          // Return the normal queued state so the browser retrieves the finished batch.
          json = {...row,status:'queued',revision:1};
        }
        if (url.pathname === '/api/scripts/fixture') {
          if (req.method()==='PUT') {
            const edit = req.postDataJSON();
            Object.assign(drafts[row.selected_index],{title:edit.title,script:edit.script});
            const index = edit.select_index ?? row.selected_index;
            row = {...row,...drafts[index],selected_index:index,revision:row.revision+1};
          }
          json = row;
        }
        return route.fulfill({json});
      });
      await page.goto(base+'/#scripts');
      const articleLink = page.locator('a[data-route="articles"]');
      if (width<500) await page.locator('.mobile-menu').first().click();
      await articleLink.click();
      await page.locator('#article-profile-select').selectOption('测试 ip');
      await page.waitForFunction(() => document.querySelector('#article-ip-name').value==='测试 IP');
      assert.equal(await page.locator('#article-prefix').inputValue(),'');
      await page.locator('#article-prefix').fill('文章专属提示');
      await page.locator('#article-structure').selectOption({label:'新闻解读'});
      await page.locator('#article-length').selectOption('800');
      await page.locator('#article-profile-save').click();
      await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).settings.article_writing?.article_length===800,key);
      const profile = await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).settings,key);
      assert.equal(profile.duration,90);
      assert.equal(profile.prefix_prompt,'口播专属提示');
      assert.equal(profile.article_writing.structure,'news_analysis');
      await page.locator('#article-generate').click();
      const options = page.locator('#article-ideas input');
      await options.first().waitFor();
      assert.equal(await options.count(),10);
      await options.nth(1).check();
      await options.nth(3).check();
      await page.locator('#article-write').click();
      await page.locator('#article-body').waitFor();
      await page.locator('#article-candidates button').nth(1).click();
      await page.waitForFunction(()=>document.querySelector('#article-title').value==='标题 3');
      await page.locator('#article-body').fill('编辑后的文章\n\n第二段。');
      await page.locator('#article-save').click();
      await page.waitForFunction(()=>document.querySelector('#article-save-state').textContent.includes('已保存'));
      await page.locator('#article-copy').click();
      const copied = await page.evaluate(()=>navigator.clipboard.readText());
      assert.equal(copied.replace(/\r\n/g,'\n'),'标题 3\n\n编辑后的文章\n\n第二段。');
      await page.reload();
      await page.locator('#article-history button').first().click();
      assert.equal(await page.locator('#article-body').inputValue(),'编辑后的文章\n\n第二段。');
      await page.locator('#article-mode').selectOption('topic');
      assert.equal(await page.locator('#article-generate').textContent(),'生成文章');
      assert.ok(await page.locator('#article-topic').evaluate(el=>el.required));
      await page.locator('#article-mode').selectOption('rewrite');
      assert.ok(await page.locator('#article-reference').evaluate(el=>el.required));
      await page.goto(base+'/#scripts');
      assert.equal(await page.locator('#script-history button').count(),0);
      await page.locator('#script-mode').selectOption('rewrite');
      await page.locator('#script-structure').selectOption({label:'新闻解读'});
      assert.match(await page.locator('#script-reference').getAttribute('placeholder'),/新闻原文/);
      assert.equal(await page.locator('#script-trend-mode').isChecked(),false);
      assert.deepEqual(errors,[]);
      await context.close();
    }
    console.log('Article profile, selection, editing, clipboard, history and writing modes passed on desktop and mobile.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
