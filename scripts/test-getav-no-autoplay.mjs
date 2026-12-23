import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../missav-enhancer.user.js', import.meta.url), 'utf8');
assert.doesNotMatch(source, /getavNoAutoplay|mve-getav-no-autoplay|guardGetavAutoplay|initGetavNoAutoplay|applyGetavNoAutoplay/);
assert.match(source, /function isGetavVideoDetailPage/);
assert.match(source, /id="mve-getav-long-preview"/);
assert.match(source, /id="mve-no-preview-autoplay"/);
console.log('GetAV 详情自动播放拦截及设置已移除，列表预览功能保留');
