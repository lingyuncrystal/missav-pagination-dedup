import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'missav-enhancer.user.js'), 'utf8');

function assert(condition, message) {
    if (!condition) throw new Error(message);
    console.log('ok', message);
}

assert(/getavLongPreview:\s*true/.test(source), 'GetAV 长预览默认开启');
assert(source.includes('id="mve-getav-long-preview"'), '设置面板包含长预览开关');
assert(source.includes("safe('getav-long-preview', initGetavLongPreview)"), '长预览在 DOM 就绪前安装监听');

const start = source.indexOf('    const GETAV_LONG_PREVIEW_SECONDS = 60;');
const end = source.indexOf('    /* ================================================================\n     * 模块五 titles', start);
if (start < 0 || end < 0) throw new Error('无法提取 GetAV 长预览模块');
const snippet = source.slice(start, end);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function createHarness(options = {}) {
    const listeners = {};
    const videos = [];
    const scripts = [];
    const cache = options.cache || {};
    const saves = [];
    const calls = [];
    let apiImpl = options.apiImpl || (async () => { throw new Error('未配置接口'); });
    const document = {
        body: {},
        documentElement: {},
        addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
        querySelectorAll(selector) { return selector === 'video' ? videos : []; },
        createElement(tag) {
            if (tag !== 'script') throw new Error('意外创建元素 ' + tag);
            return {};
        },
        head: {
            appendChild(script) {
                scripts.push(script);
                if (options.hlsError) script.onerror();
                else {
                    window.Hls = options.Hls;
                    script.onload();
                }
            },
        },
    };
    const window = {};
    class FakeVideo {
        constructor(slug = 'mida-902') {
            this.tagName = 'VIDEO';
            this.src = 'https://static.worldstatic.com/sprites/videos/' + slug.toUpperCase() + '_preview.mp4';
            this.currentSrc = this.src;
            this.loop = true;
            this.paused = true;
            this.currentTime = 0;
            this.isConnected = true;
            this.pauseCalls = 0;
            this.playCalls = 0;
            this.loadCalls = 0;
            const link = { href: '/zh/videos/' + slug, getAttribute() { return this.href; } };
            const card = {
                parentElement: document.body,
                matches() { return false; },
                querySelector(selector) { return selector.includes('/videos/') ? link : null; },
            };
            this.parentElement = card;
            videos.push(this);
        }
        getAttribute(name) { return name === 'src' ? this.src : null; }
        matches() { return false; }
        querySelector() { return null; }
        canPlayType() { return options.nativeHls ? 'maybe' : ''; }
        pause() {
            this.pauseCalls++;
            this.paused = true;
            emit('pause', { target: this });
        }
        play() {
            this.playCalls++;
            this.paused = false;
            emit('play', { target: this });
            return Promise.resolve();
        }
        load() { this.loadCalls++; }
    }
    const config = { getavLongPreview: true };
    const location = { pathname: '/zh', origin: 'https://getav.net' };
    const emit = (type, event) => (listeners[type] || []).slice().forEach((fn) => fn(event));
    const factory = new Function(
        'SITE', 'location', 'config', 'document', 'window', 'unsafeWindow', 'HTMLVideoElement',
        'cache', 'saveCache', 'fetchMankoApi', 'log',
        `function baseCodeFromSlug(raw) { return String(raw || '').replace(/-(chinese-subtitle|english-subtitle|uncensored-leaked|uncensored-leak|uncensored)$/i, ''); }
         function slugFromHref(href) { const parts = new URL(href, location.origin).pathname.split('/').filter(Boolean); return baseCodeFromSlug((parts[parts.length - 1] || '').toLowerCase()); }
         function isGetavVideoDetailPage() { return /\\/videos\\//.test(location.pathname); }
         function isPreviewVideo(v) { return v instanceof HTMLVideoElement && (v.loop || /preview/i.test(v.currentSrc || v.src || '')); }
         ${snippet};
         return { initGetavLongPreview, fetchMissavLongPreview, mankoRowMatchesLongPreview,
             validMissavLongPreviewUrl, getState: (video) => getavLongPreviewStates.get(video),
             getScriptPromise: () => getavHlsLibraryPromise };`
    );
    const api = factory(
        'getav', location, config, document, window, window, FakeVideo,
        cache, (value) => saves.push(JSON.parse(JSON.stringify(value))),
        async (path) => { calls.push(path); return apiImpl(path); }, () => {}
    );
    api.initGetavLongPreview();
    return {
        api, cache, saves, calls, videos, scripts, config, location, FakeVideo, emit,
        setApi(fn) { apiImpl = fn; },
        searchAndDetail(detailUrl = 'https://c.surrit.com/id/720p/video.m3u8') {
            apiImpl = async (path) => path.includes('/search?')
                ? [{ _id: 'exact', title: 'MIDA-902 示例' }]
                : { missav_video: detailUrl };
        },
    };
}

class FakeHls {
    static Events = { MEDIA_ATTACHED: 'attached', MANIFEST_PARSED: 'manifest', ERROR: 'error' };
    static isSupported() { return true; }
    constructor() {
        this.handlers = {};
        this.destroyed = false;
        this.loadedSource = null;
        FakeHls.instances.push(this);
    }
    on(name, fn) { (this.handlers[name] ||= []).push(fn); }
    emit(name, data) { (this.handlers[name] || []).forEach((fn) => fn({}, data)); }
    attachMedia(video) { this.video = video; this.emit(FakeHls.Events.MEDIA_ATTACHED); }
    loadSource(url) { this.loadedSource = url; }
    destroy() { this.destroyed = true; }
}
FakeHls.instances = [];

// 番号与 URL 校验
{
    const h = createHarness();
    assert(h.api.mankoRowMatchesLongPreview({ title: 'MIDA-902 示例' }, 'mida-902'), '搜索结果按番号精确匹配');
    assert(h.api.mankoRowMatchesLongPreview({ title_display_name: [{ title: 'mida_902' }] }, 'mida-902'), '番号分隔符规范化后匹配');
    assert(!h.api.mankoRowMatchesLongPreview({ title: 'MIDA-903' }, 'mida-902'), '相近番号不会误匹配');
    assert(h.api.validMissavLongPreviewUrl('https://c.surrit.com/id/720p/video.m3u8?x=1'), '接受 surrit HTTPS M3U8');
    for (const bad of ['http://c.surrit.com/id/video.m3u8', 'https://surrit.com.evil.test/id/video.m3u8', 'https://c.surrit.com/id/preview.mp4']) {
        assert(h.api.validMissavLongPreviewUrl(bad) === null, '拒绝不合规预览地址 ' + bad);
    }
}

// 精确行、两条候选、正负缓存及网络异常
{
    const h = createHarness();
    h.setApi(async (path) => path.includes('/search?') ? [
        { _id: 'wrong', title: 'MIDA-903' },
        { _id: 'first', title: 'MIDA-902' },
        { _id: 'second', title: 'mida-902' },
    ] : path.endsWith('/first') ? { missav_video: '' } : { missav_video: 'https://d.surrit.com/id/video.m3u8' });
    const url = await h.api.fetchMissavLongPreview('mida-902');
    assert(url === 'https://d.surrit.com/id/video.m3u8', '第一条无流时检查第二条同番号记录');
    assert(!h.calls.some((path) => path.endsWith('/wrong')), '绝不请求相近番号的第一条兜底结果');
    assert(h.cache['mida-902'].missavLongPreview === url && h.saves.length === 1, '成功结果写入 24 小时缓存');
    const count = h.calls.length;
    assert(await h.api.fetchMissavLongPreview('mida-902') === url && h.calls.length === count, '新鲜正缓存命中后零请求');
}
{
    const h = createHarness();
    h.setApi(async () => [{ _id: 'none', title: 'OTHER-001' }]);
    assert(await h.api.fetchMissavLongPreview('mida-902') === null, '无精确匹配返回空');
    assert(h.cache['mida-902'].missavLongPreviewMiss > 0 && h.saves.length === 1, '明确未命中写负缓存');
    const count = h.calls.length;
    await h.api.fetchMissavLongPreview('mida-902');
    assert(h.calls.length === count, '新鲜负缓存命中后零请求');
}
{
    const h = createHarness();
    h.setApi(async () => { throw new Error('offline'); });
    assert(await h.api.fetchMissavLongPreview('mida-902') === null, '网络异常安全返回空');
    assert(!h.cache['mida-902'] && h.saves.length === 0, '网络异常不写负缓存');
}

// 只有用户触发 play 才查询；桌面按需加载 hls.js；60 秒停止并重播
{
    FakeHls.instances = [];
    const h = createHarness({ Hls: FakeHls });
    assert(h.calls.length === 0 && h.scripts.length === 0, '初始化不查询接口也不加载 hls.js');
    const video = new h.FakeVideo();
    h.searchAndDetail();
    video.play();
    video.play(); // 加载期间重复 play 不重复查询
    await tick(); await tick();
    const state = h.api.getState(video);
    assert(h.calls.filter((path) => path.includes('/search?')).length === 1, '重复 play 共享同一次加载');
    assert(h.scripts.length === 1 && h.scripts[0].src.includes('hls.js@1'), '点击后才动态加载 hls.js');
    assert(state.mode === 'external' && state.hls.loadedSource.includes('surrit.com'), '桌面预览切换到 MissAV HLS');
    state.hls.emit(FakeHls.Events.MANIFEST_PARSED);
    h.emit('playing', { target: video });
    video.currentTime = 60;
    h.emit('timeupdate', { target: video });
    assert(video.paused && state.done, '外部流播放到 60 秒立即停止');
    video.play();
    assert(!video.paused && !state.done && video.currentTime === 0, '再次主动播放从 0 重播');
    h.emit('playing', { target: video });
    video.pause();
}

// 原生 HLS 不加载 hls.js
{
    const h = createHarness({ nativeHls: true, Hls: FakeHls });
    const video = new h.FakeVideo();
    h.searchAndDetail();
    video.play();
    await tick(); await tick();
    const state = h.api.getState(video);
    assert(state.mode === 'external' && video.src.includes('.m3u8') && h.scripts.length === 0, '原生 HLS 直接播放且不加载 hls.js');
    h.emit('playing', { target: video });
    video.pause();
}

// 异步查询期间暂停/离开，旧请求不得恢复播放
{
    let resolveSearch;
    const h = createHarness();
    h.setApi(async (path) => {
        if (path.includes('/search?')) return new Promise((resolve) => { resolveSearch = resolve; });
        return { missav_video: 'https://d.surrit.com/id/video.m3u8' };
    });
    const video = new h.FakeVideo();
    video.play();
    h.emit('pause', { target: video });
    resolveSearch([{ _id: 'exact', title: 'MIDA-902' }]);
    await tick(); await tick();
    const state = h.api.getState(video);
    assert(state.mode === 'original' && video.paused && video.playCalls === 1, '异步期间暂停后旧请求不会恢复播放');
    assert(video.src.includes('_preview.mp4') && !state.hls, '异步取消保留原预览且不残留 Hls 实例');
}

//  fatal 媒体错误恢复原短片、销毁 Hls，回退播放不再次增强
{
    FakeHls.instances = [];
    const h = createHarness({ Hls: FakeHls });
    const video = new h.FakeVideo();
    h.searchAndDetail();
    video.play();
    await tick(); await tick();
    const state = h.api.getState(video);
    const hls = state.hls;
    hls.emit(FakeHls.Events.MANIFEST_PARSED);
    h.emit('playing', { target: video });
    const calls = h.calls.length;
    hls.emit(FakeHls.Events.ERROR, { fatal: true });
    await tick();
    assert(hls.destroyed, '回退时销毁 Hls 实例');
    assert(state.failed && state.mode === 'original' && video.src.includes('_preview.mp4') && video.loop, '媒体错误恢复原 MP4 与 loop');
    assert(!video.paused && h.calls.length === calls, '原预览恢复播放且不会再次进入增强');
    video.pause();
}

// 暂停后到达的 fatal 错误也销毁实例，但不得擅自恢复播放
{
    FakeHls.instances = [];
    const h = createHarness({ Hls: FakeHls });
    const video = new h.FakeVideo();
    h.searchAndDetail();
    video.play();
    await tick(); await tick();
    const state = h.api.getState(video);
    const hls = state.hls;
    hls.emit(FakeHls.Events.MANIFEST_PARSED);
    h.emit('playing', { target: video });
    video.pause();
    hls.emit(FakeHls.Events.ERROR, { fatal: true });
    assert(hls.destroyed && state.mode === 'original' && video.paused, '暂停后的 fatal 错误清理资源且不自动播放');
}

// 查询失败恢复原短片
{
    const h = createHarness({ nativeHls: true });
    h.setApi(async () => { throw new Error('offline'); });
    const video = new h.FakeVideo();
    video.play();
    await tick(); await tick();
    const state = h.api.getState(video);
    assert(state.failed && video.src.includes('_preview.mp4') && !video.paused, '查询失败自动恢复原预览');
    video.pause();
}

// 新预览开播会暂停旧预览
{
    const h = createHarness({ nativeHls: true });
    h.searchAndDetail();
    const first = new h.FakeVideo('mida-902');
    const second = new h.FakeVideo('mida-902');
    first.play();
    await tick(); await tick();
    h.emit('playing', { target: first });
    second.play();
    await tick(); await tick();
    assert(first.paused && !h.api.getState(first).wantPlay, '新视频开播后旧视频暂停');
    assert(!second.paused && h.api.getState(second).mode === 'external', '只保留当前视频播放');
    h.emit('playing', { target: second });
    second.pause();
}

console.log('GetAV MissAV 60 秒长预览夹具全部通过');
