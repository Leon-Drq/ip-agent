// Check both layouts without uploading media or submitting a render.
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');
const base=process.env.STUDIO_URL||'http://127.0.0.1';
const staticDir=process.env.STUDIO_STATIC||path.resolve(__dirname,'../backend/static');
const model=id=>({id,name:id,available:true});
const engines={tts:[model('gpt_sovits')],lipsync:[model('latentsync_15')],restoration:[model('gn_v14')]};
const avatar={id:'avatar',name:'预检测试',video_id:'video',voice_id:'voice',created_at:'2026-01-01'};
const voice={id:'voice',name:'声音',audio_id:'audio',tts_model:'gpt_sovits',created_at:'2026-01-01'};
const job={mode:'video',audio_ready:true,video_ready:true,avatar_id:'avatar',voice_id:'voice',
  video_id:'video',audio_id:'audio',status:'completed',created_at:'2026-01-01',text:'测试',title:'测试',
  language:'zh',quality:'standard',lipsync_model:'latentsync_15',restoration_model:'gn_v14'};
const jobs=[{...job,id:'fallback',restoration_fallback:true},
  {...job,id:'legacy',status:'failed',video_ready:false,unrestored_ready:true},
  {...job,id:'tracked',face_stats:{frames:40,overlays:20,skipped:0}},
  {...job,id:'partial',face_stats:{frames:40,overlays:2,skipped:3}}];
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,
    ...(process.env.TEST_PROXY?{proxy:{server:process.env.TEST_PROXY}}:{})});
  try{
    for(const width of [1440,390]){
      const context=await browser.newContext({viewport:{width,height:900}});
      const errors=[];
      const page=await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror',e=>errors.push(e.message));
      let checked=0;
      await context.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.origin!==new URL(base).origin)return route.abort();
        if(url.pathname.startsWith('/api/')){
          let json=[];
          switch(url.pathname){
            case '/api/health': json={ready:true,engines,studio_version:'2026.12.17.1'};break;
            case '/api/model-settings': json={revision:1,selected:{tts:'gpt_sovits',lipsync:'latentsync_15',restoration:'gn_v14'}};break;
            case '/api/remixes/config':json={models:[]};break;
            case '/api/avatars':json=[avatar];break;
            case '/api/voices':json=[voice];break;
            case '/api/projects':json=url.search?[]:jobs;break;
            case '/api/uploads/video':json={id:'video',kind:'video',name:'测试.mp4',duration:2};break;
            case '/api/uploads/video/face-check':
              json=checked++===0?{status:'ok',samples:6,clear:6,overlays:2}:{status:'review',samples:6,clear:2,multiple:4};
              break;
          }
          return route.fulfill({json});
        }
        if(process.env.STUDIO_URL)return route.continue();
        if(url.pathname==='/')return route.fulfill({path:path.join(staticDir,'studio.html')});
        if(url.pathname.startsWith('/static/'))return route.fulfill({path:path.join(staticDir,url.pathname.slice(8))});
        return route.fulfill({json:{}});
      });
      await page.goto(base+'/#avatars',{waitUntil:'domcontentloaded'});
      for(const expected of ['已忽略画面中的小头像','建议裁剪到一人出镜']){
        await page.locator('[data-action="edit-avatar"]:visible').first().click();
        await page.locator('#asset-face-check').filter({hasText:expected}).waitFor();
        await page.locator('#cancel-asset').click();
      }
      for(const [id,message,raw] of [['fallback','已保留对口型成片',false],['legacy','下载修复前视频',true],
          ['tracked','已忽略小头像',true],['partial','3 帧无法确定主讲人',true]]){
        await page.goto(base+'/#projects');
        await page.locator('[data-action="open-job"][data-id="'+id+'"]:visible').first().click();
        await page.locator('#result').filter({hasText:message}).waitFor();
        assert.equal(await page.locator('#result a[href*="unrestored.mp4"]').count(),Number(raw));
        assert.equal(await page.locator('#result a[href*="/result.mp4"]').count(),Number(id!=='legacy'));
      }
      assert.deepEqual(errors,[]);
      console.log(width,'passed avatar sampling, ambiguity, fallback, recovered download, tracked/partial results');
      await context.close();
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
