'use strict';
let openArticleAsSpoken;
for (const route of ['scripts', 'articles']) initializeWritingPage(route);

function initializeWritingPage(route) {
  const article = route === 'articles';
  const medium = article ? '公众号文章' : '口播文案';
  const draftName = article ? '文章' : '口播稿';
  const prefix = article ? 'article' : 'script';
  const storage = 'ip-agent.' + prefix;
  const sizeField = article ? 'article_length' : 'duration';
  const ui = id => document.getElementById(prefix + '-' + id);
  if (!ui('form')) return;
  const names = {queued:'等待生成',running:'正在生成',choosing:'待选题',completed:'已保存',failed:'生成失败',cancelled:'已停止'};
  const promptFields = article ? [] : ['prompt-a','prompt-b','prompt-c'];
  const profileFields = {ip_name:'ip-name', industry:'industry', strengths:'strengths', bio:'bio'};
  const letters = ['A','B','C'];
  const sourceNames={news:'相关新闻',aihot:'AIHOT',x:'X',youtube:'YouTube',hn:'Hacker News'};
  const sourceInputs=Array.from(ui('trend-options').querySelectorAll('input'));
  const chosenSources=()=>sourceInputs.filter(input=>input.checked).map(input=>input.value);
  const trendEnabled=settings=>settings.trend_mode??!!settings.topic_sources?.length;
  function profileSignature(settings){
    const normalized={...settings,topic_sources:settings.topic_sources||[],trend_mode:trendEnabled(settings)};
    return JSON.stringify(normalized,Object.keys(normalized).sort());
  }
  const profilePrefix='ip-agent.script-profile.v1:';
  const roundPrefix=storage+'-round.v1:';
  const savedProfiles=new Map();
  let profileLink=null, profileBusy=false;
  let caps=null, rows=[], selected=null, task=null, loading=false, submitting=false, saving=null, dirty=false, historyKey='', connectBusy=false, newDraft=false, selectionEpoch=0, initializing=true;
  const active = row => row && ['queued','running'].includes(row.status);
  function error(message=''){ui('error').textContent=message;ui('error').hidden=!message;}
  function currentForm(){
    return {...values(false),topic_sources:chosenSources(),trend_mode:ui('trend-mode').checked,
      variant_prompts:promptFields.map(id=>ui(id).value.trim()),_profile:profileLink};
  }
  function remember(){try{localStorage.setItem(storage+'-form',JSON.stringify(currentForm()));localStorage.setItem(storage+'-selected',selected||'');}catch{}}
  function values(withId=true){
    const result={mode:ui('mode').value,topic:ui('topic').value.trim(),audience:ui('audience').value.trim(),[sizeField]:Number(ui(article?'length':'duration').value),structure:ui('structure').value,reference:ui('reference').value.trim(),context:ui('context').value.trim(),model:ui('model').value};
    result.prefix_prompt=ui('prefix').value.trim();
    if(!article&&result.mode==='article_to_spoken'&&caps?.article_perspective){
      result.experience=ui('experience').value.trim();
    }
    for(const [key,id] of Object.entries(profileFields))result[key]=ui(id).value.trim();
    const planning=result.mode==='profile';
    if(planning&&ui('trend-mode').checked){
      result.trend_mode=true;
      const sources=chosenSources();
      if(sources.length)result.topic_sources=sources;
    }
    if(planning)result.mode='plan';
    if(article)result.content_kind='article';
    result.variant_count=article||planning?1:3;
    result.variant_prompts=planning?[]:promptFields.map(id=>ui(id).value.trim());
    if(withId&&caps?.word_check)result.word_check=window.studioWordCheck.settings(caps);
    if(withId)result.request_id=crypto.randomUUID().replace(/-/g,'');
    return result;
  }
  const blankForm={mode:'plan',topic:'',audience:'',[sizeField]:article?1500:60,structure:'insight',reference:'',context:'',
    model:ui('model').value,ip_name:'',industry:'',strengths:'',bio:'',prefix_prompt:'',variant_prompts:[]};
  function settingsForProfile(){
    const form=currentForm();
    const keys=['ip_name','industry','audience','strengths','bio','prefix_prompt','mode',sizeField,'structure','model'];
    if(!article)keys.push('variant_prompts');
    if(form.topic_sources.length)keys.push('topic_sources');
    keys.push('trend_mode');
    return Object.fromEntries(keys.map(key=>[key,form[key]]));
  }
  function writingSettings(record) {
    const {article_writing, ...spoken} = record;
    if (!article) return spoken;
    const {ip_name, industry, audience, strengths, bio, model, topic_sources, trend_mode} = spoken;
    const preferences = article_writing ? {topic_sources:[], ...article_writing} : {topic_sources, trend_mode};
    return {ip_name, industry, audience, strengths, bio, model, mode:'plan', article_length:1500,
      structure:'insight', prefix_prompt:'', ...preferences};
  }
  function profilePayload(current, previous) {
    if (!article) return previous?.article_writing ? {...current, article_writing:previous.article_writing} : current;
    const {ip_name, industry, audience, strengths, bio, ...preferences} = current;
    const spoken = previous || {mode:'plan', duration:60, structure:'insight', prefix_prompt:'',
      model:current.model, variant_prompts:['','','']};
    return {...spoken, ip_name, industry, audience, strengths, bio,
      article_writing:{...preferences,topic_sources:preferences.topic_sources||[]}};
  }
  function profileMessage(text,problem=false){
    ui('profile-status').textContent=text;
    ui('profile-status').toggleAttribute('data-error',problem);
  }
  function showProfileState(){
    const storage=caps?.profile_storage==='workspace'?'当前桌面工作区':'当前浏览器';
    const record=savedProfiles.get(profileLink?.key);
    if(record&&record.revision!==profileLink.revision){
      profileMessage('另一窗口已更新这份档案。重新选择可载入最新版，改名可另存。',true);
    }else if(record){
      const changed=profileSignature(writingSettings(record.settings))!==profileSignature(settingsForProfile());
      profileMessage(changed?'资料或常用设置已修改，点击「保存此 IP」更新。':'已载入「'+record.settings.ip_name+'」。档案保存在'+storage+'。');
    }else{
      profileMessage('档案和常用生成设置保存在'+storage+'。');
    }
  }
  async function loadProfiles(){
    if(caps?.profile_storage==='workspace'){
      const rows=await api('/api/desktop-script-profiles');
      savedProfiles.clear();
      for(const row of rows)savedProfiles.set(row.key,row);
    }else{
      savedProfiles.clear();
      for(let i=0;i<localStorage.length;i++){
        const storageKey=localStorage.key(i);
        if(!storageKey?.startsWith(profilePrefix))continue;
        let record;
        try{record=JSON.parse(localStorage.getItem(storageKey));}catch{continue;}
        if(record?.settings?.ip_name&&record.revision)savedProfiles.set(storageKey.slice(profilePrefix.length),record);
      }
    }
    const options=[new Option('未归档 IP','')];
    const records=[...savedProfiles].sort(([,a],[,b])=>a.settings.ip_name.localeCompare(b.settings.ip_name,'zh-CN'));
    for(const [key,record] of records)options.push(new Option(record.settings.ip_name,key));
    ui('profile-select').replaceChildren(...options);
    ui('profile-select').value=profileLink?.key||'';
  }
  function stashRound(){
    try{sessionStorage.setItem(roundPrefix+(profileLink?.key||''),JSON.stringify(currentForm()));}catch{}
  }
  async function storeProfile(){
    if(profileBusy||submitting)return;
    const settings=settingsForProfile();
    if(!settings.ip_name){ui('ip-name').focus();profileMessage('先填写 IP 名称，再保存档案。',true);return;}
    const key=settings.ip_name.normalize('NFKC').toLocaleLowerCase();
    const previous=profileLink;
    const epoch=selectionEpoch;
    function write(){
      const existing=JSON.parse(localStorage.getItem(profilePrefix+key));
      if(existing){
        if(previous?.key!==key){
          if(profileSignature(writingSettings(existing.settings))===profileSignature(settings))return {key,revision:existing.revision};
          throw new Error('已有同名 IP。请选择已有档案后修改，或换个名称另存。');
        }
        if(existing.revision!==previous.revision)throw new Error('另一窗口已更新档案，请重新选择该 IP 后再保存，或改名另存。');
      }
      const revision=crypto.randomUUID();
      localStorage.setItem(profilePrefix+key,JSON.stringify({revision,settings:profilePayload(settings,existing?.settings)}));
      return {key,revision};
    }
    profileBusy=true;controls();
    try{
      let link;
      if(caps?.profile_storage==='workspace'){
        const record=await send('/api/desktop-script-profiles',{settings:profilePayload(settings,savedProfiles.get(key)?.settings),expected_revision:previous?.key===key?previous.revision:null});
        link={key:record.key,revision:record.revision};
      }else{
        link=navigator.locks?await navigator.locks.request(profilePrefix+key,write):write();
      }
      if(epoch!==selectionEpoch){await loadProfiles();return;}
      profileLink=link;
      if(!previous){try{sessionStorage.removeItem(roundPrefix);}catch{}}
      await loadProfiles();remember();stashRound();
      profileMessage('已保存「'+settings.ip_name+'」的资料和常用生成设置。');
    }catch(e){profileMessage(e.name==='Error'?e.message:'保存失败，请检查当前浏览器的存储空间与权限。',true);}
    finally{profileBusy=false;controls();}
  }
  async function switchProfile(key,fresh=false){
    if(submitting||profileBusy)return;
    const fields=Array.from(ui('form').elements).filter(el=>['INPUT','TEXTAREA','SELECT'].includes(el.tagName)&&!el.disabled);
    for(const el of fields)el.disabled=true;
    let switched=false;
    ++selectionEpoch;submitting=true;controls();
    try{
      await save();stashRound();await loadProfiles();
      const record=savedProfiles.get(key);
      if(key&&!record)throw new Error('该档案已不存在，请重新选择。');
      const link=record?{key,revision:record.revision}:null;
      let draft;
      try{draft=JSON.parse(sessionStorage.getItem(roundPrefix+key));}catch{}
      if(fresh||!draft||draft._profile?.revision!==link?.revision)draft=null;
      selected=null;task=null;dirty=false;newDraft=true;
      const defaults={...blankForm,model:caps?.default_model||blankForm.model};
      fill({...defaults,...(record?writingSettings(record.settings):{}),...draft,_profile:link});
      drawHistory();drawTask();error();switched=true;
    }catch(e){ui('profile-select').value=profileLink?.key||'';profileMessage(e.message,true);}
    finally{
      for(const el of fields)el.disabled=false;
      submitting=false;controls();
      if(switched&&fresh)ui('ip-name').focus();
    }
  }
  function fill(request){
    if(!article)ui('undo-import').hidden=true;
    ui('trend-mode').checked=trendEnabled(request);
    for(const input of sourceInputs)input.checked=!!request.topic_sources?.includes(input.value);
    profileLink=savedProfiles.has(request._profile?.key)?request._profile:null;
    ui('profile-select').value=profileLink?.key||'';
    if(!caps&&request.model&&![...ui('model').options].some(option=>option.value===request.model)){
      ui('model').add(new Option(request.model,request.model));
    }
    if(request[sizeField]!==undefined)ui(article?'length':'duration').value=request[sizeField];
    for(const name of ['mode','topic','audience','structure','reference','context','model'])if(request[name]!==undefined)ui(name).value=request[name];
    if(!ui('model').value&&caps)ui('model').value=caps.default_model;
    for(const [key,id] of Object.entries(profileFields))ui(id).value=request[key]||'';
    if(request.mode==='plan')ui('mode').value='profile';
    if(request.mode==='topic'&&request.ip_name===undefined&&request.variant_count!==3)ui('mode').value='profile';
    ui('prefix').value=request.prefix_prompt||'';
    if(!article)ui('experience').value=request.experience||'';
    promptFields.forEach((id,index)=>{ui(id).value=request.variant_prompts?.[index]||'';});
    if(!article)ui('prompt-options').open=!!request.variant_prompts?.some(Boolean);
    if(!('_profile' in request)){
      const settings=settingsForProfile();
      const key=settings.ip_name.normalize('NFKC').toLocaleLowerCase();
      const match=savedProfiles.get(key);
      if(match&&profileSignature(writingSettings(match.settings))===profileSignature(settings))profileLink={key,revision:match.revision};
      ui('profile-select').value=profileLink?.key||'';
    }
    modeChanged();
  }
  const referencePlaceholder=ui('reference').placeholder;
  const emptyHint=ui('empty').querySelector('p').textContent;
  const adapting=()=>!article&&ui('mode').value==='article_to_spoken';
  const routes=['反差开场','场景切入','观点追问'];
  const flowRoutes=['标题直入','原文首句','主线追问'];
  const flowHints=['从原题提炼第一句','跳过署名，保留导语里的亮点','顺着原文提出的问题往下讲'];
  const roundupRoutes=['直接盘点','场景切入','认知反差'];
  const normalHints=['先说意外结果，再讲清原因','带入具体任务，讲清怎么用','追问适用条件，给出判断'];
  function roundupCount(text){
    if(!caps?.roundup_heading)return 0;
    const heading=new RegExp(caps.roundup_heading,'u');
    const matches=text.split(/\r\n?|\n/).map(line=>heading.exec(line)).filter(Boolean);
    const named=matches.filter(m=>m[1]&&m[1]!=='第');
    const list=named.length?named:matches;
    if(list.length<2||list.length>99)return 0;
    const digits='零一二三四五六七八九';
    function chinese(n){
      const tens=Math.floor(n/10);
      return n<10?digits[n]:(tens>1?digits[tens]:'')+'十'+(n%10?digits[n%10]:'');
    }
    return list.every((m,i)=>Number(m[2])===i+1||m[2]===chinese(i+1))?list.length:0;
  }
  function spokenRate(){return caps?.spoken_rate||400;}
  function spokenLength(){
    const seconds=Number(ui('duration').value);
    const target=Math.round(seconds*spokenRate()/60);
    return caps?.spoken_lengths?.[seconds]||(seconds===330?{target,min:2000,max:3000}:{target});
  }
  function showPace(){
    const {target,min,max}=spokenLength();
    const long=ui('duration').value==='330';
    const goal=long?'每篇 '+min+'–'+max+' 字':'每篇约 '+target+' 字';
    const hint=(long?'目标约 '+target+' 字。':'')+'按每分钟 '+spokenRate()+' 字估算，'
      +(long?max+' 字约 '+spokenTime(max)+'。':'含开场和结尾。');
    if(ui('target').textContent!==goal)ui('target').textContent=goal;
    if(ui('rate').textContent!==hint)ui('rate').textContent=hint;
  }
  function spokenTime(count){
    const seconds=count?Math.max(1,Math.round(count*60/spokenRate())):0;
    const minutes=Math.floor(seconds/60);
    return minutes?minutes+' 分钟'+(seconds%60?' '+seconds%60+' 秒':''):seconds+' 秒';
  }
  function spokenStats(text){
    const count=Array.from(text.replace(/\s/g,'')).length;
    return count+' 字 · 预计口播 '+spokenTime(count);
  }
  function showRoutes(text){
    const marker=caps?.comment_heading&&new RegExp(caps.comment_heading,'m').exec(text);
    const source=marker?.index?text.slice(0,marker.index).trimEnd():text;
    const count=roundupCount(source);
    const flow=caps?.article_flow&&!count;
    const names=count?roundupRoutes:flow?flowRoutes:routes;
    const hints=count?['报出 '+count+' 项，预告最有看点的一项','从具体场景讲到实际用途','从日常用法讲到意想不到的用法']:flow?flowHints:normalHints;
    Array.from(ui('adapt').children).forEach((item,i)=>{
      item.querySelector('strong').textContent=letters[i]+' · '+names[i];
      item.querySelector('span').textContent=hints[i];
    });
    const short=count*20>spokenLength().target;
    const ignored=marker?.index?'已排除文末留言。':'';
    ui('roundup').hidden=!count&&!flow;
    ui('roundup').textContent=count?'已识别 '+count+' 项，三稿都按原文顺序讲全。'+(short?'当前时长较紧，建议延长时长或精简原文。':'')+ignored
      :flow?'三稿均按原文顺序讲述，受众设置只影响表达。'+(caps?.spoken_sources?'引用数据时优先交代原文出处和统计范围。':'')+ignored:'';
  }
  let previousArticleForm=null,transferring=false;
  if(!article)ui('reference').addEventListener('invalid',()=>{ui('extra').open=true;});
  if(!article)ui('mode').addEventListener('input',()=>{
    if(adapting())ui('structure').value='tech';
  });
  function modeChanged(){
    const mode=ui('mode').value;
    ui('sources').hidden=mode!=='profile';
    const trending=ui('trend-mode').checked;
    ui('trend-options').hidden=!trending;
    ui('trend-hint').textContent=trending?'用本轮方向在 Google 新闻检索近 7 天的报道，找不到匹配时再按行业检索。':'常规选题，只根据 IP 资料和本轮方向策划。';
    if(!article)ui('prompt-options').hidden=mode==='profile';
    ui('topic-label').textContent={profile:'本次选题方向（选填）',topic:article?'文章主题':'这次要讲的主题',rewrite:'改写方向（选填）',article_to_spoken:'口播侧重点（选填）'}[mode];
    ui('topic').placeholder=mode==='profile'?'可缩小范围，例如：第一次去迪拜注册公司':'例如：第一次注册公司怎么选地址？';
    const news=ui('structure').value==='news_analysis';
    if(news)ui('topic').placeholder=mode==='profile'?'例如：本周 AI 编程工具有哪些值得关注的变化？':'例如：这次变化会怎么影响使用这款工具的人？';
    ui('reference').placeholder=news?'粘贴新闻原文或摘要，可附媒体名称、发布日期和原文链接。':referencePlaceholder;
    ui('topic').required=mode==='topic';
    const hasBrief=[...Object.values(profileFields),'audience','topic'].some(id=>ui(id).value.trim());
    ui('topic').setCustomValidity(mode==='profile'&&!hasBrief?'请填写上方任一项 IP 资料，或在这里输入选题方向。':'');
    if(mode==='profile'&&trending&&!ui('topic').value.trim()&&!ui('industry').value.trim()){
      ui('topic').setCustomValidity('请填写本次选题方向或行业，用于搜索本周热点。');
    }
    ui('reference').required=mode==='rewrite';
    ui('reference-label').textContent=(article?'参考文章':'参考文案')+(mode==='rewrite'?'（必填）':'（选填）');
    if(!article){
      const convert=adapting(),source=ui('reference'),text=source.value.trim();
      const limit=convert?30000:12000;
      const length=Array.from(text).length;
      source.required=convert||mode==='rewrite';
      // Validate the whole paste instead of silently clipping the end of a long article.
      source.removeAttribute('maxlength');
      const linkOnly=convert&&/^https?:\/\/\S+$/i.test(text);
      const issue=length>limit?'正文超过 '+limit+' 字，请精简后再生成。':linkOnly?'请粘贴公众号正文，不能只填链接。':convert&&!text?'请粘贴公众号文章正文。':'';
      source.setCustomValidity(issue);
      source.rows=convert?7:3;
      ui('adapt').hidden=!convert;
      ui('experience-field').hidden=!convert||!caps?.article_perspective;
      if(convert)showRoutes(issue?'':text);
      else ui('roundup').hidden=true;
      ui('extra').classList.toggle('adapting',convert);
      ui('extra-label').textContent=convert?'公众号原文与补充信息':'参考文案与补充信息';
      ui('reference-meta').hidden=!convert&&length<=limit;
      ui('reference-count').textContent=issue&&text?issue:length.toLocaleString('zh-CN')+' / '+limit.toLocaleString('zh-CN')+' 字';
      ui('reference-count').toggleAttribute('data-error',!!issue&&!!text);
      ui('empty').querySelector('p').textContent=convert?'粘贴公众号正文，一次生成三篇可直接配音的口播稿。每篇都有三个开场可选。':mode==='profile'?emptyHint:'生成三篇口播稿后，可以在这里对比、编辑和配音。';
      if(convert){
        ui('topic').placeholder='例如，保留原标题的悬念，把第二段的例子讲细一点。';
        ui('reference-label').textContent='公众号正文（必填）';
        source.placeholder='建议第一行放标题，下一行起粘贴正文。保留重要数字、出处和限制条件。';
      }
    }
    if(mode==='rewrite'||adapting()||!ui('reference').validity.valid)ui('extra').open=true;
    controls();showProfileState();remember();
  }
  const checkWords=window.studioWordCheck?.bind(route,ui,values,()=>task,draftLabel,()=>caps);
  const titleLimit=()=>caps?.title_limit||20;
  const titleLength=text=>Array.from(text.trim()).length;
  function checkTitle(){
    const input=ui('title'),counter=ui('title-count');
    const size=titleLength(input.value),limit=titleLimit();
    const problem=size>limit?'超出 '+(size-limit)+' 字':!size&&task?.status==='completed'?'请填写标题':'';
    input.setCustomValidity(problem);
    input.setAttribute('aria-invalid',String(!!problem));
    counter.textContent=(problem?problem+' · ':'')+size+' / '+limit+' 字';
    counter.classList.toggle('over-limit',!!problem);
    return !!problem;
  }
  function controls(){
    checkWords?.();
    ui('profile-select').disabled=profileBusy||submitting||initializing;
    ui('profile-save').disabled=profileBusy||submitting||initializing||!caps;
    ui('profile-new').disabled=profileBusy||submitting||initializing;
    ui('generate').disabled=submitting||initializing||!caps;
    ui('connect').disabled=connectBusy||initializing||!caps;
    ui('generate').textContent=submitting?'正在提交…':ui('mode').value==='profile'?'生成 10 个选题':article?'生成文章':adapting()?'转成三篇口播稿':'生成三篇口播稿';
    ui('again').textContent=ui('mode').value==='profile'?'再出 10 个选题':article?'再写一篇':'再生成三篇';
    if(!article)ui('prompt-options').hidden=ui('mode').value==='profile';
    if(task?.ideas)pickControls();
    const invalidTitle=checkTitle();
    ui('save').disabled=!dirty||!!saving||invalidTitle;
    ui('download').disabled=!!saving||invalidTitle;
    if(article)ui('copy').disabled=invalidTitle;
    if(article)ui('to-spoken').disabled=!!saving||submitting||transferring;
    else{
      ui('use').disabled=!!saving;
      const opening=ui('body').value.split('\n\n')[0];
      for(const button of ui('hooks').querySelectorAll('button')){
        button.setAttribute('aria-pressed',String(button.textContent===opening));
        button.disabled=!!saving||submitting;
      }
    }
    ui('again').disabled=submitting||initializing||!caps;
    for(const button of ui('candidates').querySelectorAll('button'))button.disabled=!!saving||submitting||button.getAttribute('aria-pressed')==='true';
    const text=ui('body').value;
    if(article){
      ui('count').textContent=text.replace(/\s/g,'').length+' 字';
    }else{
      showPace();
      const stats=spokenStats(text);
      ui('count').textContent=stats;
      const preview=ui('candidates').querySelector('.chosen .script-card-pace');
      if(preview)preview.textContent=stats;
    }
    ui('save-state').textContent=saving?'正在保存…':dirty?'有未保存的修改':task?.status==='completed'?'已保存到本机':'';
  }
  function put(row){rows=[row,...rows.filter(x=>x.id!==row.id)].sort((a,b)=>b.created_at.localeCompare(a.created_at));drawHistory();}
  function drawHistory(){
    ui('history-count').textContent=rows.length;
    const key=JSON.stringify([selected,rows.map(x=>[x.id,x.title,x.status])]);if(key===historyKey)return;historyKey=key;
    ui('history').innerHTML=rows.length?rows.map(row=>`<button type="button" class="${row.id===selected?'active':''}" data-script-id="${row.id}" ${row.id===selected?'aria-current="true"':''}><strong>${esc(row.title)}</strong><small>${esc(names[row.status]||row.status)} · ${esc(stamp(row.created_at))}</small></button>`).join(''):'<p class="script-hint">每次生成都会保存一份新稿，可以随时回来修改。</p>';
  }
  function list(target,items){const ul=document.createElement('ul');for(const text of items||[]){const li=document.createElement('li');li.textContent=text;ul.append(li);}target.replaceChildren(ul);}
  const pickedIndices=()=>Array.from(ui('ideas').querySelectorAll('input:checked:not([data-written])'),box=>Number(box.value));
  function pickControls(){
    const count=pickedIndices().length;
    const written=task.drafts?.length||0;
    const busy=active(task)||submitting||!!saving;
    for(const box of ui('ideas').querySelectorAll('input'))box.disabled=busy||box.hasAttribute('data-written');
    ui('pick-count').textContent='已勾选 '+count+' 个 · 已写 '+written+' / '+task.ideas.length+' 篇';
    ui('write').disabled=busy||!count;
    ui('pick-all').disabled=busy||written===task.ideas.length;
    ui('pick-all').textContent=count&&count+written===task.ideas.length?'清空勾选':'全选未成稿选题';
    ui('write').textContent=count?'生成选中的 '+count+' 篇'+draftName:'生成所选'+draftName;
  }
  function drawIdeas(){
    ui('picker').hidden=!task.ideas;
    if(!task.ideas)return;
    const written=new Set((task.drafts||[]).map(draft=>draft.idea_index));
    let picks=task.error?task.write_indices||[]:[];
    try{const saved=localStorage.getItem(storage+'-picks.'+task.id);if(saved)picks=JSON.parse(saved);}catch{}
    if(active(task))picks=task.write_indices||picks;
    const items=task.ideas.map((idea,index)=>{
      const label=document.createElement('label'),box=document.createElement('input');
      box.type='checkbox';box.value=String(index);
      if(written.has(index))box.dataset.written='true';
      box.checked=!written.has(index)&&Array.isArray(picks)&&picks.includes(index);
      const text=document.createElement('span'),title=document.createElement('strong'),angle=document.createElement('small');
      title.textContent=(index+1)+'. '+idea.topic;
      angle.textContent=idea.angle;
      text.append(title,angle);
      if(idea.source){
        const source=idea.source;
        const note=document.createElement('small');
        note.className='script-idea-source';
        const date=new Date(source.date).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'});
        note.append((sourceNames[source.platform]||'来源')+' · '+source.outlet+' · '+date+(source.platform==='hn'?' 分享 · ':' 发布 · '));
        for(const [url,caption] of [[source.url,source.title],[source.canonical,source.platform==='aihot'?'AIHOT 阅读页':'社区讨论']]){
          if(!/^https?:\/\//i.test(url||''))continue;
          const link=document.createElement('a');
          link.href=url;link.textContent=caption;link.target='_blank';link.rel='noopener noreferrer';
          note.append(link,' ');
        }
        text.append(note);
      }else if(task.request?.trend_mode){
        const note=document.createElement('small');note.textContent='常规选题';text.append(note);
      }
      label.append(box,text);
      if(written.has(index)){const done=document.createElement('small');done.textContent='已成稿';label.append(done);}
      return label;
    });
    ui('ideas').replaceChildren(...items);
    ui('pick-message').textContent=task.error||task.trend_notice||'';
    ui('pick-message').hidden=!ui('pick-message').textContent;
  }
  function draftLabel(index){
    return task.ideas?'第 '+(task.drafts[index].idea_index+1)+' 题':letters[index]+' 稿';
  }
  function drawComparison(){
    const drafts=task.drafts||[];
    ui('comparison').hidden=!drafts.length;
    ui('candidates').replaceChildren();
    if(!drafts.length)return;
    drafts.forEach((draft,index)=>{
      const chosen=index===task.selected_index;
      const card=document.createElement('article');
      card.className='script-candidate'+(chosen?' chosen':'');
      const button=document.createElement('button');
      button.type='button';
      button.dataset.index=String(index);
      button.textContent=(chosen?'已选 ':'选用 ')+draftLabel(index);
      button.setAttribute('aria-pressed',String(chosen));
      const title=document.createElement('h3');
      title.textContent=draft.title;
      const body=document.createElement('div');
      body.className='script-candidate-body';
      body.tabIndex=0;
      body.setAttribute('role','region');
      body.setAttribute('aria-label',draftLabel(index)+'全文');
      body.textContent=draft.script;
      const header=document.createElement('div');
      header.className='script-card-heading';
      const label=document.createElement('span');
      label.textContent=task.request.mode==='article_to_spoken'?letters[index]+' · '+(task.roundup_count?roundupRoutes:task.article_flow?flowRoutes:routes)[index]:task.ideas?draftName:(draft.topic?'选题 ':draftName+' ')+letters[index];
      header.append(label,button);
      card.append(header);
      if(draft.topic){
        const topic=document.createElement('p');
        topic.className='script-card-topic';
        topic.textContent=draft.topic;
        card.append(topic);
      }
      card.append(title);
      if(!article){
        const stats=document.createElement('div');
        stats.className='script-card-pace';
        stats.textContent=spokenStats(draft.script);
        card.append(stats);
      }
      card.append(body);
      ui('candidates').append(card);
    });
    ui('editor-heading').textContent='编辑 '+draftLabel(task.selected_index);
  }
  function drawTitles(titles){
    const target=ui('titles');
    target.replaceChildren();
    for(const title of titles||[]){
      const option=document.createElement('button'),size=titleLength(title);
      option.type='button';option.className='script-title-option';
      const caption=document.createElement('span'),count=document.createElement('small');
      caption.textContent=title;
      count.textContent=size+' 字'+(size>titleLimit()?' · 超长':'');
      option.append(caption,count);
      option.disabled=!size||size>titleLimit()||/[\r\n]/.test(title.trim());
      option.onclick=()=>{
        if(saving||submitting)return;
        const input=ui('title');
        input.value=title.trim();
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.focus();
      };
      target.append(option);
    }
  }
  function drawOpenings(row){
    const target=ui('hooks');
    const convert=!article&&row.request.mode==='article_to_spoken';
    if(!article){
      ui('variants-summary').textContent=convert?'点击切换开场 · 不额外计费':'其他标题与开场';
      ui('variants-summary').parentElement.open=convert;
    }
    if(!convert){list(target,row.hooks);return;}
    target.replaceChildren();
    for(const hook of row.hooks){
      const button=document.createElement('button');
      button.type='button';button.className='script-opening';
      button.textContent=hook;
      button.setAttribute('aria-label','换用开场 '+hook);
      button.onclick=()=>{
        if(task?.id!==row.id||saving||submitting)return;
        const area=ui('body'),text=area.value;
        const current=row.hooks.find(line=>text.startsWith(line+'\n\n'));
        if(!current){
          toast('首段已手动修改，保留现有内容。可以选中下方开场文字复制。');
          return;
        }
        if(current===hook)return;
        const next=hook+text.slice(current.length);
        if(next.length>area.maxLength){toast('正文超过字数上限，请先精简。');return;}
        area.value=next;area.dispatchEvent(new Event('input',{bubbles:true}));
        area.scrollTop=0;area.focus({preventScroll:true});area.scrollIntoView({block:'center'});
      };
      target.append(button);
    }
  }
  function drawTask(load=false){
    ui('empty').hidden=!!task;ui('result').hidden=!task;if(!task){controls();return;}
    drawIdeas();
    ui('progress').hidden=!active(task);ui('failure').hidden=!['failed','cancelled'].includes(task.status);ui('document').hidden=task.status!=='completed';
    const pending=(task.write_indices||[]).filter(i=>!task.drafts?.some(d=>d.idea_index===i));
    ui('progress-label').textContent=task.status==='queued'?'已加入生成队列':task.ideas&&pending.length?'正在写第 '+(pending[0]+1)+' 题的'+draftName:task.request.mode==='plan'?'正在策划 10 个选题':'正在撰写'+draftName;
    ui('failure-message').textContent=task.error||'这次没有完成，请重新生成。';
    if(load&&task.status==='completed'){
      drawComparison();
      ui('title').value=task.title;ui('body').value=task.script;dirty=false;
      drawTitles(task.titles);drawOpenings(task);
      ui('notes').replaceChildren();for(const note of task.notes||[]){const p=document.createElement('p');p.textContent=note;ui('notes').append(p);}ui('notes-wrap').hidden=!task.notes?.length;
      const modelId=task.draft_model||task.request.model;
      const model=caps?.models.find(m=>m.id===modelId)?.name||modelId;
      const cost=typeof task.usage?.cost==='number'?` · 本次 API 用量 $${task.usage.cost.toFixed(5)}`:'';
      const detail=task.perspective;
      const repairs=task.usage?.repair_calls;
      const correction=repairs?' · 本轮自动修正 '+repairs+' 次':'';
      ui('result-model').textContent=model+cost+correction+(detail?' · '+detail.category+' · '+detail.source:'');
    }
    controls();
  }
  async function save(selectIndex=null){
    if(saving)return saving;if(!task||task.status!=='completed'||(!dirty&&selectIndex===null))return task;
    const id=task.id,title=ui('title').value.trim(),script=ui('body').value.trim();
    if(!title||!script)throw new Error('标题和正文不能为空。');
    const switching=selectIndex!==null&&title===task.title.trim()&&script===task.script.trim();
    if(!switching&&checkTitle()){
      ui('title').focus();
      throw new Error('标题不能超过 '+titleLimit()+' 个字，请再精简 '+(titleLength(title)-titleLimit())+' 字。');
    }
    const changes={revision:task.revision,title,script};
    if(selectIndex!==null)changes.select_index=selectIndex;
    ui('title').readOnly=ui('body').readOnly=true;
    saving=send(`/api/scripts/${id}`,changes,'PUT');controls();
    try{const row=await saving;put(row);if(selected===id){task=row;drawTask(true);}return row;}
    finally{saving=null;ui('title').readOnly=ui('body').readOnly=false;controls();}
  }
  // Keep recent complete drafts in this tab so a brief relay outage doesn't
  // interrupt reading. The history list remains authoritative for revisions.
  const historyDetails=new Map(), detailRequests=new Map();
  let openingHistory=0, warmingHistory=false, nextWarmAt=0;
  function cachedDetail(summary){
    const row=historyDetails.get(summary?.id);
    if(row&&row.revision===summary.revision&&row.updated_at===summary.updated_at&&row.status===summary.status)return row;
  }
  function readDetail(id){
    const cached=cachedDetail(rows.find(row=>row.id===id));
    if(cached)return Promise.resolve(cached);
    if(detailRequests.has(id))return detailRequests.get(id);
    const request=api('/api/scripts/'+encodeURIComponent(id)).then(row=>{
      if(row.status==='completed'){
        historyDetails.delete(id);
        historyDetails.set(id,row);
        if(historyDetails.size>16)historyDetails.delete(historyDetails.keys().next().value);
      }
      return row;
    }).finally(()=>detailRequests.delete(id));
    detailRequests.set(id,request);
    return request;
  }
  async function warmHistory(){
    if(warmingHistory||Date.now()<nextWarmAt)return;
    warmingHistory=true;
    try{
      for(const row of rows.filter(r=>r.status==='completed').slice(0,4)){
        if(state.route!==route)break;
        await readDetail(row.id);
      }
    }catch{nextWarmAt=Date.now()+30000;}
    finally{warmingHistory=false;}
  }
  async function choose(id,fromClick=false){
    if(submitting)return;
    const epoch=++selectionEpoch;
    openingHistory=epoch;
    const notice=ui('history-status');
    notice.textContent=fromClick?'正在打开文案…':'';
    try{
      await save();
      if(epoch!==selectionEpoch)return;
      const row=await readDetail(id);
      if(epoch!==selectionEpoch)return;
      if(dirty)throw new Error('当前稿件有新的修改，请保存后再打开记录。');
      if(!initializing)stashRound();
      newDraft=false;selected=id;task=row;dirty=false;
      drawHistory();fill(row.request);drawTask(true);error();
      if(fromClick){
        const target=row.status==='completed'?ui('title'):ui('results-heading');
        target.focus({preventScroll:true});
        target.scrollIntoView({block:'center'});
      }
      notice.textContent='';
    }catch(e){
      if(epoch!==selectionEpoch)return;
      notice.textContent='未能打开文案。'+e.message+' 可再次点击这条记录重试。';
      if(!fromClick)throw e;
    }finally{if(openingHistory===epoch)openingHistory=0;}
  }
  let capabilityRequest=null, retryCapabilitiesAt=0;
  function serviceProblem(outdated){
    caps=null;
    retryCapabilitiesAt=Date.now()+(outdated?30000:5000);
    const message=outdated?medium+'后台尚未更新，请按上方提示重新打开工作室。':'正在等待'+medium+'服务，连接恢复后即可生成。';
    ui('backend-notice').hidden=!outdated;
    ui('service-notice').textContent=message;
    ui('service-notice').hidden=false;
    ui('key-status').textContent=message;
    controls();
  }
  function capabilities(){
    if(!capabilityRequest){
      capabilityRequest=loadCapabilities().finally(()=>{capabilityRequest=null;controls();});
    }
    return capabilityRequest;
  }
  async function loadCapabilities(){
    try{
      const response=await api('/api/scripts/capabilities',{cache:'no-store'});
      if((response.version||1)<4||(article&&!response.articles)){serviceProblem(true);return;}
      caps=response;
      if(adapting())modeChanged();
      const previous=ui('model').value;
      ui('backend-notice').hidden=true;
      ui('service-notice').hidden=true;
      ui('model').replaceChildren(...caps.models.map(m=>new Option(m.name,m.id)));ui('model').value=caps.models.some(m=>m.id===previous)?previous:caps.default_model;
      ui('key-status').textContent=caps.message;ui('connection').open=!caps.configured;
    }catch(e){serviceProblem(e.status===404);}
  }
  async function start(){
    if(submitting)return;++selectionEpoch;submitting=true;controls();error();
    try{
      await save();if(!caps)throw new Error(medium+'后台尚未加载，请重启工作室后刷新。');if(!caps.configured){ui('connection').open=true;ui('key').focus();throw new Error('请先连接 OpenRouter，再生成文案。');}
      const input=values();
      if((adapting()||input.structure==='tech')&&!caps.article_to_spoken)throw new Error('请更新工作室后台，再使用文章转口播和科技博主解说。');
      if(input.trend_mode&&!caps.trend_search)throw new Error('请更新工作室后台，再使用实时热点辅助。');
      remember();const row=await send('/api/scripts',input);
      if(!article){previousArticleForm=null;ui('undo-import').hidden=true;}
      newDraft=false;task=row;selected=row.id;dirty=false;put(row);drawTask();remember();
      ui('results-heading').scrollIntoView({block:'start'});
    }catch(e){error(e.message);}finally{submitting=false;controls();}
  }
  ui('profile-save').onclick=storeProfile;
  ui('profile-select').onchange=event=>switchProfile(event.target.value);
  ui('profile-new').onclick=()=>switchProfile('',true);
  window.addEventListener('storage',async event=>{
    if(event.key!==null&&!event.key.startsWith(profilePrefix))return;
    try{await loadProfiles();showProfileState();}catch{profileMessage('无法读取 IP 档案。',true);}
  });
  ui('form').onsubmit=event=>{event.preventDefault();modeChanged();if(ui('form').reportValidity())start();};
  ui('ideas').onchange=()=>{
    if(!task?.ideas)return;
    try{localStorage.setItem(storage+'-picks.'+task.id,JSON.stringify(pickedIndices()));}catch{}
    pickControls();
  };
  ui('pick-all').onclick=()=>{
    const available=Array.from(ui('ideas').querySelectorAll('input:not(:disabled)'));
    const check=available.some(box=>!box.checked);
    for(const box of available)box.checked=check;
    ui('ideas').dispatchEvent(new Event('change'));
  };
  ui('write').onclick=async()=>{
    if(submitting||!task?.ideas||active(task))return;
    const indices=pickedIndices(),id=task.id;
    if(!indices.length)return;
    submitting=true;++selectionEpoch;controls();
    try{
      await save();
      const settings={...values(),mode:'plan',variant_count:1,variant_prompts:[]};
      const briefFields=['topic','ip_name','industry','audience','strengths','bio'];
      if(!briefFields.some(key=>settings[key])){
        for(const key of briefFields)settings[key]=task.request[key]||'';
      }
      const row=await send('/api/scripts/'+id+'/write',{indices,revision:task.revision,settings});
      task=row;put(row);drawTask();error();
    }catch(e){ui('pick-message').textContent=e.message;ui('pick-message').hidden=false;}
    finally{submitting=false;controls();}
  };
  ui('connection-form').onsubmit=async event=>{
    event.preventDefault();if(connectBusy)return;connectBusy=true;ui('connect').disabled=true;ui('connect-error').hidden=true;
    try{await send('/api/scripts/connection',{api_key:ui('key').value.trim()});ui('key').value='';await capabilities();toast('OpenRouter 已连接。');}
    catch(e){ui('key').value='';ui('connect-error').textContent=e.message;ui('connect-error').hidden=false;}
    finally{connectBusy=false;controls();}
  };
  ui('check-backend').onclick=async()=>{ui('check-backend').disabled=true;try{await capabilities();if(caps)await refresh();}finally{ui('check-backend').disabled=false;controls();}};
  for(const name of ['mode','topic','audience',article?'length':'duration','structure','reference','context','model','prefix','sources',...(article?[]:['experience']),...promptFields,...Object.values(profileFields)])ui(name).addEventListener('input',()=>{
    if(!task&&!newDraft){newDraft=true;++selectionEpoch;}
    modeChanged();
  });
  for(const name of ['title','body'])ui(name).oninput=()=>{
    dirty=true;controls();
    const preview=ui('candidates').querySelector(name==='title'?'.chosen h3':'.chosen .script-candidate-body');
    if(preview)preview.textContent=ui(name).value;
  };
  ui('candidates').onclick=async event=>{
    const button=event.target.closest('button[data-index]');
    if(!button||button.disabled||selected!==task?.id)return;
    try{error();await save(Number(button.dataset.index));ui('title').focus({preventScroll:true});}
    catch(e){error(e.message);toast(e.message);}
  };
  ui('history').onclick=event=>{const button=event.target.closest('[data-script-id]');if(button)choose(button.dataset.scriptId,true);};
  ui('save').onclick=()=>save().then(()=>toast(medium+'已保存。')).catch(e=>error(e.message));
  ui('copy').onclick=async()=>{try{await navigator.clipboard.writeText(article?ui('title').value.trim()+'\n\n'+ui('body').value:ui('body').value);toast(medium+'已复制。');}catch{ui('body').select();toast('请按 Ctrl+C 复制选中的文案。');}};
  ui('download').onclick=async()=>{try{await save();const link=document.createElement('a');link.href=`/api/scripts/${selected}/export`;link.download='';link.click();}catch(e){error(e.message);}};
  if(article){
    ui('to-spoken').onclick=async()=>{
      const button=ui('to-spoken');
      if(button.disabled||submitting)return;
      transferring=true;controls();
      try{
        error();
        const row=await save();
        if(!row||row.id!==selected||row.status!=='completed')throw new Error('请先打开一篇已保存的文章。');
        await openArticleAsSpoken(row);
      }catch(e){error(e.message);toast(e.message);}
      finally{transferring=false;controls();}
    };
  }else{
    openArticleAsSpoken=async row=>{
      if(submitting||profileBusy)throw new Error('请等口播页完成当前操作再带入文章。');
      const epoch=++selectionEpoch;
      await save();
      if(!caps)await capabilities();
      if(!caps?.article_to_spoken)throw new Error('文章转口播暂不可用，请检查后台连接后再试。');
      try{await loadProfiles();}catch{profileMessage('暂时无法读取 IP 档案，将使用文章资料。',true);}
      if(epoch!==selectionEpoch)throw new Error('当前口播稿已切换，请重新带入文章。');
      let previous=loaded?currentForm():null;
      if(!previous)try{previous=JSON.parse(localStorage.getItem(storage+'-form'));}catch{}
      const source=row.request||{};
      const key=(source.ip_name||'').normalize('NFKC').toLocaleLowerCase();
      const profile=savedProfiles.get(key);
      const same=previous&&(previous.ip_name||'').normalize('NFKC').toLocaleLowerCase()===key;
      const preferences=same?previous:profile?writingSettings(profile.settings):{};
      const base={...blankForm,...preferences};
      if(source.ip_name||source.industry||source.audience){
        for(const name of [...Object.keys(profileFields),'audience'])base[name]=source[name]||'';
      }
      if(!preferences.model)base.model=source.model||caps?.default_model||blankForm.model;
      if(previous)try{sessionStorage.setItem(roundPrefix+(previous._profile?.key||''),JSON.stringify(previous));}catch{}
      newDraft=true;task=null;selected=null;dirty=false;
      fill({...base,mode:'article_to_spoken',structure:'tech',topic:'',context:'',experience:'',
        reference:row.title+'\n\n'+row.script,_profile:profile?{key,revision:profile.revision}:null});
      previousArticleForm=previous;
      ui('undo-import').hidden=!previous;
      drawHistory();drawTask();error();navigate('scripts');
      toast('已带入文章，确认时长和表达方式后再生成。');
      requestAnimationFrame(()=>ui('mode').scrollIntoView({block:'center'}));
    };
    ui('undo-import').onclick=()=>{
      if(!previousArticleForm||submitting)return;
      fill(previousArticleForm);previousArticleForm=null;ui('undo-import').hidden=true;
    };
  }
  if(!article)ui('use').onclick=async()=>{try{await save();const text=ui('body').value.trim();if(!text)return;newCreation();$('script').value=text;countText();$('script').focus();toast('文案已带入创作页，选择声音和数字人即可生成视频。');}catch(e){error(e.message);}};
  ui('again').onclick=()=>ui('form').requestSubmit();ui('retry').onclick=()=>ui('form').requestSubmit();
  ui('cancel').onclick=async()=>{if(!task)return;const id=task.id;try{const row=await send(`/api/scripts/${id}/cancel`,{});put(row);if(selected===id){task=row;drawTask(true);}}catch(e){error(e.message);}};
  ui('new').onclick=async()=>{if(submitting)return;++selectionEpoch;try{await save();newDraft=true;task=null;selected=null;dirty=false;ui('topic').value='';ui('reference').value='';ui('context').value='';if(!article)ui('experience').value='';previousArticleForm=null;if(!article)ui('undo-import').hidden=true;modeChanged();drawHistory();drawTask();error();ui(adapting()?'reference':'topic').focus();}catch(e){error(e.message);}};
  let lastListError='';
  function historyRefreshError(message){
    const status=ui('history-status');
    if(!status.textContent||status.textContent===lastListError)status.textContent=message;
    lastListError=message;
  }
  async function refresh(){
    if(loading||submitting||saving||openingHistory)return;const epoch=selectionEpoch;loading=true;
    try{
      if(article&&!caps?.articles)return;
      const list=await api(article?'/api/scripts?kind=article':'/api/scripts');if(epoch!==selectionEpoch||submitting)return;
      historyRefreshError('');rows=list;drawHistory();void warmHistory();
      if(!selected&&!newDraft&&rows.length){let last='';try{last=localStorage.getItem(storage+'-selected');}catch{}await choose(rows.some(r=>r.id===last)?last:rows[0].id);return;}
      const row=rows.find(r=>r.id===selected);
      if(row&&(!task||row.updated_at!==task.updated_at||row.status!==task.status||row.revision!==task.revision)){
        const id=selected,next=await readDetail(id);if(id!==selected||epoch!==selectionEpoch||dirty||saving||(task?.id===id&&task.revision>next.revision))return;
        const load=task?.status!=='completed'||task?.revision!==next.revision;task=next;drawTask(load);
      }
    }catch(e){
      if(epoch===selectionEpoch){
        historyRefreshError('文案记录暂时无法更新。'+e.message);
        if(caps&&(e.status===503||e instanceof TypeError))serviceProblem(false);
      }
    }finally{loading=false;}
  }
  let loaded=false;
  window.addEventListener('studio-route',async event=>{
    if(event.detail!==route)return;
    try{
      let remembered=null, last=null;
      if(!loaded||!caps){
        loaded=true;
        await capabilities();
        try{await loadProfiles();showProfileState();}catch{profileMessage('无法读取 IP 档案。',true);}
        try{remembered=JSON.parse(localStorage.getItem(storage+'-form')||'null');last=localStorage.getItem(storage+'-selected');}catch{}
        if(!task&&remembered&&last==='')newDraft=true;
      }
      if(!initializing&&caps){
        try{await loadProfiles();showProfileState();}catch{profileMessage('无法读取 IP 档案。',true);}
      }
      if(article&&initializing&&!remembered&&caps){
        try{
          const spoken=JSON.parse(localStorage.getItem('ip-agent.script-form')||'null');
          const key=spoken?._profile?.key;
          const record=savedProfiles.get(key);
          if(record)remembered={...writingSettings(record.settings),_profile:{key,revision:record.revision}};
        }catch{}
      }
      await refresh();
      if(remembered&&!previousArticleForm&&(last===selected||(!last&&!selected))){
        if(remembered.mode==='topic'&&remembered.ip_name===undefined&&task?.request.variant_count!==3)remembered.mode='profile';
        fill(remembered);
      }
    }finally{initializing=false;controls();}
  });
  if(!article)window.addEventListener('studio-script-reference',async event=>{if(submitting)return;++selectionEpoch;try{await save();newDraft=true;task=null;selected=null;dirty=false;ui('experience').value='';ui('reference').value=String(event.detail?.text||'').slice(0,12000);ui('topic').value=event.detail?.title||'';ui('mode').value='rewrite';modeChanged();drawTask();drawHistory();navigate('scripts');}catch(e){error(e.message);}});
  if(!article)window.addEventListener('studio-script-topic',async event=>{if(submitting)return;++selectionEpoch;try{await save();newDraft=true;task=null;selected=null;dirty=false;if(event.detail?.fromIpLibrary){
      stashRound();fill({...blankForm,model:caps?.default_model||blankForm.model,_profile:null});
      for(const id of Object.values(profileFields))ui(id).value='';
      ui('audience').value=String(event.detail.audience||'').slice(0,200);
      ui('context').value=String(event.detail.context||'').slice(0,4000);
      if([...ui('structure').options].some(o=>o.value===event.detail.structure))ui('structure').value=event.detail.structure;
      ui('extra').open=true;
    }
    ui('experience').value='';ui('topic').value=String(event.detail?.topic||'').slice(0,500);ui('reference').value=String(event.detail?.reference||'').slice(0,12000);ui('mode').value='topic';modeChanged();drawTask();drawHistory();navigate('scripts');}catch(e){error(e.message);}});
  window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
  async function poll(){
    try{
      if(state.route===route&&!initializing&&!document.hidden){
        if(!caps&&Date.now()>=retryCapabilitiesAt){
          await capabilities();
          if(caps?.profile_storage==='workspace'){
            try{await loadProfiles();showProfileState();}catch{profileMessage('无法读取 IP 档案。',true);}
          }
        }
        await refresh();
      }
    }finally{setTimeout(poll,2300);}
  }
  drawTask();drawHistory();poll();
  if(state.route===route)window.dispatchEvent(new CustomEvent('studio-route',{detail:route}));
}
