// Use a fresh browser profile and synthetic responses. Never send user text to a provider.
const {chromium}=require('playwright');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=process.env.STUDIO_STATIC||path.resolve(__dirname,'../backend/static');
const base=process.env.STUDIO_URL||'http://127.0.0.1';
const model='google/gemini-3.1-pro-preview';
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,
    ...(base.startsWith('https:')&&process.env.TEST_PROXY?{proxy:{server:process.env.TEST_PROXY}}:{})});
  try{
    for(const width of [1440,390]){
      const context=await browser.newContext({viewport:{width,height:920}});
      const page=await context.newPage(),errors=[],posts=[];
      page.setDefaultTimeout(12000);
      page.on('pageerror',e=>errors.push(e.stack));
      let result;
      await context.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url()),api=url.pathname;
        if(url.origin!==new URL(base).origin)return route.abort();
        if(!api.startsWith('/api/')){
          if(process.env.STUDIO_URL)return route.continue();
          if(api==='/')return route.fulfill({path:path.join(root,'studio.html')});
          if(api.startsWith('/static/'))return route.fulfill({path:path.join(root,api.slice(8))});
          return route.abort();
        }
        let json=[];
        if(api==='/api/model-settings')json={revision:1,selected:{}};
        if(api==='/api/remixes/config')json={models:[]};
        if(api==='/api/scripts/capabilities'){
          if(process.env.STUDIO_URL)return route.continue();
          json={version:4,word_check:true,word_repair:true,configured:true,article_to_spoken:true,articles:true,
            article_flow:true,article_perspective:true,models:[{id:model,name:'写作模型'}],default_model:model};
        }
        if(req.method()==='POST')posts.push(api);
        if(api==='/api/scripts'&&req.method()==='POST'){
          const input=req.postDataJSON();
          const drafts=['演示笔记','上课之前','听听反馈'].map((title,i)=>({title,script:'示例口播第 '+i+' 段。',titles:[],hooks:[],notes:[]}));
          result={id:'sample',created_at:'2026-01-01',updated_at:'2026-01-01',revision:1,request:input,
            status:'completed',drafts,usage:{repair_calls:1,cost:0.01},selected_index:0,...drafts[0]};
          json={...result,status:'queued'};
        }
        if(api==='/api/scripts'&&req.method()==='GET'&&result)json=[result];
        if(api==='/api/scripts/sample')json=result;
        return route.fulfill({json});
      });
      const el=id=>page.locator('#'+id);
      const manual=el('wc-manual'),marks=page.locator('#wc-results mark');
      const check=async text=>{await manual.fill(text);await el('wc-check').click();};
      const tab=name=>page.locator('#wc-mode').getByText(name,{exact:true}).click();
      const noOverflow=async()=>assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth+1&&
        document.querySelector('#page-scroll').scrollWidth<=document.querySelector('#page-scroll').clientWidth+1));
      await page.goto(base+'/#wordcheck',{waitUntil:'domcontentloaded'});
      await page.getByText('输入文字后，风险词和修改建议会出现在这里。').waitFor();
      assert.equal(await page.locator('#sidebar a[href="#wordcheck"]').count(),1);
      await check('最近的第一步，第一次，最后讲一个案例。欢迎留言讨论。');
      assert.equal(await marks.count(),0);
      await check('🌿全网第一，七天美白，最-便宜！加💬Ｖ，醉好。最后３件。');
      assert.deepEqual(await marks.allTextContents(),['全网第一','七天美白','最-便宜','加💬Ｖ','醉好','最后３件']);
      await noOverflow();
      await page.locator('#wc-results').getByText('定位').nth(3).click();
      assert.equal(await manual.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),'加💬Ｖ');
      await check('包上岸，手慢无。');
      await tab('抖音');assert.deepEqual(await marks.allTextContents(),['手慢无']);
      await tab('小红书');assert.deepEqual(await marks.allTextContents(),['包上岸']);
      await check('七天美白。七天瘦十斤。防癌抗癌。优于母乳。保过。保本高收益。零甲醛。根治猫癣。');
      assert.equal(await marks.count(),8);
      await check('联系 １ ３８-００００-００００。ＶＸ。１０万人推荐。');
      assert.deepEqual(await marks.allTextContents(),['１ ３８-００００-００００','ＶＸ','１０万人推荐']);
      await el('wc-manage').click();
      assert.equal(await el('wc-scope').inputValue(),'xiaohongshu');
      await el('wc-filter').fill('包上岸');
      await page.locator('#wc-list').getByText('停用').click();
      await el('wc-new').click();
      await el('wc-category').fill('自定义组');
      await el('wc-terms').fill('<测试>词、指定新词');
      await el('wc-advice').fill('使用具体事实。');
      await page.locator('#wc-editor button[type=submit]').click();
      await el('wc-close').click();
      await page.reload({waitUntil:'domcontentloaded'});
      await page.getByText('输入文字后，风险词和修改建议会出现在这里。').waitFor();
      await check('<测试>词，包上岸。');
      assert.deepEqual(await marks.allTextContents(),['测试>词']);
      await el('wc-manage').click();
      const [download]=await Promise.all([page.waitForEvent('download'),el('wc-export').click()]);
      const backup=await require('node:fs/promises').readFile(await download.path());
      assert.equal(JSON.parse(backup).overrides.length,2);
      page.once('dialog',dialog=>dialog.accept());
      await el('wc-reset').click();
      await el('wc-close').click();
      assert.deepEqual(await marks.allTextContents(),['包上岸']);
      await el('wc-manage').click();
      page.once('dialog',dialog=>dialog.accept());
      await el('wc-file').setInputFiles({name:'rules.json',mimeType:'application/json',buffer:backup});
      await page.locator('#wc-list').getByText('自定义组',{exact:true}).waitFor();
      await el('wc-close').click();
      assert.deepEqual(await marks.allTextContents(),['测试>词']);
      assert.deepEqual(posts,[]);
      await page.evaluate(()=>location.hash='articles');
      await el('article-topic').fill('指定新词。');
      const articleRepair=page.locator('#article-precheck .wc-repair input');
      await articleRepair.waitFor();
      assert(await articleRepair.isChecked());
      await articleRepair.uncheck();
      assert.equal(await page.locator('#article-precheck .wc-high').isVisible(),false);
      await page.locator('#article-precheck .wc-source-check>summary').click();
      await page.locator('#article-precheck .wc-high').waitFor();
      await page.evaluate(()=>location.hash='scripts');
      await el('script-mode').selectOption('topic');
      await el('script-topic').fill('指定新词。');
      const scriptRepair=page.locator('#script-precheck .wc-repair input');
      await scriptRepair.waitFor();
      assert.equal(await scriptRepair.isChecked(),false);
      await scriptRepair.check();
      await page.locator('#script-precheck .wc-high').waitFor({state:'attached'});
      assert.equal(await page.locator('#script-precheck .wc-high').isVisible(),false);
      assert.match(await el('script-precheck').innerText(),/原文有风险词也能生成/);
      if(process.env.QA_DIR){
        await el('script-precheck').scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(process.env.QA_DIR,'gate-'+width+'.png')});
      }
      await noOverflow();
      await el('script-generate').click();
      await el('script-body').waitFor();
      assert.equal(result.request.word_check.platform,'xiaohongshu');
      assert.equal(result.request.word_check.overrides.length,2);
      assert.equal(posts.filter(p=>p==='/api/scripts').length,1);
      assert.equal(result.request.word_check.auto_repair,true);
      await page.locator('#script-postcheck .wc-ok').waitFor();
      assert.match(await el('script-result-model').textContent(),/自动修正 1 次/);
      assert.match(await el('script-postcheck').innerText(),/通过当前词库检测/);
      await el('script-title').fill('全网第一');
      const count=page.locator('#script-postcheck .wc-high');
      await count.waitFor();
      assert.equal(await count.textContent(),'高风险 1 处');
      await el('script-body').fill('联系QQ。');
      await page.locator('#script-postcheck').getByText('高风险 2 处').waitFor();
      await page.locator('#script-postcheck summary').click();
      await page.locator('#script-postcheck mark').first().waitFor();
      await el('script-title').fill('新标题');
      await el('script-body').fill('手动修改后的内容。');
      await page.locator('#script-postcheck .wc-ok').waitFor();
      assert.equal(posts.filter(p=>p==='/api/scripts').length,1);
      await noOverflow();
      assert.deepEqual(errors,[]);
      await context.close();
      console.log(width,'passed manual checks, placement, per-platform rules, persistence, generation and draft recheck');
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
