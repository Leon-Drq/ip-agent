// Install the pinned single-thread engine alongside the studio static files.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dest = path.resolve(process.argv[2] || 'backend/static', 'video-trim-engine');
fs.mkdirSync(dest, {recursive:true});
const files = [
  ['@ffmpeg/core','ffmpeg-core.js','b266ab5b952555881dd6310663986994a182acb2b7ff25cf10a25f7a37ac2b21'],
  ['@ffmpeg/core/wasm','ffmpeg-core.wasm','9f57947a5bd530d8f00c5b3f2cb2a3492faa7e5d823315342d6a8656d0a6b7b7']
];
for (const [source,name,sha] of files) {
  const bytes = fs.readFileSync(require.resolve(source));
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== sha) throw new Error('Invalid trim engine: ' + name);
  fs.writeFileSync(path.join(dest,name),bytes);
}
