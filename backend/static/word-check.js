'use strict';
(() => {
  const platforms={both:'双平台',douyin:'抖音',xiaohongshu:'小红书'};
  const key='ip-agent.word-check.v1';
  const page=document.getElementById('page-wordcheck');
  if(!page)return;
  const byId=id=>document.getElementById(id);
  const node=(tag,cls,text)=>{
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!=null)el.textContent=text;
    return el;
  };
  const button=(text,action,cls='button')=>{
    const b=node('button',cls,text);
    b.type='button';b.onclick=action;return b;
  };
  let originals=[], overrides=[], platform='both', problem='', ready=false, compiled=[];
  const all=()=>Array.from(new Map([...originals,...overrides].map(rule=>[rule.id,rule])).values());
  const matchesPlatform=r=>platform==='both'||r.platform===platform;
  const repairKey='ip-agent.word-repair.v1';
  let autoRepair=true;
  try{autoRepair=localStorage.getItem(repairKey)!=='off';}catch{}
  function settings(caps){
    const result={platform,overrides:overrides.filter(matchesPlatform)};
    if(caps?.word_repair)result.auto_repair=autoRepair;
    return result;
  }
  function setRepair(value){
    autoRepair=value;
    document.querySelectorAll('.wc-repair input').forEach(input=>{input.checked=value;});
  }
  function repairOption(){
    const wrap=node('div','wc-repair'),label=node('label'),input=node('input');
    input.type='checkbox';input.checked=autoRepair;
    input.onchange=()=>{
      setRepair(input.checked);
      try{localStorage.setItem(repairKey,autoRepair?'on':'off');}catch{toast('修正设置仅在本页生效。');}
    };
    label.append(input,'自动修正');
    wrap.append(label,node('small','','命中风险词或标题超出 20 字时，每次生成最多追加 1 次模型调用，按用量计费。批量写稿按篇计算。'));
    return wrap;
  }
  // Keep UTF-16 offsets for textarea selection, even across emoji and compatibility forms.
  function normalize(source,positions=false){
    let value='',offset=0;
    const starts=[],ends=[];
    for(const unit of source){
      const start=offset;
      offset+=unit.length;
      const cleaned=unit.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}%]/gu,'');
      const part=cleaned||(/[\r\n。！？；!?;，,、]/.test(unit)?'\n':'');
      value+=part;
      if(positions)for(let i=0;i<part.length;i++){starts.push(start);ends.push(offset);}
    }
    return {value,starts,ends};
  }
  function compile(){
    const patterns=new Map();
    for(const rule of all().filter(r=>matchesPlatform(r)&&r.enabled)){
      for(const word of rule.terms){
        const phone=word==='{手机}';
        const parts=word.split('{数}').map(p=>normalize(p).value);
        // No raw user regex. Numbers are bounded and all other characters are literal.
        const pattern=phone?'(?<![0-9])1[3-9][0-9]{9}(?![0-9])':parts.join('[0-9零〇一二两三四五六七八九十百千万亿]{1,12}');
        const k=JSON.stringify([pattern,rule.category,rule.level,rule.advice]);
        if(patterns.has(k)){
          const list=patterns.get(k).platforms;
          if(!list.includes(rule.platform))list.push(rule.platform);
        }else patterns.set(k,{rule,word,platforms:[rule.platform],re:new RegExp(pattern,'gu')});
      }
    }
    compiled=Array.from(patterns.values());
  }
  function ordinary(word,value,start,end,raw,from,to){
    const tail=value.slice(end,end+4);
    if(word==='最'&&/^(近|后|初|早|晚|新|终|多|少|迟|先|常|大值|小值|想)/.test(tail))return true;
    if(word==='第一'&&(/^(步|次|天|章|节|段|句|条|个|种|版|期|点|项|轮|场|代|页|年|周|季度|部分|时间)/.test(tail)||/^[、，,：:]/.test(raw.slice(to))))return true;
    if(word==='顶'&&/^(部|端|楼|点|上|多|着)/.test(tail))return true;
    if(word==='醉'&&/^(酒|了|意)/.test(tail))return true;
    if(/^(vx|wx|weixin|wechat|www|http|https)$/i.test(value.slice(start,end))){
      return /[A-Za-z]/.test(raw[from-1]||'')||/[A-Za-z]/.test(raw[to]||'');
    }
    return false;
  }
  function scan(field){
    const {text}=field;
    const {value,starts,ends}=normalize(text,true);
    const best=new Map();
    for(const pattern of compiled){
      const {re,word,rule}=pattern;
      re.lastIndex=0;
      let m;
      while((m=re.exec(value))){
        const i=m.index,j=i+m[0].length,from=starts[i],to=ends[j-1];
        if(ordinary(rule.level==='review'?word:'',value,i,j,text,from,to))continue;
        const old=best.get(from);
        if(!old||old.to<to||(old.to===to&&old.rule.level==='review'&&rule.level==='high')){
          best.set(from,{...pattern,field,from,to});
        }
      }
    }
    const hits=[];
    for(const hit of [...best.values()].sort((a,b)=>a.from-b.from)){
      const prev=hits.at(-1);
      if(prev&&hit.to<=prev.to&&!(prev.rule.level==='review'&&hit.rule.level==='high'))continue;
      hits.push(hit);
    }
    return hits;
  }
  function validate(list){
    if(!Array.isArray(list)||list.length>100)throw Error('最多保存 100 组规则修改。');
    const clean=[],ids=new Set();
    let size=0;
    for(const r of list){
      if(!r||!['douyin','xiaohongshu'].includes(r.platform)||typeof r.id!=='string'||
         !/^(douyin|xiaohongshu)-[a-zA-Z0-9-]{1,60}$/.test(r.id)||!r.id.startsWith(r.platform+'-')||ids.has(r.id)||
         typeof r.enabled!=='boolean'||!['high','review'].includes(r.level))throw Error('请检查规则平台、编号和风险等级。');
      ids.add(r.id);
      const check=(s,n)=>typeof s==='string'&&s.trim()&&s.length<=n;
      if(!check(r.category,32)||!check(r.advice,180))throw Error('请填写分类和修改建议，分别限 32 和 180 字。');
      if(!Array.isArray(r.terms)||!r.terms.length||r.terms.length>100)throw Error('每组请填写 1–100 个关键词。');
      for(const t of r.terms){
        if(!check(t,48)||/[\r\n。！？；!?;，,、]/.test(t))throw Error('单个关键词限 48 字，不能换行。');
        const rest=t.replaceAll('{数}','');
        if(t!=='{手机}'&&(/[{}]/.test(rest)||t.split('{数}').length>3||!normalize(rest).value.trim()))
          throw Error('请填写有效关键词。支持 {手机} 或在词中使用一至两个 {数}。');
        size+=t.length;
      }
      size+=r.advice.length+r.category.length;
      clean.push({id:r.id,platform:r.platform,level:r.level,category:r.category.trim(),advice:r.advice.trim(),terms:[...new Set(r.terms.map(t=>t.trim()))],enabled:r.enabled});
    }
    if(size>12000)throw Error('自定义规则总长度不能超过 12000 字。');
    return clean;
  }
  function read(){
    try{
      const data=JSON.parse(localStorage.getItem(key)||'{}');
      overrides=validate(data.overrides||[]);
      platform=Object.hasOwn(platforms,data.platform)?data.platform:'both';
      problem='';
    }catch{problem='无法读取自定义规则，当前仅用内置规则。';overrides=[];}
    compile();
  }
  function persist(list=overrides,next=platform){
    const checked=validate(list);
    try{localStorage.setItem(key,JSON.stringify({platform:next,overrides:checked}));}
    catch{throw Error('无法保存，请检查浏览器是否允许本站存储。');}
    overrides=checked;platform=next;problem='';compile();refresh();
  }
  function segments(){
    const bar=node('div','wc-platform');
    bar.setAttribute('role','group');bar.setAttribute('aria-label','检测平台');
    for(const p of ['douyin','xiaohongshu','both']){
      const b=button(platforms[p],()=>{try{persist(overrides,p);}catch(e){toast(e.message);}},'wc-tab');
      b.dataset.platform=p;bar.append(b);
    }
    return bar;
  }
  function selectHit(hit){
    const target=hit.field.el;
    for(let ancestor=target.parentElement;ancestor;ancestor=ancestor.parentElement)if(ancestor.tagName==='DETAILS')ancestor.open=true;
    target.focus({preventScroll:true});
    target.setSelectionRange(hit.from,hit.to);
    target.scrollIntoView({block:'center'});
  }
  function renderHit(hit){
    const {field,from,to,rule}=hit;
    const li=node('li','wc-hit '+rule.level);
    const top=node('div','wc-row');
    top.append(node('span','wc-level',rule.level==='high'?'高风险':'需复核'),node('strong','',rule.category),
      node('small','',hit.platforms.map(p=>platforms[p]).join(' · ')),
      node('small','wc-source',field.name));
    if(field.el)top.append(button('定位',()=>selectHit(hit),'link-button'));
    const p=node('p','wc-quote');
    const s=field.text;
    p.append((from>22?'…':'')+s.slice(Math.max(0,from-22),from),
      node('mark','',s.slice(from,to)),s.slice(to,to+22)+(s.length>to+22?'…':''));
    li.append(top,p,node('div','wc-advice',rule.advice));
    return li;
  }
  function report(host,fields,standalone=false,output=false){
    host.replaceChildren();
    const status=node('div','wc-status');
    status.setAttribute('role','status');host.append(status);
    if(problem)host.prepend(node('p','error-text',problem));
    if(!ready||!compiled.length){
      status.textContent=ready?'当前平台没有启用规则，请在规则管理中开启。':problem?'未完成检测':'正在加载规则…';
      return;
    }
    const inputs=fields.filter(f=>f.text?.trim());
    if(!inputs.length){
      status.textContent=standalone?'输入文字后，风险词和修改建议会出现在这里。':'填写内容后自动检测';
      return;
    }
    const hits=inputs.flatMap(scan);
    if(!hits.length){
      status.append(node('span','wc-ok',output?'已通过当前词库检测':'当前规则未命中风险词'),node('small','','仍需核对上下文和事实依据。'));
      return;
    }
    const high=hits.filter(h=>h.rule.level==='high').length;
    status.append(node('b','wc-high','高风险 '+high+' 处'),node('b','wc-review','需复核 '+(hits.length-high)+' 处'));
    const list=node('ul','wc-hits');
    let shown=0;
    const more=button('查看更多',show,'link-button');
    function show(){
      const end=Math.min(hits.length,shown+40);
      for(;shown<end;shown++)list.append(renderHit(hits[shown]));
      more.hidden=shown===hits.length;
    }
    if(standalone){host.append(list,more);show();}
    else{
      const details=node('details','wc-detail');
      details.append(node('summary','', '查看原句与建议'),list,more);
      details.ontoggle=()=>{if(details.open&&!shown)show();};
      host.append(details);
    }
  }
  const dialog=node('dialog','wc-dialog');
  dialog.setAttribute('aria-labelledby','wc-manager-heading');
  dialog.innerHTML='<div class="dialog-heading"><h2 id="wc-manager-heading">规则管理</h2><button type="button" class="button" id="wc-close">关闭</button></div>'+
    '<p class="wc-note">按平台分别维护，保存后立即用于检测和生成。修改保存在当前浏览器和站点，可导出带到其他设备。</p>'+
    '<div id="wc-library"><div class="wc-row"><select aria-label="管理平台" id="wc-scope"><option value="douyin">抖音</option><option value="xiaohongshu">小红书</option></select>'+
    '<input aria-label="搜索规则" type="search" id="wc-filter" placeholder="搜索分类或关键词"><button id="wc-new" class="button dark">新增规则</button></div>'+
    '<div class="wc-row wc-tools"><small id="wc-stats"></small><button id="wc-export" class="link-button">导出全部修改</button><button id="wc-import" class="link-button">导入修改</button>'+
    '<input id="wc-file" type="file" accept=".json,application/json" hidden><button id="wc-reset" class="link-button">恢复本平台默认</button></div>'+
    '<div id="wc-list"></div></div>'+
    '<form id="wc-editor" hidden><div class="wc-row"><strong id="wc-edit-title"></strong><select id="wc-level" aria-label="风险级别"><option value="high">高风险</option><option value="review">需复核</option></select></div>'+
    '<label for="wc-category">规则分类</label><input id="wc-category" required maxlength="32" placeholder="如，售后承诺">'+
    '<label for="wc-terms">关键词或短语</label><textarea id="wc-terms" required rows="5" placeholder="用换行或顿号分隔"></textarea>'+
    '<p class="wc-note">每组最多 100 个词，用换行、顿号或逗号分隔。用 {数} 匹配数字，如“最后{数}件”。用 {手机} 匹配手机号。</p>'+
    '<label for="wc-advice">修改建议</label><textarea id="wc-advice" required rows="3" maxlength="180" placeholder="提示创作者如何准确表达"></textarea>'+
    '<div class="dialog-actions"><button type="button" class="button" id="wc-back">取消</button><button type="submit" class="button dark">保存规则</button></div></form>'+
    '<p id="wc-error" class="error-text" role="alert"></p>';
  document.body.append(dialog);
  const error=byId('wc-error'),library=byId('wc-library'),editor=byId('wc-editor'),scope=byId('wc-scope'),search=byId('wc-filter');
  let editing=null;
  function showLibrary(){
    error.textContent='';editor.hidden=true;library.hidden=false;
    const rules=all().filter(r=>r.platform===scope.value);
    const filter=search.value.trim().toLowerCase();
    const filtered=rules.filter(r=>[r.category,...r.terms].some(t=>t.toLowerCase().includes(filter)));
    byId('wc-stats').textContent='已启用 '+rules.filter(r=>r.enabled).length+' / '+rules.length+' 组';
    const list=byId('wc-list');
    list.replaceChildren();
    if(!filtered.length)list.append(node('p','wc-note','没有匹配的规则。'));
    for(const rule of filtered){
      const group=node('div','wc-group '+rule.level);
      const top=node('div','wc-row');
      const base=originals.find(r=>r.id===rule.id);
      const changed=overrides.some(r=>r.id===rule.id);
      top.append(node('span','wc-level',!rule.enabled?'已停用':rule.level==='high'?'高风险':'需复核'),node('strong','',rule.category),
        button('编辑',()=>editRule(rule),'link-button'),
        button(rule.enabled?'停用':'启用',()=>update(rule.id,{...rule,enabled:!rule.enabled}),'link-button'));
      if(changed)top.append(button(base?'恢复':'删除',()=>{
        if(confirm((base?'恢复内置规则':'删除自定义规则')+'「'+rule.category+'」？'))update(rule.id);
      },'link-button'));
      group.append(top,node('p','wc-words',rule.terms.join('、')),node('div','wc-advice',rule.advice));
      list.append(group);
    }
  }
  function manage(){
    if(!ready){toast(problem||'规则正在加载，请稍后再试。');return;}
    scope.value=platform==='both'?'douyin':platform;
    search.value='';showLibrary();dialog.showModal();dialog.scrollTop=0;
  }
  function editRule(rule){
    error.textContent='';editing=rule;library.hidden=true;editor.hidden=false;
    byId('wc-edit-title').textContent=platforms[scope.value]+(rule?' · 编辑规则':' · 新增规则');
    byId('wc-category').value=rule?.category||'';
    byId('wc-terms').value=rule?.terms.join('、')||'';
    byId('wc-advice').value=rule?.advice||'';
    byId('wc-level').value=rule?.level||'high';
    byId('wc-category').focus();dialog.scrollTop=0;
  }
  function update(id,rule){
    const rows=overrides.filter(r=>r.id!==id);
    if(rule)rows.push(rule);
    try{persist(rows);showLibrary();}catch(e){error.textContent=e.message;}
  }
  editor.onsubmit=event=>{
    event.preventDefault();
    const id=editing?.id||scope.value+'-'+crypto.randomUUID();
    search.value='';
    update(id,{id,platform:scope.value,level:byId('wc-level').value,category:byId('wc-category').value,
      terms:byId('wc-terms').value.split(/[\n、,，]+/).map(s=>s.trim()).filter(Boolean),advice:byId('wc-advice').value,enabled:editing?.enabled??true});
  };
  byId('wc-new').onclick=()=>editRule(null);
  byId('wc-back').onclick=showLibrary;
  byId('wc-close').onclick=()=>dialog.close();
  scope.onchange=()=>{search.value='';showLibrary();};
  search.oninput=showLibrary;
  byId('wc-reset').onclick=()=>{
    if(confirm('恢复'+platforms[scope.value]+'内置规则并清除该平台的自定义规则？')){
      try{persist(overrides.filter(r=>r.platform!==scope.value));search.value='';showLibrary();}catch(e){error.textContent=e.message;}
    }
  };
  byId('wc-export').onclick=()=>{
    const a=node('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify({version:1,overrides},null,2)],{type:'application/json'}));
    a.download='违禁词规则修改.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
  byId('wc-import').onclick=()=>byId('wc-file').click();
  byId('wc-file').onchange=async e=>{
    const file=e.target.files[0];if(!file)return;
    e.target.value='';
    try{
      if(file.size>250000)throw Error('规则文件过大。');
      const data=JSON.parse(await file.text());
      if(data.version!==1)throw Error('不支持的规则文件版本。');
      const incoming=validate(data.overrides);
      if(confirm('用文件中的 '+incoming.length+' 组修改覆盖两个平台的本地修改？请先确认来源可信。')){
        persist(incoming);showLibrary();
      }
    }catch(e){error.textContent=e instanceof SyntaxError?'请选择导出的规则 JSON 文件。':e.message;}
  };
  const manual=byId('wc-manual'),results=byId('wc-results'),writers=[];
  byId('wc-mode').append(segments());
  byId('wc-manage').onclick=manage;
  let manualTimer;
  function checkManual(){
    clearTimeout(manualTimer);
    report(results,[{name:'自写文案',text:manual.value,el:manual}],true);
    byId('wc-count').textContent=manual.value.length.toLocaleString('zh-CN')+' / 50,000 字';
  }
  manual.oninput=()=>{
    clearTimeout(manualTimer);
    manualTimer=setTimeout(checkManual,160);
  };
  byId('wc-check').onclick=checkManual;
  byId('wc-clear').onclick=()=>{manual.value='';checkManual();manual.focus();};
  byId('wc-copy').onclick=async()=>{
    if(!manual.value.trim()){manual.focus();return;}
    try{await navigator.clipboard.writeText(manual.value);toast('已复制文案。');}
    catch{manual.focus();manual.select();toast('请手动复制选中的文字。');}
  };
  function refresh(){
    for(const tab of document.querySelectorAll('.wc-tab'))tab.setAttribute('aria-pressed',String(tab.dataset.platform===platform));
    if(location.hash==='#wordcheck')checkManual();
    for(const writer of writers)writer(true);
  }
  function bind(route,ui,values,getTask,draftLabel,getCaps){
    const pre=ui('precheck'),out=ui('postcheck');
    const row=node('div','wc-row');
    row.append(node('strong','','违禁词检测'),segments(),button('规则管理',manage,'link-button'));
    const note=node('div','wc-note'),source=node('div','wc-report'),draft=node('div','wc-report');
    const reference=node('details','wc-source-check'),repair=repairOption();
    reference.append(node('summary','','查看创作资料检测结果（仅供参考）'),source);
    pre.append(row,note,repair,reference);
    const header=node('div','wc-row');
    header.append(node('strong','','成稿检测'),node('small',''));
    out.append(header,draft);
    let timer,prevInput,prevOutput;
    function update(force=false){
      if(location.hash!=='#'+route)return;
      clearTimeout(timer);
      timer=setTimeout(()=>{
        if(location.hash!=='#'+route)return;
        const v=values(false),task=getTask(),caps=getCaps();
        repair.hidden=!caps?.word_repair;
        note.textContent=!ready||problem?problem||'正在加载规则…':!compiled.length?
          '没有启用的规则，请先打开规则管理。':caps&&!caps.word_repair?
          '当前后台不支持交付前复检，请更新工作室后台。':
          '原文有风险词也能生成。系统会检查每份成稿，只交付通过当前词库检测的内容。规则和资料随生成请求发送给文案模型。';
        const fields=[];
        function field(id,name,text){
          const el=ui(id);
          fields.push({name,el,text:text??el.value});
        }
        for(const [id,name] of [['ip-name','IP 名称'],['industry','行业'],['audience','服务人群'],['strengths','个人优势'],['bio','个人介绍'],
          ['prefix','前置提示'],['topic','主题或方向'],['reference','参考原文'],['context','补充信息']])field(id,name);
        if(v.experience)field('experience','实际经历');
        v.variant_prompts.forEach((_,i)=>field('prompt-'+'abc'[i],'ABC'[i]+' 稿提示'));
        const input=JSON.stringify(fields.map(f=>f.text));
        if(force||input!==prevInput){
          prevInput=input;
          report(source,fields);
        }
        const items=[];
        const complete=task?.status==='completed';
        const drafts=task?.drafts?.length?task.drafts:complete?[task]:[];
        drafts.forEach((d,i)=>{
          const current=complete&&i===(task.selected_index??0);
          const name=task.drafts?.length?draftLabel(i)+' · ':'';
          const title=current?ui('title').value:d.title;
          const body=current?ui('body').value:d.script;
          if(d.topic&&d.topic!==title)items.push({name:name+'选题',text:d.topic});
          items.push({name:name+'标题',text:title,el:current?ui('title'):null},
                     {name:name+'正文',text:body,el:current?ui('body'):null});
          for(const t of new Set(d.titles||[]))if(t!==title)items.push({name:name+'备选标题',text:t});
          for(const t of new Set(d.hooks||[]))if(!body?.startsWith(t))items.push({name:name+'备选开场',text:t});
        });
        if(!complete)(task?.ideas||[]).forEach((idea,i)=>items.push({name:'第 '+(i+1)+' 题',text:idea.topic+'\n'+idea.angle}));
        out.hidden=!items.length;
        const output=JSON.stringify([task?.id,task?.selected_index,items.map(f=>f.text)]);
        if(force||output!==prevOutput){
          prevOutput=output;
          header.firstChild.textContent=complete?'成稿检测':'选题检测';
          header.lastChild.textContent=platforms[platform]+(complete?' · 含标题、正文和备选文案':'');
          if(items.length)report(draft,items,false,true);
        }
      },force?0:160);
    }
    writers.push(update);
    return update;
  }
  window.studioWordCheck={bind,settings,repairOption};
  window.addEventListener('studio-route',refresh);
  window.addEventListener('storage',e=>{
    if(e.key===repairKey||e.key===null)setRepair(e.newValue!=='off');
    if(e.key===key||e.key===null){
      read();refresh();
      if(dialog.open){dialog.close();toast('其他页面更新了规则，请重新打开规则管理。');}
    }
  });
  read();refresh();
  fetch('/static/word-rules.json?v=20261218-3').then(response=>{
    if(!response.ok)throw Error();
    return response.json();
  }).then(data=>{
    originals=validate(data);
    ready=true;compile();refresh();
  }).catch(()=>{problem='内置规则加载失败，请刷新页面后重试。';refresh();});
})();
