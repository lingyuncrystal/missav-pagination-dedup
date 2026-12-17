import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'missav-enhancer.user.js'), 'utf8');

function assert(condition, message) {
    if (!condition) throw new Error(message);
    console.log('ok', message);
}

// 源码级断言：默认开启、面板开关、document-start 安装
assert(/noPreviewAutoplay:\s*true/.test(source), '禁止 123AV 列表预览自动播放默认开启');
assert(source.includes('id="mve-no-preview-autoplay"'), '设置面板包含禁止预览自动播放开关');
assert(source.includes("safe('123av-preview-guard', init123avPreviewGuard)"), '预览守卫在 DOM 就绪前安装');

const start = source.indexOf('    function is123avVideoDetailPage()');
const end = source.indexOf('    /* ================================================================\n     * 模块五 titles', start);
if (start < 0 || end < 0) throw new Error('无法提取 123AV 预览守卫模块');
const snippet = source.slice(start, end);

function createHarness(pathname = '/cn') {
    const listeners = {};
    const videos = [];
    const dataStacks = [];
    const document = {
        addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
        querySelectorAll(selector) { return selector === 'video' ? videos : (selector === '[x-data]' ? dataStacks : []); },
    };
    const window = { addEventListener() {} };
    class FakeVideo {
        constructor({ preview = true, id = 'preview-abc' } = {}) {
            this.tagName = 'VIDEO';
            this.paused = false;
            this.autoplay = true;
            this.loop = preview;      // 默认即为预览视频
            this.currentSrc = preview ? 'https://x/preview.mp4' : 'https://x/movie.mp4';
            this.src = this.currentSrc;
            this.id = id;
            this.pauseCalls = 0;
            this.removed = [];
            this.contains = (other) => other === this;
        }
        contains(other) { return other === this; }
        pause() { this.pauseCalls++; this.paused = true; }
        removeAttribute(name) { this.removed.push(name); if (name === 'autoplay') this.autoplay = false; }
    }
    const config = { noPreviewAutoplay: true };
    const location = { pathname };
    const factory = new Function('SITE', 'location', 'config', 'document', 'window', 'HTMLVideoElement',
        `function isPreviewVideo(v) { return v instanceof HTMLVideoElement && (v.loop || /preview/i.test(v.currentSrc || v.src || '')); }\n${snippet}; return { init123avPreviewGuard, guardPreviewAutoplay, is123avVideoDetailPage };`);
    const api = factory('123av', location, config, document, window, FakeVideo);
    api.init123avPreviewGuard();
    const emit = (type, event) => (listeners[type] || []).forEach((fn) => fn(event));
    return { api, config, location, listeners, videos, dataStacks, FakeVideo, emit };
}

// 1. 无手势的自动预览播放 → 立即暂停 + 移除 autoplay + 事件不再传播
const auto = createHarness();
const autoVideo = new auto.FakeVideo();
auto.videos.push(autoVideo);
let stopped = 0;
auto.emit('play', { target: autoVideo, preventDefault() {}, stopImmediatePropagation() { stopped++; } });
assert(autoVideo.pauseCalls === 1 && autoVideo.paused, '非用户手势的预览自动播放立即暂停');
assert(!autoVideo.autoplay && autoVideo.removed.includes('autoplay'), '移除预览视频的 autoplay 标记');
assert(stopped === 1, '自动播放事件被截断，不再传给站点逻辑');

// 2. 还原封面：从 Alpine holdPreviews 移除该预览 id
const cover = createHarness();
const coverVideo = new cover.FakeVideo({ id: 'preview-xyz' });
cover.videos.push(coverVideo);
const frame = { holdPreviews: ['xyz', 'other'] };
cover.dataStacks.push({ _x_dataStack: [frame] });
cover.emit('play', { target: coverVideo, preventDefault() {}, stopImmediatePropagation() {} });
assert(frame.holdPreviews.length === 1 && frame.holdPreviews[0] === 'other', '从 holdPreviews 移除当前预览 id，还原封面图');

// 3. 用户点按同一卡片 → 加入白名单，允许预览（保留手动）
const manual = createHarness();
const card = { contains: (v) => v === manualVideo, closest: (s) => (s.includes('card') ? card : card) };
const manualVideo = new manual.FakeVideo();
manualVideo.contains = (o) => o === card;
manual.emit('pointerdown', { type: 'pointerdown', isTrusted: true, target: card });
manual.emit('play', { target: manualVideo, preventDefault() {}, stopImmediatePropagation() {} });
assert(manualVideo.pauseCalls === 0, '用户点按卡片后允许预览播放（保留手动）');

// 4. 触摸手势同样放行（Alook 移动端）
const touch = createHarness();
const touchCard = { contains: (v) => v === touchVideo, closest: () => touchCard };
const touchVideo = new touch.FakeVideo();
touchVideo.contains = (o) => o === touchCard;
touch.emit('touchstart', { type: 'touchstart', isTrusted: true, target: touchCard });
touch.emit('playing', { target: touchVideo, preventDefault() {}, stopImmediatePropagation() {} });
assert(touchVideo.pauseCalls === 0, '触摸手势触发的预览被放行（Alook 移动端）');

// 5. 脚本合成的假手势不算用户操作
const synthetic = createHarness();
const syntheticVideo = new synthetic.FakeVideo();
synthetic.videos.push(syntheticVideo);
synthetic.emit('pointerdown', { type: 'pointerdown', isTrusted: false, target: syntheticVideo });
synthetic.emit('play', { target: syntheticVideo, preventDefault() {}, stopImmediatePropagation() {} });
assert(syntheticVideo.pauseCalls === 1, '脚本模拟点击不被误认为手动预览');

// 6. 非预览视频（loop=false 且 src 无 preview）不拦截，避免误伤
const main = createHarness();
const mainVideo = new main.FakeVideo({ preview: false, id: 'player' });
main.videos.push(mainVideo);
main.emit('play', { target: mainVideo, preventDefault() {}, stopImmediatePropagation() {} });
assert(mainVideo.pauseCalls === 0, '非预览视频不被拦截');

// 7. 视频详情页不拦截（跳过守卫）
const detail = createHarness('/cn/v/fc2-ppv-5014622');
const detailVideo = new detail.FakeVideo();
detail.videos.push(detailVideo);
assert(detail.api.is123avVideoDetailPage(), '详情页判定生效');
detail.emit('play', { target: detailVideo, preventDefault() {}, stopImmediatePropagation() {} });
assert(detailVideo.pauseCalls === 0, '视频详情页主播放器不受预览守卫影响');

// 8. 关闭配置后恢复站点行为
const disabled = createHarness();
disabled.config.noPreviewAutoplay = false;
const disabledVideo = new disabled.FakeVideo();
disabled.videos.push(disabledVideo);
disabled.emit('play', { target: disabledVideo, preventDefault() {}, stopImmediatePropagation() {} });
assert(disabledVideo.pauseCalls === 0 && disabledVideo.autoplay, '关闭设置后恢复站点预览行为');

// 9. 重复初始化不重复安装监听
const idem = createHarness();
const before = idem.listeners.play.length;
idem.api.init123avPreviewGuard();
assert(idem.listeners.play.length === before, '重复初始化不会重复安装监听');

console.log('123AV 列表预览自动播放拦截夹具全部通过');
