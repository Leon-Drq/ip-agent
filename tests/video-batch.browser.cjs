// Exercise the normal create page without submitting a paid or GPU job.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');
const base=process.env.STUDIO_URL || 'http://127.0.0.1';
const staticDir=path.resolve(__dirname,'../backend/static');
const model=id=>({id,name:id,available:true});
const engines={tts:[model('gpt_sovits')],lipsync:[model('latentsync_15')],restoration:[model('none')]};
const avatars=[{id:'avatar',name:'测试形象',video_id:'vid',voice_id:'voice',created_at:'2026-01-01'}];
const voices=[{id:'voice',name:'测试声音',audio_id:'aud',tts_model:'gpt_sovits',created_at:'2026-01-01'}];
const history={id:'record',title:'已保存的一轮文案',status:'completed',drafts:[
  {title:'文案 A',script:'第一篇\n\n保留段落。'}, {title:'文案 B',script:'第二篇。'}]};
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,
    ...(base.startsWith('https:') && process.env.TEST_PROXY ? {proxy:{server:process.env.TEST_PROXY}}:{})});
  try{
    for(const width of [1440,390]){
      const context=await browser.newContext({viewport:{width,height:900}});
      const page=await context.newPage(), payloads=[], errors=[];
      page.on('pageerror',e=>errors.push(e.stack));
      await context.route('**/*',async route=>{
        const req=route.request(), url=new URL(req.url());
        if(url.origin!==new URL(base).origin)return route.abort();
        if(url.pathname.startsWith('/api/')){
          let json=[];
          if(url.pathname==='/api/health')json={ready:true,engines,studio_version:'2026.12.04.4'};
          if(url.pathname==='/api/model-settings')json={revision:1,selected:{tts:'gpt_sovits',lipsync:'latentsync_15',restoration:'none'}};
          if(url.pathname==='/api/remixes/config')json={models:[]};
          if(url.pathname==='/api/avatars')json=avatars;
          if(url.pathname==='/api/voices')json=voices;
          if(url.pathname==='/api/scripts')json=[history];
          if(url.pathname==='/api/scripts/record')json=history;
          if(url.pathname==='/api/video-batches'){
            assert.equal(req.method(),'POST');
            payloads.push(req.postDataJSON());
            if(payloads.length===1)return route.abort('failed');
            json={job_ids:['one','two','three']};
          }
          return route.fulfill({json});
        }
        if(process.env.STUDIO_URL)return route.continue();
        if(url.pathname==='/')return route.fulfill({path:path.join(staticDir,'studio.html')});
        if(url.pathname.startsWith('/static/'))return route.fulfill({path:path.join(staticDir,url.pathname.slice(8))});
        return route.fulfill({json:{}});
      });
      await page.goto(base+'/#create',{waitUntil:'domcontentloaded'});
      await page.waitForFunction(()=>document.querySelector('#editor-avatar').value==='avatar');
      await page.locator('#batch-import').click();
      await page.locator('#batch-history summary').click();
      await page.locator('#batch-history input').first().waitFor();
      for(const box of await page.locator('#batch-history input').all())await box.check();
      await page.locator('#batch-apply:not(:disabled)').click();
      assert.equal(await page.locator('#script').inputValue(),history.drafts[0].script);
      const extra=page.locator('#batch-extra-scripts textarea');
      assert.equal(await extra.first().inputValue(),'第二篇。');
      await page.locator('#batch-add').click();
      await page.locator('#generate-video').click();
      assert.match(await page.locator('#batch-message').innerText(),/文案 3/);
      assert.equal(payloads.length,0);
      await extra.nth(1).fill('第三篇。');
      assert.equal(await page.locator('#generate-audio').isVisible(),false);
      await page.locator('#generate-video').click();
      await page.waitForFunction(()=>document.querySelector('#batch-message').textContent.includes('去重'));
      await page.reload({waitUntil:'domcontentloaded'});
      await page.waitForFunction(()=>document.querySelector('#editor-avatar').value==='avatar');
      assert.match(await page.locator('#video-submit-label').textContent(),/重试原批次/);
      await page.locator('#generate-video').click();
      await page.locator('#batch-projects').waitFor({state:'visible'});
      assert.equal(payloads.length,2);
      assert.deepEqual(payloads[0],payloads[1]);
      assert.deepEqual(payloads[1].scripts,[history.drafts[0].script,'第二篇。','第三篇。']);
      assert.equal(payloads[1].avatar_id,'avatar');assert.equal(payloads[1].voice_id,'voice');
      assert.equal(await page.locator('#generate-audio').isVisible(),true);
      await page.locator('#batch-projects').click();
      await page.locator('#page-projects').waitFor({state:'visible'});
      assert.deepEqual(errors,[]);
      await context.close();
    }
    console.log('Video batches passed for desktop and mobile: saved scripts, separate entries, blank validation, retry after reload, receipt and projects.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
