// Synthetic article and response only. No content goes to a writing provider.
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');
const model='google/gemini-3.1-pro-preview';
const base=process.env.STUDIO_URL||'http://127.0.0.1';
const root=process.env.STUDIO_STATIC||path.resolve(__dirname,'../backend/static');
const date='2026-01-01T00:00:00';
const hooks=['断网了，笔记还能搜吗？','飞机上能搜到上次会议的笔记吗？','这次更新，最有用的功能藏在断网以后。'];
const drafts=['反差','场景','观点'].map((word,index)=>({
  title:word+'版',perspective:{category:'工具产品',source:'本人经历'},titles:['甲','乙','丙'],hooks,notes:[],
  script:hooks[0]+'\n\n'+word+'示例。原来要联网，现在可以离线搜本地笔记。\n\n出门前，先看看那条笔记在不在本机。'
}));
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,
    ...(base.startsWith('https:')&&process.env.TEST_PROXY?{proxy:{server:process.env.TEST_PROXY}}:{})});
  try{
    for(const width of [1440,390]){
      let article={id:'original',created_at:date,updated_at:date,revision:1,status:'completed',
        request:{mode:'topic',content_kind:'article',model,topic:'笔记新功能',ip_name:'科技号',industry:'AI',structure:'news_analysis'},
        script:'新版笔记支持本机离线搜索，仅对部分用户开放。',title:'笔记更新',titles:[],hooks:[],notes:[]};
      let spoken=null, posts=0;
      const context=await browser.newContext({viewport:{width,height:960}});
      const page=await context.newPage();
      page.setDefaultTimeout(9500);
      const errors=[];
      page.on('pageerror',e=>errors.push(e.stack));
      await context.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url()),endpoint=url.pathname;
        if(url.origin!==new URL(base).origin)return route.abort();
        if(!endpoint.startsWith('/api/')){
          if(process.env.STUDIO_URL)return route.continue();
          if(endpoint==='/')return route.fulfill({path:path.join(root,'studio.html')});
          if(endpoint.startsWith('/static/'))return route.fulfill({path:path.join(root,endpoint.slice(8))});
          return route.abort();
        }
        let json=[];
        if(endpoint==='/api/model-settings')json={revision:1,selected:{}};
        if(endpoint==='/api/remixes/config')json={models:[]};
        if(endpoint==='/api/scripts/capabilities')json={version:4,configured:true,articles:true,article_to_spoken:true,article_flow:true,article_perspective:true,spoken_sources:true,comment_heading:'^暂无评论$',
          roundup_heading:'^(玩法)\\s*(\\d+)：(.+)$',
          models:[{id:model,name:'写作模型'}],default_model:model};
        if(endpoint==='/api/scripts'&&req.method()==='GET')json=url.searchParams.has('kind')?[article]:spoken?[spoken]:[];
        if(endpoint==='/api/scripts/original'){
          if(req.method()==='PUT')article={...article,...req.postDataJSON(),revision:2};
          json=article;
        }
        if(endpoint==='/api/scripts'&&req.method()==='POST'){
          posts++;
          spoken={id:'converted',request:req.postDataJSON(),revision:1,updated_at:date,created_at:date,status:'completed',
            article_flow:true,drafts:structuredClone(drafts),selected_index:0,...drafts[0]};
          json={...spoken,status:'queued'};
        }
        if(endpoint==='/api/scripts/converted'){
          if(req.method()==='PUT'){
            const edits=req.postDataJSON(),index=edits.select_index??spoken.selected_index;
            Object.assign(spoken.drafts[spoken.selected_index],{script:edits.script,title:edits.title});
            spoken={...spoken,...spoken.drafts[index],revision:spoken.revision+1,selected_index:index};
          }
          json=spoken;
        }
        return route.fulfill({json});
      });
      const ui=id=>page.locator('#'+id);
      await page.goto(base+'/#articles',{waitUntil:'domcontentloaded'});
      await ui('article-body').waitFor();
      const edited=article.script+' 首次下载仍需联网。';
      await ui('article-body').fill(edited);
      await ui('article-to-spoken').click();
      await ui('script-adapt').waitFor();
      assert.equal(await ui('script-mode').inputValue(),'article_to_spoken');
      assert.equal(await ui('script-reference').inputValue(),'笔记更新\n\n'+edited);
      assert.equal(await ui('script-structure').inputValue(),'tech');
      assert.equal(await ui('script-ip-name').inputValue(),'科技号');
      assert.equal(posts,0);
      assert.equal(await ui('script-experience').isVisible(),true);
      assert.equal(await ui('script-experience').inputValue(),'');
      const experience='上次出差时，我离线查到了一份本地笔记。';
      await ui('script-experience').fill(experience);
      await ui('script-mode').selectOption('rewrite');
      assert.equal(await ui('script-adapt').isVisible(),false);
      assert.equal(await ui('script-experience').isVisible(),false);
      await ui('script-mode').selectOption('article_to_spoken');
      for(const [seconds,goal] of [[30,200],[60,400],[90,600],[180,1200],[330,'2000–3000']]){
        await ui('script-duration').selectOption(String(seconds));
        assert((await ui('script-target').innerText()).includes(goal+' 字'));
        assert((await ui('script-rate').innerText()).includes('每分钟 400 字'));
      }
      assert.match(await ui('script-rate').innerText(),/2200 字.*3000 字约 7 分钟 30 秒/);
      await ui('script-topic').fill('给经常出差的人讲，保留实用限制。');
      const ref=ui('script-reference');
      const numbered=Array.from({length:10},(_,n)=>'玩法 '+(n+1)+'：示例').join('\n');
      await ref.fill(numbered);
      assert.match(await ui('script-adapt').textContent(),/A · 直接盘点[\s\S]*B · 场景切入[\s\S]*C · 认知反差/);
      assert.match(await ui('script-roundup').textContent(),/已识别 10 项/);
      await ref.fill(numbered.replace('玩法 6：','玩法 9：'));
      assert.match(await ui('script-roundup').textContent(),/按原文顺序/);
      await ref.fill('测试标题\n第一句。\n暂无评论\n'+numbered);
      assert.match(await ui('script-roundup').textContent(),/引用数据时优先交代原文出处和统计范围。已排除文末留言/);
      assert.match(await ui('script-adapt').textContent(),/A · 标题直入[\s\S]*B · 原文首句[\s\S]*C · 主线追问/);
      assert.match(await ui('script-adapt').textContent(),/主线追问/);
      await ref.fill('https://mp.weixin.qq.com/s/example');
      assert.equal(await ref.evaluate(el=>el.checkValidity()),false);
      await ref.fill('文'.repeat(30001));
      assert.equal(await ref.evaluate(el=>el.checkValidity()),false);
      const full='测试原文'.repeat(3200)+edited;
      await ref.fill(full);
      assert.equal(await ref.evaluate(el=>el.checkValidity()),true);
      assert(await page.evaluate(()=>document.body.scrollWidth<=window.innerWidth+1));
      if(process.env.QA_DIR){
        await ref.fill('笔记更新\n\n'+edited);
        await page.locator('#script-settings-heading').evaluate(el=>el.scrollIntoView({block:'start'}));
        await page.screenshot({path:path.join(process.env.QA_DIR,'settings-'+width+'.png')});
        await ref.fill(full);
      }
      await ui('script-generate').click();
      await ui('script-body').waitFor();
      assert.equal(spoken.request.reference,full);
      assert.equal(spoken.request.experience,experience);
      assert.match(await ui('script-result-model').textContent(),/工具产品 · 本人经历/);
      assert.equal(spoken.request.duration,330);
      assert.equal(spoken.request.variant_count,3);
      assert.equal(spoken.request.mode,'article_to_spoken');
      assert.equal(spoken.request.structure,'tech');
      assert.equal(await page.locator('#script-candidates article').count(),3);
      assert.match(await ui('script-candidates').textContent(),/主线追问/);
      await page.locator('#script-hooks button').nth(1).click();
      assert.equal(await ui('script-body').inputValue(),drafts[0].script.replace(hooks[0],hooks[1]));
      await page.locator('#script-candidates button').nth(1).click();
      await page.waitForFunction(()=>document.querySelector('#script-title').value==='场景版');
      assert(spoken.drafts[0].script.startsWith(hooks[1]));
      assert.equal(await page.locator('#script-candidates .script-card-pace').count(),3);
      for(const [size,time] of [[400,'1 分钟'],[1200,'3 分钟'],[2200,'5 分钟 30 秒'],[3000,'7 分钟 30 秒']]){
        await ui('script-body').fill('文'.repeat(size-1)+' \n🎤');
        const expected=size+' 字 · 预计口播 '+time;
        assert.equal(await ui('script-count').textContent(),expected);
        assert.equal(await page.locator('#script-candidates .chosen .script-card-pace').textContent(),expected);
      }
      await ui('script-body').fill('我自己写的第一句。\n\n后面的内容。');
      await page.locator('#script-hooks button').last().click();
      assert.equal(await ui('script-body').inputValue(),'我自己写的第一句。\n\n后面的内容。');
      await ui('script-save').click();
      await page.waitForFunction(()=>document.querySelector('#script-save-state').textContent.includes('已保存'));
      await page.reload({waitUntil:'domcontentloaded'});
      await ui('script-body').waitFor();
      assert.equal(await ui('script-mode').inputValue(),'article_to_spoken');
      assert.equal(await ui('script-duration').inputValue(),'330');
      assert.equal(await ref.inputValue(),full);
      assert.equal(await ui('script-experience').inputValue(),experience);
      assert.equal(await ui('script-body').inputValue(),'我自己写的第一句。\n\n后面的内容。');
      await ui('script-new').click();
      assert.equal(await ui('script-experience').inputValue(),'');
      assert.equal(posts,1);
      assert.equal(article.script,edited);
      assert.deepEqual(errors,[]);
      console.log(width,'passed article transfer, original, limits, 3 takes, opening switch, manual edits and history');
      await context.close();
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
