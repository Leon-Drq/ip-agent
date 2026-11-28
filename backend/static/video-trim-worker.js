/* Each job has its own worker. Terminating the worker cancels FFmpeg and releases its memory. */
'use strict';
self.onmessage = async ({data}) => {
  const {file, action, start, end} = data;
  try {
    const engine = new URL('video-trim-engine/ffmpeg-core.js?v=0.12.10', self.location.href);
    importScripts(engine.href);
    const wasmURL = new URL('ffmpeg-core.wasm?v=0.12.10', engine).href;
    const core = await createFFmpegCore({mainScriptUrlOrBlob: engine.href + '#' + btoa(JSON.stringify({wasmURL}))});
    const fs = core.FS;
    fs.mkdir('/input');
    // WORKERFS reads slices on demand. Long source files are never copied wholesale into Wasm.
    fs.mount(fs.filesystems.WORKERFS, {blobs:[{name:'original', data:file}]}, '/input');
    const input = '/input/original';
    if (action === 'probe') {
      const output = [];
      core.setLogger(({type,message}) => { if (type === 'stdout') output.push(message); });
      const rc = core.ffprobe('-v','error','-show_entries','format=duration:stream=codec_type,duration',
        '-of','json',input);
      // The single-thread core can leave ret at -1 after a successful ffprobe.
      let info;
      try { info = JSON.parse(output.join('\n')); } catch { /* missing probe output */ }
      if (rc > 0 || !info) throw new Error('读取视频失败，请检查文件是否完整。');
      const track = info.streams?.find(stream => stream.codec_type === 'video');
      const duration = Number(info.format?.duration) || Number(track?.duration);
      if (!track || !Number.isFinite(duration) || duration <= 0) throw new Error('文件中没有可裁剪的视频轨道或时长。');
      self.postMessage({type:'metadata',duration});
      return;
    }
    if (action !== 'export' || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) throw new Error('请选择有效的起止时间。');
    const length = end - start;
    let previous = -1;
    core.setProgress(({time}) => {
      const percent = Math.max(0,Math.min(99,Math.floor(time / 10000 / length)));
      if (percent > previous) { previous = percent; self.postMessage({type:'progress',percent}); }
    });
    self.postMessage({type:'progress',percent:0});
    const rc = core.exec('-hide_banner','-loglevel','error','-ss',start.toFixed(3),'-i',input,
      '-t',length.toFixed(3),'-map','0:V:0','-map','0:a:0?','-sn','-dn',
      '-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2','-c:v','libx264','-threads','1','-preset','ultrafast',
      '-crf','18','-pix_fmt','yuv420p','-c:a','aac','-b:a','160k','-movflags','+faststart','/clip.mp4');
    if (rc !== 0) throw new Error('导出失败。请检查原片是否完整，或缩短所选片段后重试。');
    const output = fs.readFile('/clip.mp4');
    if (output.length < 32) throw new Error('没有生成有效的视频。');
    self.postMessage({type:'done',bytes:output},[output.buffer]);
  } catch (error) {
    let message = error?.message || '';
    if (/memory|allocation|bounds|abort|out of/i.test(message)) message = '当前设备内存不足，请缩短片段或使用电脑浏览器重试。';
    else if (!/[\u4e00-\u9fff]/.test(message)) message = '无法加载或运行裁剪引擎，请刷新页面后重试。';
    self.postMessage({type:'error',message});
  }
};
