import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'missav-enhancer.user.js'), 'utf8');

function assert(condition, message) {
    if (!condition) throw new Error(message);
    console.log('ok', message);
}

// 源码级断言：默认开启、面板开关、document-start 安装、触摸轻点判定
assert(/noPreviewAutoplay:\s*true/.test(source), '禁止 123AV 列表预览自动播放默认开启');
assert(source.includes('id="mve-no-preview-autoplay"'), '设置面板包含禁止预览自动播放开关');
assert(source.includes("safe('123av-preview-guard', init123avPreviewGuard)"), '预览守卫在 DOM 就绪前安装');
assert(source.includes("document.addEventListener('touchend', notePreviewTouchEnd, true)"), '触摸轻点在 touchend 判定，避免 touchstart 误触发');

const start = source.indexOf('    function is123avVideoDetailPage()');
const end = source.indexOf('    /* ================================================================\n     * 模块五 titles', start);
if (start < 0 || end < 0) throw new Error('无法提取 123AV 预览守卫模块');
const snippet = source.slice(start, end);

function createHarness(pathname = '/cn') {
    const listeners = {};
    const videos = [];
    const document = {
        addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
        querySelectorAll() { return []; },
    };
    document.documentElement = { nodeType: 9 };
    const window = { addEventListener() {} };
    class FakeVideo {
        constructor({ preview = true, id = 'preview-abc' } = {}) {
            this.tagName = 'VIDEO';
            this.paused = false;
            this.autoplay = true;
            this.controls = true;
            this.style = { display: 'block' };
            this.loop = preview;      // 默认即为预览视频
            this.currentSrc = preview ? 'https://x/preview.mp4' : 'https://x/movie.mp4';
            this.src = this.currentSrc;
            this.id = id;
            this.pauseCalls = 0;
            this.removed = [];
            this.parentElement = null;
        }
        contains(other) { return other === this; }
        pause() { this.pauseCalls++; this.paused = true; }
        removeAttribute(name) {
            this.removed.push(name);
            if (name === 'autoplay') this.autoplay = false;
            if (name === 'controls') this.controls = false;
        }
    }
    const config = { noPreviewAutoplay: true };
    const location = { pathname };
    const factory = new Function('SITE', 'location', 'config', 'document', 'window', 'HTMLVideoElement',
        `function isPreviewVideo(v) { return v instanceof HTMLVideoElement && (v.loop || /preview/i.test(v.currentSrc || v.src || '')); }\n${snippet}; return { init123avPreviewGuard, guardPreviewAutoplay, is123avVideoDetailPage };`);
    const api = factory('123av', location, config, document, window, FakeVideo);
    api.init123avPreviewGuard();
    const emit = (type, event) => (listeners[type] || []).forEach((fn) => fn(event));

    function makePreviewVideo(options = {}) {
        const video = new FakeVideo(options);
        const frame = {
            active: true,
            video,
            startCalls: 0,
            stopCalls: 0,
            start() { this.startCalls++; this.active = true; },
            stop() { this.stopCalls++; this.active = false; video.style.display = 'none'; },
        };
        const host = {
            _x_dataStack: [frame],
            parentElement: document.documentElement,
            contains(other) { return other === video || other === target; },
            closest(selector) { return /button|input|select|textarea/.test(selector) ? null : host; },
        };
        const target = {
            parentElement: host,
            closest(selector) { return /button|input|select|textarea/.test(selector) ? null : host; },
        };
        video.parentElement = host;
        videos.push(video);
        return { video, frame, host, target };
    }

    function touchEvent(x, y, id = 1) {
        return {
            isTrusted: true,
            target: null,
            touches: [{ clientX: x, clientY: y, identifier: id }],
            changedTouches: [{ clientX: x, clientY: y, identifier: id }],
            stopImmediatePropagation() {},
        };
    }

    return { api, config, location, listeners, videos, document, FakeVideo, emit, makePreviewVideo, touchEvent };
}

const playEvent = (target, counter) => ({
    target,
    preventDefault() {},
    stopImmediatePropagation() { if (counter) counter.n++; },
});

// 1. 无手势自动播放 → 暂停 + 去 controls + 调 Alpine stop() 隐藏视频，消除原生播放按钮
const auto = createHarness();
const autoCard = auto.makePreviewVideo();
const autoStopped = { n: 0 };
auto.emit('play', playEvent(autoCard.video, autoStopped));
assert(autoCard.video.pauseCalls === 1 && autoCard.video.paused, '非用户手势的预览自动播放立即暂停');
assert(!autoCard.video.autoplay && autoCard.video.removed.includes('autoplay'), '移除预览视频的 autoplay 标记');
assert(autoCard.video.controls === false && autoCard.video.removed.includes('controls'), '移除原生 controls，避免播放按钮浮层');
assert(autoCard.frame.stopCalls === 1 && autoCard.frame.active === false, '调用 Alpine 组件 stop() 退出预览状态');
assert(autoCard.video.style.display === 'none', '自动预览被隐藏，封面不再残留播放按钮');
assert(autoStopped.n === 1, '自动播放事件被截断，不再传给站点逻辑');

// 2. 桌面点按同一卡片 → 加入白名单，允许预览（保留手动）
const manual = createHarness();
const manualCard = manual.makePreviewVideo();
manual.emit('pointerdown', { type: 'pointerdown', isTrusted: true, target: manualCard.target });
manual.emit('play', playEvent(manualCard.video));
assert(manualCard.video.pauseCalls === 0, '用户点按卡片后允许预览播放（保留手动）');
assert(manualCard.frame.stopCalls === 0, '手动预览不会被 Alpine stop() 关掉');

// 3. 触摸：touchstart 被截断，轻点 touchend 才手动 start()
const tap = createHarness();
const tapCard = tap.makePreviewVideo();
let tapBlocked = 0;
const tapStart = tap.touchEvent(10, 10);
tapStart.target = tapCard.target;
tapStart.stopImmediatePropagation = () => { tapBlocked++; };
tap.emit('touchstart', tapStart);
assert(tapBlocked === 1 && tapCard.frame.startCalls === 0, 'touchstart 被截断，滑动列表不会误触发预览');
const tapEnd = tap.touchEvent(12, 11);
tap.emit('touchend', tapEnd);
assert(tapCard.frame.startCalls === 1, '短距离轻点在 touchend 手动触发预览');
tap.emit('play', playEvent(tapCard.video));
assert(tapCard.video.pauseCalls === 0, '触摸轻点触发的预览被放行（Alook 移动端）');

// 4. 触摸滑动不触发预览，随后的自动 play 仍被拦截
const scroll = createHarness();
const scrollCard = scroll.makePreviewVideo();
const scrollStart = scroll.touchEvent(10, 10);
scrollStart.target = scrollCard.target;
scroll.emit('touchstart', scrollStart);
scroll.emit('touchend', scroll.touchEvent(80, 120));
assert(scrollCard.frame.startCalls === 0, '滑动手势不触发手动预览');
scroll.emit('play', playEvent(scrollCard.video));
assert(scrollCard.video.pauseCalls === 1, '滑动后出现的预览播放仍被拦截');

// 5. 脚本合成的假手势不算用户操作
const synthetic = createHarness();
const syntheticCard = synthetic.makePreviewVideo();
synthetic.emit('pointerdown', { type: 'pointerdown', isTrusted: false, target: syntheticCard.target });
synthetic.emit('play', playEvent(syntheticCard.video));
assert(syntheticCard.video.pauseCalls === 1, '脚本模拟点击不被误认为手动预览');

// 6. 非预览视频（loop=false 且 src 无 preview）不拦截，避免误伤
const main = createHarness();
const mainVideo = new main.FakeVideo({ preview: false, id: 'player' });
main.videos.push(mainVideo);
main.emit('play', playEvent(mainVideo));
assert(mainVideo.pauseCalls === 0, '非预览视频不被拦截');

// 7. 视频详情页不拦截（跳过守卫）
const detail = createHarness('/cn/v/fc2-ppv-5014622');
const detailCard = detail.makePreviewVideo();
assert(detail.api.is123avVideoDetailPage(), '详情页判定生效');
detail.emit('play', playEvent(detailCard.video));
assert(detailCard.video.pauseCalls === 0, '视频详情页主播放器不受预览守卫影响');

// 8. 关闭配置后恢复站点行为
const disabled = createHarness();
const disabledCard = disabled.makePreviewVideo();
disabled.config.noPreviewAutoplay = false;
disabled.emit('play', playEvent(disabledCard.video));
assert(disabledCard.video.pauseCalls === 0 && disabledCard.video.autoplay, '关闭设置后恢复站点预览行为');

// 9. 重复初始化不重复安装监听
const idem = createHarness();
const before = idem.listeners.play.length;
const beforeTouch = idem.listeners.touchstart.length;
idem.api.init123avPreviewGuard();
assert(idem.listeners.play.length === before && idem.listeners.touchstart.length === beforeTouch,
    '重复初始化不会重复安装监听');

console.log('123AV 列表预览自动播放拦截夹具全部通过');
