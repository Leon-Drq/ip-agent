'use strict';
window.videoBatch = (() => {
  const limit=20;
  const draftKey='ip-agent.video-batch.draft', pendingKey='ip-agent.video-batch.pending';
  const extra=$('batch-extra-scripts'), first=$('script'), message=$('batch-message');
  const library=$('batch-library'), history=$('batch-history');
  let sending=false, libraryEpoch=0, outstanding=null;
  function read(key){try{return JSON.parse(sessionStorage.getItem(key));}catch{return null;}}
  function store(key,value){
    try{if(value===null)sessionStorage.removeItem(key);else sessionStorage.setItem(key,JSON.stringify(value));}catch{}
  }
  function fields(){return [first,...extra.querySelectorAll('textarea')];}
  function active(){return extra.childElementCount>0;}
  function notice(text='',projects=false){
    message.textContent=text;
    $('batch-projects').hidden=!projects;
  }
  function pendingMatches(texts){
    const original=outstanding?.body?.scripts;
    return original?.length===texts.length&&texts.every((text,i)=>text===original[i]);
  }
  function submitLabel(){
    const inputs=fields(), total=inputs.length;
    $('video-submit-label').textContent=total===1?'生成视频':pendingMatches(inputs.map(el=>el.value.trim()))
      ?'重试原批次（'+total+' 个视频）':'批量生成 '+total+' 个视频';
  }
  function remember(){store(draftKey,active()?fields().map(el=>el.value):null);submitLabel();}
  function update(){
    const total=1+extra.childElementCount;
    document.querySelector('label[for="script"]').textContent=active()?'文案 1':'新的口播文案';
    [...extra.children].forEach((row,i)=>{
      row.querySelector('label').textContent='文案 '+(i+2);
      row.querySelector('button').setAttribute('aria-label','移除文案 '+(i+2));
    });
    submitLabel();
    $('generate-audio').hidden=active();
    $('batch-hint').textContent=active()?'共 '+total+' 篇，按文案顺序逐条生成。':'每篇文案生成一个视频，共用上方形象和声音。';
    $('batch-add').disabled=total>=limit||sending;
    $('batch-import').disabled=sending;
    for(const el of fields())el.readOnly=sending;
    for(const button of extra.querySelectorAll('button'))button.disabled=sending;
  }
  function append(text=''){
    const row=document.createElement('div'), heading=document.createElement('div'), label=document.createElement('label');
    const input=document.createElement('textarea'), remove=document.createElement('button'), count=document.createElement('small');
    row.className='batch-row';heading.className='batch-row-heading';
    input.id='batch-text-'+crypto.randomUUID();input.rows=4;input.maxLength=8000;input.value=text;
    input.placeholder='在这里粘贴下一篇完整的口播文案';label.htmlFor=input.id;
    remove.type='button';remove.className='link-button';remove.textContent='移除';
    const countChars=()=>{count.textContent=input.value.length+' / 8000';};
    input.addEventListener('input',()=>{countChars();remember();});
    input.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();submit();}});
    remove.onclick=()=>{if(sending)return;row.remove();update();remember();};
    countChars();heading.append(label,count,remove);row.append(heading,input);extra.append(row);
    return input;
  }
  function reset(){outstanding=null;store(pendingKey,null);extra.replaceChildren();notice();update();store(draftKey,null);}
  $('batch-add').onclick=()=>{
    if(sending||fields().length>=limit)return;
    const el=append();notice();update();remember();el.focus();
  };
  first.addEventListener('input',remember);

  const checked=()=>[...history.querySelectorAll('input:checked')];
  function selectionChanged(){
    const n=checked().length;
    $('batch-apply').disabled=!n;
    $('batch-apply').textContent=n?'添加选中的 '+n+' 篇':'添加所选文案';
  }
  async function loadLibrary(){
    const epoch=++libraryEpoch;
    history.textContent='正在读取口播记录…';selectionChanged();
    if(!library.open)library.showModal();
    try{
      const rows=(await api('/api/scripts')).filter(row=>row.status==='completed');
      if(epoch!==libraryEpoch)return;
      history.replaceChildren();
      if(!rows.length){history.textContent='还没有已成稿的口播记录。也可以直接粘贴文案。';return;}
      for(const row of rows){
        const group=document.createElement('details'), summary=document.createElement('summary'), list=document.createElement('div');
        summary.textContent=row.title;group.append(summary,list);history.append(group);
        let loading=false,loaded=false;
        group.ontoggle=async()=>{
          if(!group.open||loaded||loading)return;
          loading=true;list.textContent='正在打开…';
          try{
            const detail=await api('/api/scripts/'+encodeURIComponent(row.id));
            if(epoch!==libraryEpoch)return;
            list.replaceChildren();
            const drafts=detail.drafts?.length?detail.drafts:[detail];
            for(const draft of drafts){
              if(!draft.script?.trim())continue;
              const label=document.createElement('label'),box=document.createElement('input'),copy=document.createElement('span');
              box.type='checkbox';box.value=draft.script;box.onchange=selectionChanged;
              const title=document.createElement('strong'),snippet=document.createElement('small');
              title.textContent=draft.title||row.title;snippet.textContent=draft.script.slice(0,64);
              copy.append(title,snippet);label.append(box,copy);list.append(label);
            }
            loaded=true;
          }catch(e){list.textContent=e.message+' 收起后再展开可重试。';}
          finally{loading=false;}
        };
      }
    }catch(e){
      if(epoch!==libraryEpoch)return;
      const again=document.createElement('button');again.type='button';again.className='link-button';again.textContent='重新读取';again.onclick=loadLibrary;
      history.textContent=e.message+' ';history.append(again);
    }
  }
  $('batch-import').onclick=loadLibrary;
  $('batch-close').onclick=()=>library.close();
  library.addEventListener('close',()=>{++libraryEpoch;});
  $('batch-apply').onclick=()=>{
    const texts=checked().map(el=>el.value);
    const empty=fields().filter(el=>!el.value.trim());
    if(fields().length+Math.max(0,texts.length-empty.length)>limit){
      toast('每批最多 '+limit+' 篇，请减少勾选数量。');return;
    }
    for(const text of texts){
      if(empty.length){const el=empty.shift();el.value=text;el.dispatchEvent(new Event('input'));}
      else append(text);
    }
    library.close();notice();countText();update();remember();
  };

  async function submit(){
    if(sending||state.submitting||!editorEmotion.valid())return;
    const inputs=fields(), texts=inputs.map(el=>el.value.trim());
    const empty=texts.indexOf('');
    if(empty>=0){notice('请填写文案 '+(empty+1)+'，或移除空白文案。');inputs[empty].focus();return;}
    if(!audioId()||!videoId()){notice('请先选好数字人形象和克隆声音。');return;}
    if(!state.ready){notice('请等右上角显示「本地模型就绪」后再提交。');return;}
    const options=videoJobOptions();
    sending=true;state.submitting=true;update();renderEditor();notice('正在提交 '+texts.length+' 篇文案…');
    try{
      // Keep the exact authorized payload for a retry after a lost response.
      if(!pendingMatches(texts)){
        const cloud_confirmed=await cloudSpeechUI.authorize(options.tts_model,audioId(),texts);
        outstanding={body:{...options,scripts:texts,cloud_confirmed,request_id:crypto.randomUUID().replace(/-/g,'')}};
        store(pendingKey,outstanding);
      }
      const result=await send('/api/video-batches',outstanding.body);
      if(result.job_ids?.length!==texts.length)throw new Error('未收到完整队列回执，请重试。');
      outstanding=null;store(pendingKey,null);reset();
      first.value='';countText();
      notice('已提交 '+texts.length+' 个视频，可关闭网页。工作室会依次生成。',true);
      toast('已加入队列，共 '+texts.length+' 个视频。');void refresh();
    }catch(e){
      if(e.status>=400&&e.status<500){outstanding=null;store(pendingKey,null);}
      notice(e.message+(pendingMatches(texts)?' 可重试原批次，会沿用上次的形象、声音和设置并自动去重。':''));
    }finally{sending=false;state.submitting=false;update();renderEditor();}
  }
  const saved=read(draftKey);
  if(Array.isArray(saved)&&saved.length>=2&&saved.length<=limit&&saved.every(text=>typeof text==='string'&&text.length<=8000)){
    first.value=saved[0];saved.slice(1).forEach(text=>append(text));countText();
  }
  outstanding=read(pendingKey);
  if(pendingMatches(fields().map(el=>el.value.trim())))notice('上次提交还没有收到回执。重试原批次会沿用当时的形象、声音和设置。');
  update();
  return {active,sending:()=>sending,submit,reset};
})();
