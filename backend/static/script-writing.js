'use strict';
(() => {
  const ui = id => document.getElementById('script-' + id);
  if (!ui('form')) return;
  const names = {queued:'等待生成',running:'正在生成',choosing:'待选题',completed:'已保存',failed:'生成失败',cancelled:'已停止'};
  const promptFields = ['prompt-a','prompt-b','prompt-c'];
  const profileFields = {ip_name:'ip-name', industry:'industry', strengths:'strengths', bio:'bio'};
  const letters = ['A','B','C'];
  let caps=null, rows=[], selected=null, task=null, loading=false, submitting=false, saving=null, dirty=false, historyKey='', connectBusy=false, newDraft=false, selectionEpoch=0, initializing=true;
  const active = row => row && ['queued','running'].includes(row.status);
  function error(message=''){ui('error').textContent=message;ui('error').hidden=!message;}
  function remember(){try{localStorage.setItem('ip-agent.script-form',JSON.stringify(values(false)));localStorage.setItem('ip-agent.script-selected',selected||'');}catch{}}
  function values(withId=true){
    const result={mode:ui('mode').value,topic:ui('topic').value.trim(),audience:ui('audience').value.trim(),duration:Number(ui('duration').value),structure:ui('structure').value,reference:ui('reference').value.trim(),context:ui('context').value.trim(),model:ui('model').value};
    result.prefix_prompt=ui('prefix').value.trim();
    for(const [key,id] of Object.entries(profileFields))result[key]=ui(id).value.trim();
    const planning=result.mode==='profile';
    if(planning)result.mode='plan';
    result.variant_count=planning?1:3;
    result.variant_prompts=planning?[]:promptFields.map(id=>ui(id).value.trim());
    if(withId)result.request_id=crypto.randomUUID().replace(/-/g,'');
    return result;
  }
  function fill(request){
    for(const name of ['mode','topic','audience','duration','structure','reference','context','model'])if(request[name]!==undefined)ui(name).value=request[name];
    for(const [key,id] of Object.entries(profileFields))ui(id).value=request[key]||'';
    if(request.mode==='plan')ui('mode').value='profile';
    if(request.mode==='topic'&&request.ip_name===undefined&&request.variant_count!==3)ui('mode').value='profile';
    ui('prefix').value=request.prefix_prompt||'';
    promptFields.forEach((id,index)=>{ui(id).value=request.variant_prompts?.[index]||'';});
    ui('prompt-options').open=!!request.variant_prompts?.some(Boolean);
    modeChanged();
  }
  function modeChanged(){
    const mode=ui('mode').value;
    ui('prompt-options').hidden=mode==='profile';
    ui('topic-label').textContent={profile:'本次选题方向（选填）',topic:'这次要讲的主题',rewrite:'改写方向（选填）'}[mode];
    ui('topic').placeholder=mode==='profile'?'可缩小范围，例如：第一次去迪拜注册公司':'例如：第一次注册公司怎么选地址？';
    ui('topic').required=mode==='topic';
    const hasBrief=[...Object.values(profileFields),'audience','topic'].some(id=>ui(id).value.trim());
    ui('topic').setCustomValidity(mode==='profile'&&!hasBrief?'请填写上方任一项 IP 资料，或在这里输入选题方向。':'');
    ui('reference').required=mode==='rewrite';
    ui('reference-label').textContent=mode==='rewrite'?'参考文案（必填）':'参考文案（选填）';
    if(mode==='rewrite')ui('extra').open=true;
    controls();remember();
  }
  function controls(){
    ui('generate').disabled=submitting||initializing||!caps;
    ui('connect').disabled=connectBusy||initializing||!caps;
    ui('generate').textContent=submitting?'正在提交…':ui('mode').value==='profile'?'生成 10 个选题':'生成三篇口播稿';
    ui('again').textContent=ui('mode').value==='profile'?'再出 10 个选题':'再生成三篇';
    ui('prompt-options').hidden=ui('mode').value==='profile';
    if(task?.ideas)pickControls();
    ui('save').disabled=!dirty||!!saving;ui('use').disabled=!!saving;ui('again').disabled=submitting||initializing||!caps;
    for(const button of ui('candidates').querySelectorAll('button'))button.disabled=!!saving||submitting||button.getAttribute('aria-pressed')==='true';
    const text=ui('body').value, count=text.replace(/\s/g,'').length;
    ui('count').textContent=`${count} 字 · 预计口播 ${Math.round(count/4)}–${Math.round(count/3)} 秒`;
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
    ui('write').textContent=count?'生成选中的 '+count+' 篇口播稿':'生成所选口播稿';
  }
  function drawIdeas(){
    ui('picker').hidden=!task.ideas;
    if(!task.ideas)return;
    const written=new Set((task.drafts||[]).map(draft=>draft.idea_index));
    let picks=task.error?task.write_indices||[]:[];
    try{const saved=localStorage.getItem('ip-agent.script-picks.'+task.id);if(saved)picks=JSON.parse(saved);}catch{}
    if(active(task))picks=task.write_indices||picks;
    const items=task.ideas.map((idea,index)=>{
      const label=document.createElement('label'),box=document.createElement('input');
      box.type='checkbox';box.value=String(index);
      if(written.has(index))box.dataset.written='true';
      box.checked=!written.has(index)&&Array.isArray(picks)&&picks.includes(index);
      const text=document.createElement('span'),title=document.createElement('strong'),angle=document.createElement('small');
      title.textContent=(index+1)+'. '+idea.topic;
      angle.textContent=idea.angle;
      text.append(title,angle);label.append(box,text);
      if(written.has(index)){const done=document.createElement('small');done.textContent='已成稿';label.append(done);}
      return label;
    });
    ui('ideas').replaceChildren(...items);
    ui('pick-message').textContent=task.error||'';
    ui('pick-message').hidden=!task.error;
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
      label.textContent=task.ideas?'口播稿':(draft.topic?'选题 ':'口播稿 ')+letters[index];
      header.append(label,button);
      card.append(header);
      if(draft.topic){
        const topic=document.createElement('p');
        topic.className='script-card-topic';
        topic.textContent=draft.topic;
        card.append(topic);
      }
      card.append(title,body);
      ui('candidates').append(card);
    });
    ui('editor-heading').textContent='编辑 '+draftLabel(task.selected_index);
  }
  function drawTask(load=false){
    ui('empty').hidden=!!task;ui('result').hidden=!task;if(!task){controls();return;}
    drawIdeas();
    ui('progress').hidden=!active(task);ui('failure').hidden=!['failed','cancelled'].includes(task.status);ui('document').hidden=task.status!=='completed';
    const pending=(task.write_indices||[]).filter(i=>!task.drafts?.some(d=>d.idea_index===i));
    ui('progress-label').textContent=task.status==='queued'?'已加入生成队列':task.ideas&&pending.length?'正在写第 '+(pending[0]+1)+' 题的口播稿':task.request.mode==='plan'?'正在策划 10 个选题':'Gemini 正在写口播稿';
    ui('failure-message').textContent=task.error||'这次没有完成，请重新生成。';
    if(load&&task.status==='completed'){
      drawComparison();
      ui('title').value=task.title;ui('body').value=task.script;dirty=false;
      list(ui('titles'),task.titles);list(ui('hooks'),task.hooks);
      ui('notes').replaceChildren();for(const note of task.notes||[]){const p=document.createElement('p');p.textContent=note;ui('notes').append(p);}ui('notes-wrap').hidden=!task.notes?.length;
      const modelId=task.draft_model||task.request.model;
      const model=caps?.models.find(m=>m.id===modelId)?.name||modelId;
      const cost=typeof task.usage?.cost==='number'?` · 本次 API 用量 $${task.usage.cost.toFixed(5)}`:'';
      ui('result-model').textContent=model+cost;
    }
    controls();
  }
  async function save(selectIndex=null){
    if(saving)return saving;if(!task||task.status!=='completed'||(!dirty&&selectIndex===null))return task;
    const id=task.id,title=ui('title').value.trim(),script=ui('body').value.trim();
    if(!title||!script)throw new Error('标题和口播文案不能为空。');
    const changes={revision:task.revision,title,script};
    if(selectIndex!==null)changes.select_index=selectIndex;
    ui('title').readOnly=ui('body').readOnly=true;
    saving=send(`/api/scripts/${id}`,changes,'PUT');controls();
    try{const row=await saving;put(row);if(selected===id){task=row;drawTask(true);}return row;}
    finally{saving=null;ui('title').readOnly=ui('body').readOnly=false;controls();}
  }
  async function choose(id){if(submitting)return;const epoch=++selectionEpoch;await save();if(epoch!==selectionEpoch)return;newDraft=false;selected=id;drawHistory();remember();const row=await api(`/api/scripts/${id}`);if(selected!==id||epoch!==selectionEpoch)return;task=row;dirty=false;fill(row.request);drawTask(true);error();}
  async function capabilities(){
    try{
      caps=await api('/api/scripts/capabilities');const previous=ui('model').value;
      if((caps.version||1)<4){const outdated=new Error();outdated.status=404;throw outdated;}
      ui('backend-notice').hidden=true;error();
      ui('model').replaceChildren(...caps.models.map(m=>new Option(m.name,m.id)));ui('model').value=caps.models.some(m=>m.id===previous)?previous:caps.default_model;
      ui('key-status').textContent=caps.message;ui('connection').open=!caps.configured;
    }catch(e){caps=null;const outdated=e.status===404;ui('backend-notice').hidden=!outdated;const message=outdated?'口播文案后台尚未加载，请按上方提示重新打开本地启动程序，再检查连接。':'暂时无法连接口播文案服务，请检查后台电脑是否在线。';ui('key-status').textContent=message;error(message);}
  }
  async function start(){
    if(submitting)return;++selectionEpoch;submitting=true;controls();error();
    try{
      await save();if(!caps)throw new Error('口播文案后台尚未加载，请重启工作室后刷新。');if(!caps.configured){ui('connection').open=true;ui('key').focus();throw new Error('请先连接 OpenRouter，再生成文案。');}
      const input=values();remember();const row=await send('/api/scripts',input);newDraft=false;task=row;selected=row.id;dirty=false;put(row);drawTask();remember();
      ui('results-heading').scrollIntoView({block:'start'});
    }catch(e){error(e.message);}finally{submitting=false;controls();}
  }
  ui('form').onsubmit=event=>{event.preventDefault();modeChanged();if(ui('form').reportValidity())start();};
  ui('ideas').onchange=()=>{
    if(!task?.ideas)return;
    try{localStorage.setItem('ip-agent.script-picks.'+task.id,JSON.stringify(pickedIndices()));}catch{}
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
  for(const name of ['mode','topic','audience','duration','structure','reference','context','model','prefix',...promptFields,...Object.values(profileFields)])ui(name).addEventListener('input',modeChanged);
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
  ui('history').onclick=event=>{const button=event.target.closest('[data-script-id]');if(button)choose(button.dataset.scriptId).catch(e=>error(e.message));};
  ui('save').onclick=()=>save().then(()=>toast('口播文案已保存。')).catch(e=>error(e.message));
  ui('copy').onclick=async()=>{try{await navigator.clipboard.writeText(ui('body').value);toast('口播文案已复制。');}catch{ui('body').select();toast('请按 Ctrl+C 复制选中的文案。');}};
  ui('download').onclick=async()=>{try{await save();const link=document.createElement('a');link.href=`/api/scripts/${selected}/export`;link.download='';link.click();}catch(e){error(e.message);}};
  ui('use').onclick=async()=>{try{await save();const text=ui('body').value.trim();if(!text)return;newCreation();$('script').value=text;countText();$('script').focus();toast('文案已带入创作页，选择声音和数字人即可生成视频。');}catch(e){error(e.message);}};
  ui('again').onclick=()=>ui('form').requestSubmit();ui('retry').onclick=()=>ui('form').requestSubmit();
  ui('cancel').onclick=async()=>{if(!task)return;const id=task.id;try{const row=await send(`/api/scripts/${id}/cancel`,{});put(row);if(selected===id){task=row;drawTask(true);}}catch(e){error(e.message);}};
  ui('new').onclick=async()=>{if(submitting)return;++selectionEpoch;try{await save();newDraft=true;task=null;selected=null;dirty=false;ui('topic').value='';ui('reference').value='';ui('mode').value='profile';modeChanged();drawHistory();drawTask();error();ui('ip-name').focus();}catch(e){error(e.message);}};
  async function refresh(){
    if(loading||submitting||saving||!caps)return;const epoch=selectionEpoch;loading=true;
    try{
      const list=await api('/api/scripts');if(epoch!==selectionEpoch||submitting)return;rows=list;drawHistory();
      if(!selected&&!newDraft&&rows.length){let last='';try{last=localStorage.getItem('ip-agent.script-selected');}catch{}await choose(rows.some(r=>r.id===last)?last:rows[0].id);return;}
      const row=rows.find(r=>r.id===selected);
      if(row&&(!task||row.updated_at!==task.updated_at||row.status!==task.status||row.revision!==task.revision)){
        const id=selected,next=await api(`/api/scripts/${selected}`);if(id!==selected||epoch!==selectionEpoch||dirty||saving||(task?.id===id&&task.revision>next.revision))return;
        const load=task?.status!=='completed'||task?.revision!==next.revision;task=next;drawTask(load);
      }
    }catch(e){error(e.message);}finally{loading=false;}
  }
  let loaded=false;
  window.addEventListener('studio-route',async event=>{
    if(event.detail!=='scripts')return;
    try{
      let remembered=null, last=null;
      if(!loaded||!caps){
        loaded=true;await capabilities();
        try{remembered=JSON.parse(localStorage.getItem('ip-agent.script-form')||'null');last=localStorage.getItem('ip-agent.script-selected');}catch{}
        if(!task&&remembered&&last==='')newDraft=true;
      }
      await refresh();
      if(remembered&&(last===selected||(!last&&!selected))){
        if(remembered.mode==='topic'&&remembered.ip_name===undefined&&task?.request.variant_count!==3)remembered.mode='profile';
        fill(remembered);
      }
    }finally{initializing=false;controls();}
  });
  window.addEventListener('studio-script-reference',async event=>{if(submitting)return;++selectionEpoch;try{await save();newDraft=true;task=null;selected=null;dirty=false;ui('reference').value=String(event.detail?.text||'').slice(0,12000);ui('topic').value=event.detail?.title||'';ui('mode').value='rewrite';modeChanged();drawTask();drawHistory();navigate('scripts');}catch(e){error(e.message);}});
  window.addEventListener('studio-script-topic',async event=>{if(submitting)return;++selectionEpoch;try{await save();newDraft=true;task=null;selected=null;dirty=false;if(event.detail?.fromIpLibrary){
      for(const id of Object.values(profileFields))ui(id).value='';
      ui('audience').value=String(event.detail.audience||'').slice(0,200);
      ui('context').value=String(event.detail.context||'').slice(0,4000);
      if([...ui('structure').options].some(o=>o.value===event.detail.structure))ui('structure').value=event.detail.structure;
      ui('extra').open=true;
    }
    ui('topic').value=String(event.detail?.topic||'').slice(0,500);ui('reference').value=String(event.detail?.reference||'').slice(0,12000);ui('mode').value='topic';modeChanged();drawTask();drawHistory();navigate('scripts');}catch(e){error(e.message);}});
  window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
  async function poll(){if(state.route==='scripts'&&!initializing&&!document.hidden)await refresh();setTimeout(poll,2300);}
  drawTask();drawHistory();poll();
  if(state.route==='scripts')window.dispatchEvent(new CustomEvent('studio-route',{detail:'scripts'}));
})();
