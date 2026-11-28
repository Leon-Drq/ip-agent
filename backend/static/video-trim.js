(() => {
  'use strict';
  const page = document.getElementById('page-trim');
  if (!page) return;
  const get = id => document.getElementById('vt-' + id);
  const player = get('player'), picker = get('file'), card = page.querySelector('.vt-card');
  let source, sourceUrl, resultUrl, worker, metadataTimer, segmentFrame;
  let duration = 0, busy = false, canPreview = false, previewing = false, probing = false;
  const seconds = n => Math.round(n * 1000) / 1000;
  const clock = n => {
    const ms = Math.round(n * 1000);
    return Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2,'0') + '.' + String(ms % 1000).padStart(3,'0');
  };
  function status(message = '', error = false) {
    get('status').textContent = message;
    get('status').hidden = !message;
    get('status').dataset.error = String(error);
  }
  function clearResult() {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = null;
    const link = get('download');
    link.hidden = true;
    link.removeAttribute('href');
  }
  function terminate() {
    if (worker) worker.terminate();
    worker = null;
    probing = false;
  }
  function stopPreview(pause = true) {
    cancelAnimationFrame(segmentFrame);
    if (previewing && pause) player.pause();
    previewing = false;
    get('preview').textContent = '预览所选片段';
  }
  function bounds() {
    return [get('start').valueAsNumber,get('end').valueAsNumber];
  }
  function valid(start,end) {
    return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= duration && seconds(end - start) >= 0.001;
  }
  function update() {
    const [start,end] = bounds();
    const ok = valid(start,end);
    get('length').textContent = ok ? clock(end - start) : '—';
    for (const side of ['start','end']) {
      const n = get(side).valueAsNumber;
      if (Number.isFinite(n)) get(side + '-range').value = n;
      get('set-' + side).disabled = !canPreview || busy;
    }
    get('edit').disabled = busy;
    get('export').disabled = !ok || busy;
    get('preview').disabled = !ok || !canPreview || busy;
    get('replace').disabled = busy;
    get('progress-row').hidden = !busy;
  }
  function ready(length) {
    clearTimeout(metadataTimer);
    if (duration) { update(); return; }
    duration = seconds(length);
    if (!Number.isFinite(duration) || duration <= 0) { status('无法读取视频时长，请尝试其他文件。',true); return; }
    for (const side of ['start','end']) {
      get(side).max = get(side + '-range').max = duration;
      get(side).value = side === 'start' ? 0 : duration;
    }
    get('total').textContent = clock(duration);
    get('edit').hidden = get('actions').hidden = false;
    status(); update();
  }
  function run(action) {
    terminate();
    const [start,end] = bounds();
    let job;
    function fail(message) {
      terminate(); busy = false; status(message,true); update();
    }
    try {
      job = worker = new Worker('/static/video-trim-worker.js?v=1');
      probing = action === 'probe';
      job.onerror = event => {
        if (job === worker) fail('裁剪引擎未能启动。请刷新页面后重试。');
        event.preventDefault();
      };
      job.onmessage = ({data}) => {
        if (job !== worker) return;
        if (data.type === 'error') { fail(data.message); return; }
        if (data.type === 'metadata') { terminate(); ready(data.duration); return; }
        if (data.type === 'progress') {
          get('progress').value = data.percent;
          status('正在导出 MP4 · ' + data.percent + '%');
        }
        if (data.type === 'done') {
          terminate(); busy = false;
          resultUrl = URL.createObjectURL(new Blob([data.bytes],{type:'video/mp4'}));
          const link = get('download');
          link.href = resultUrl;
          link.download = (source.name.replace(/\.[^.]+$/,'') || '视频') + '_' + seconds(start) + 's-' + seconds(end) + 's.mp4';
          link.textContent = '下载 MP4'; link.hidden = false;
          update(); status('片段已导出，时长 ' + clock(end - start) + '。');
          link.click();
        }
      };
      job.postMessage({action,file:source,start,end});
    } catch { fail('此浏览器无法启动裁剪引擎，请使用新版浏览器重试。'); }
  }
  function probe() {
    if (!source || duration || probing) return;
    status('正在读取原片时长…');
    run('probe');
  }
  function select(file) {
    if (!file || busy) return;
    clearTimeout(metadataTimer); terminate(); stopPreview(); clearResult();
    player.pause(); player.removeAttribute('src'); player.load();
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    source = file; duration = 0; canPreview = false;
    get('edit').hidden = get('actions').hidden = true;
    get('no-preview').hidden = true; player.hidden = false;
    get('source').hidden = false; get('pick').hidden = true;
    get('filename').textContent = file.name;
    status('正在读取原片…'); update();
    sourceUrl = URL.createObjectURL(file);
    const url = sourceUrl;
    player.onloadedmetadata = () => {
      if (player.currentSrc !== url) return;
      canPreview = player.videoWidth > 0;
      player.hidden = !canPreview; get('no-preview').hidden = canPreview;
      if (player.videoWidth && Number.isFinite(player.duration) && player.duration > 0) {
        if (probing) terminate();
        ready(player.duration);
      } else probe();
    };
    player.onerror = () => {
      if (sourceUrl !== url || !player.error) return;
      canPreview = false; player.hidden = true; get('no-preview').hidden = false;
      update(); probe();
    };
    player.src = url;
    metadataTimer = setTimeout(() => { if (sourceUrl === url) probe(); },5000);
  }
  function edit(side, value, seek = true) {
    clearResult(); stopPreview(); player.pause();
    if (get(side).value !== String(value)) get(side).value = value;
    const [start,end] = bounds();
    const ok = valid(start,end);
    status(ok ? '' : '结束时间必须晚于开始时间，且两者都在原片时长内。',!ok);
    update();
    if (seek && canPreview && ok) player.currentTime = Math.min(player.duration, Number(value));
  }
  for (const side of ['start','end']) {
    get(side).addEventListener('input',() => edit(side,get(side).value));
    get(side + '-range').addEventListener('input',event => {
      const other = get(side === 'start' ? 'end' : 'start').valueAsNumber;
      let value = Number(event.target.value);
      if (Number.isFinite(other)) value = side === 'start' ? Math.min(value,other - .001) : Math.max(value,other + .001);
      edit(side,seconds(Math.min(duration,Math.max(0,value))));
    });
    get('set-' + side).onclick = () => edit(side,seconds(player.currentTime),false);
  }
  get('preview').onclick = async () => {
    if (previewing) { stopPreview(); return; }
    const [start,end] = bounds();
    if (!canPreview || !valid(start,end)) return;
    player.currentTime = start;
    previewing = true; get('preview').textContent = '暂停预览'; status();
    const tick = () => {
      if (!previewing) return;
      if (!player.seeking && player.currentTime >= end) { stopPreview(); player.currentTime = end; return; }
      segmentFrame = requestAnimationFrame(tick);
    };
    try { await player.play(); tick(); } catch { stopPreview(); status('无法播放预览，仍可按时间导出。',true); }
  };
  player.addEventListener('pause',() => stopPreview(false));
  get('export').onclick = () => {
    const [start,end] = bounds();
    if (busy || !source || !valid(start,end)) return;
    stopPreview(); player.pause(); clearResult(); busy = true; update();
    get('progress').removeAttribute('value'); status('正在启动裁剪引擎…'); run('export');
  };
  get('cancel').onclick = () => { terminate(); busy = false; update(); status('已取消导出，可重新选择时间。'); };
  get('pick').onclick = get('replace').onclick = () => picker.click();
  picker.onchange = () => { select(picker.files[0]); picker.value = ''; };
  for (const event of ['dragover','dragleave','drop']) card.addEventListener(event,e => {
    e.preventDefault();
    card.classList.toggle('vt-drag',event === 'dragover' && !busy);
    if (event === 'drop') select(e.dataTransfer.files[0]);
  });
})();
