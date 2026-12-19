// Serve static files or exercise deployed assets. All draft data stays in this context.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const base=process.env.STUDIO_URL||'http://127.0.0.1';
const root=process.env.STUDIO_STATIC||path.resolve(__dirname,'../backend/static');
const exact='字'.repeat(14)+'AI 2🚀！';
const long=exact+'吗';
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,
    ...(base.startsWith('https:')&&process.env.TEST_PROXY?{proxy:{server:process.env.TEST_PROXY}}:{})});
  try{
    for(const width of [1440,390]){
      const context=await browser.newContext({viewport:{width,height:950},permissions:['clipboard-read','clipboard-write']});
      const page=await context.newPage();
      page.setDefaultTimeout(14000);
      const errors=[],edits=[];
      page.on('pageerror',e=>errors.push(e.message));
      const rows=['script','article'].map(id=>({id,revision:1,status:'completed',title:long,titles:['短标题',exact,long],
        script:'原文要保留，哪怕标题需要精简。',request:{mode:'topic',content_kind:id==='script'?'spoken':'article'},
        created_at:'2026-01-02',updated_at:'2026-01-02'}));
      await context.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url()),p=url.pathname;
        if(url.origin!==new URL(base).origin)return route.abort();
        if(!p.startsWith('/api/')){
          if(req.method()!=='GET')return route.abort();
          if(process.env.STUDIO_URL)return route.continue();
          if(p==='/')return route.fulfill({path:path.join(root,'studio.html')});
          if(p.startsWith('/static/'))return route.fulfill({path:path.join(root,p.slice(8))});
          return route.abort();
        }
        let json=[];
        if(p==='/api/scripts/capabilities')json={version:4,title_limit:20,articles:true,configured:true,models:[]};
        if(p==='/api/model-settings')json={revision:1,selected:{}};
        if(p==='/api/remixes/config')json={models:[]};
        if(p==='/api/scripts')json=[rows[url.searchParams.get('kind')==='article'?1:0]];
        const row=rows.find(x=>p==='/api/scripts/'+x.id);
        if(row){
          if(req.method()==='PUT'){
            const edit=req.postDataJSON();
            edits.push(edit);
            Object.assign(row,edit,{revision:row.revision+1});
          }
          json=row;
        }
        return route.fulfill({json});
      });
      await page.goto(base+'/#scripts',{waitUntil:'domcontentloaded'});
      for(const row of rows){
        if(row.id==='article')await page.goto(base+'/#articles');
        const ui=id=>page.locator('#'+row.id+'-'+id);
        await ui('title').waitFor();
        assert.equal(await ui('title').inputValue(),long);
        assert.match(await ui('title-count').textContent(),/超出 1 字.*21 \/ 20/);
        assert(await ui('download').isDisabled());
        assert.equal(await ui('copy').isDisabled(),row.id==='article');
        await ui('title').fill('A'+long);
        assert.equal(await ui('title').inputValue(),'A'+long);
        assert(await ui('save').isDisabled());
        assert.equal(await ui('title').getAttribute('aria-invalid'),'true');
        await ui('title').fill(' '+exact+' ');
        assert.equal(await ui('title-count').textContent(),'20 / 20 字');
        assert(await ui('save').isEnabled());
        assert(await ui('download').isEnabled());
        if(row.id==='article'){
          await ui('copy').click();
          assert.equal((await page.evaluate(()=>navigator.clipboard.readText())).replace(/\r/g,''),exact+'\n\n'+row.script);
        }
        const details=ui('titles').locator('..');
        if(!await details.evaluate(el=>el.open))await details.locator('summary').click();
        assert(await ui('titles').locator('button').last().isDisabled());
        await ui('titles').locator('button').first().click();
        assert.equal(await ui('title').inputValue(),'短标题');
        assert.equal(await ui('body').inputValue(),row.script);
        await ui('save').click();
        await ui('save-state').filter({hasText:'已保存'}).waitFor();
      }
      assert.deepEqual(edits.map(x=>x.title),['短标题','短标题']);
      assert.deepEqual(errors,[]);
      await context.close();
      console.log(width,'legacy, 20/21, mixed text, copy, alternates and save passed');
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
