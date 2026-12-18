import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'missav-enhancer.user.js'), 'utf8');

function assert(condition, message) {
    if (!condition) throw new Error(message);
    console.log('ok', message);
}

assert(/getavLongPreview:\s*true/.test(source), 'GetAV MissAV 预览默认开启');
assert(source.includes('id="mve-getav-long-preview"'), '设置面板保留预览开关');
assert(source.includes('GetAV 封面改用 MissAV MP4 预览'), '设置文案不再承诺 60 秒长预览');
assert(source.includes("safe('getav-long-preview', initGetavLongPreview)"), '预览在 DOM 就绪前安装监听');

const start = source.indexOf('    const getavLongPreviewStates = new WeakMap();');
const end = source.indexOf('    /* ================================================================\n     * 模块五 titles', start);
if (start < 0 || end < 0) throw new Error('无法提取 GetAV MissAV 预览模块');
const snippet = source.slice(start, end);
assert(!snippet.includes('fetchMankoApi') && !snippet.includes('fetch('), '换源不依赖 Manko 或其他接口');
assert(!snippet.includes('Hls') && !snippet.includes('hls.js'), 'MP4 预览不再加载 hls.js');
assert(!snippet.includes('GETAV_LONG_PREVIEW_SECONDS') && !snippet.includes('timeupdate'), '不在 60 秒截停预览');

function createHarness() {
    const listeners = {};
    const videos = [];
    const document = {
        body: {},
        addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
        querySelectorAll(selector) { return selector === 'video' ? videos : []; },
        createElement() { throw new Error('MP4 模式不应创建脚本或媒体元素'); },
    };
    class FakeVideo {
        constructor(slug = 'mida-902', text = '无码字幕 ' + slug.toUpperCase()) {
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
                textContent: text,
                matches() { return false; },
                querySelector(selector) { return selector.includes('/videos/') ? link : null; },
            };
            this.parentElement = card;
            this.textContent = '';
            videos.push(this);
        }
        getAttribute(name) { return name === 'src' ? this.src : null; }
        matches() { return false; }
        querySelector() { return null; }
        pause() {
            this.pauseCalls++;
            this.paused = true;
            emit('pause', { target: this });
        }
        play() {
            this.playCalls++;
            const requestedSrc = this.src;
            this.paused = false;
            emit('play', { target: this });
            if (this.rejectSources && this.rejectSources.has(requestedSrc)) {
                this.paused = true;
                return Promise.reject(Object.assign(new Error('Unsupported media source'), { name: 'NotSupportedError' }));
            }
            return Promise.resolve();
        }
        load() { this.loadCalls++; }
    }
    const config = { getavLongPreview: true };
    const location = { pathname: '/zh', origin: 'https://getav.net' };
    const emit = (type, event) => {
        for (const fn of (listeners[type] || []).slice()) {
            fn(event);
            if (event && event.__stopped) break;
        }
    };
    const factory = new Function(
        'SITE', 'location', 'config', 'document', 'HTMLVideoElement',
        `function baseCodeFromSlug(raw) { return String(raw || '').replace(/-(chinese-subtitle|english-subtitle|uncensored-leaked|uncensored-leak|uncensored)$/i, ''); }
         function slugFromHref(href) { const parts = new URL(href, location.origin).pathname.split('/').filter(Boolean); return baseCodeFromSlug((parts[parts.length - 1] || '').toLowerCase()); }
         function isGetavVideoDetailPage() { return /\\/videos\\//.test(location.pathname); }
         function isPreviewVideo(v) { return v instanceof HTMLVideoElement && (v.loop || /preview/i.test(v.currentSrc || v.src || '')); }
         ${snippet};
         return { initGetavLongPreview, buildMissavPreviewUrls, validMissavPreviewUrl,
             getState: (video) => getavLongPreviewStates.get(video) };`
    );
    const api = factory('getav', location, config, document, FakeVideo);
    api.initGetavLongPreview();
    return { api, videos, config, location, FakeVideo, emit, document };
}

// 只接受用户指定的 d.surrit.com MP4 形式
{
    const h = createHarness();
    const example = 'https://d.surrit.com/mide-646-uncensored-leak/preview.mp4';
    assert(h.api.validMissavPreviewUrl(example) === example, '接受用户给出的 MissAV MP4 地址形式');
    for (const bad of [
        'http://d.surrit.com/mide-646-uncensored-leak/preview.mp4',
        'https://c.surrit.com/mide-646-uncensored-leak/preview.mp4',
        'https://d.surrit.com/mide-646-uncensored-leak/video.m3u8',
        'https://d.surrit.com.evil.test/mide-646/preview.mp4',
    ]) assert(h.api.validMissavPreviewUrl(bad) === null, '拒绝不合规地址 ' + bad);
}

// 按卡片版本生成候选顺序
{
    const h = createHarness();
    const uncensored = new h.FakeVideo('mida-902', '无码字幕 MIDA-902');
    const subtitle = new h.FakeVideo('mide-646', '中文字幕 MIDE-646');
    const regular = new h.FakeVideo('abc-123', 'ABC-123');
    assert(h.api.buildMissavPreviewUrls(uncensored, 'mida-902')[0] ===
        'https://d.surrit.com/mida-902-uncensored-leak/preview.mp4', '无码卡优先 uncensored-leak');
    assert(h.api.buildMissavPreviewUrls(subtitle, 'mide-646')[0] ===
        'https://d.surrit.com/mide-646-chinese-subtitle/preview.mp4', '字幕卡优先 chinese-subtitle');
    assert(h.api.buildMissavPreviewUrls(regular, 'abc-123')[0] ===
        'https://d.surrit.com/abc-123/preview.mp4', '普通卡优先原始番号');
}

// play 后立即同步换成 MP4，保留 loop，不查询也不限制 60 秒
{
    const h = createHarness();
    const video = new h.FakeVideo();
    video.play();
    const state = h.api.getState(video);
    assert(video.src === 'https://d.surrit.com/mida-902-uncensored-leak/preview.mp4', '无码封面立即换成对应 MissAV MP4');
    assert(state.mode === 'external' && video.loop && !video.paused, '保留原站 loop 并继续播放');
    const loads = video.loadCalls;
    video.play();
    assert(video.loadCalls === loads && state.candidateIndex === 0, '重复 play 不重复换源');
    h.emit('playing', { target: video });
    video.currentTime = 61;
    h.emit('timeupdate', { target: video });
    assert(!video.paused && video.currentTime === 61 && state.mode === 'external', '超过 60 秒也不会被脚本截停');
    video.pause();
}

// 某个 MissAV 版本不存在时顺序尝试，全部失败恢复原 MP4
{
    const h = createHarness();
    const video = new h.FakeVideo();
    video.play();
    const state = h.api.getState(video);
    h.emit('error', { target: video });
    assert(state.candidateIndex === 1 && video.src.includes('-chinese-subtitle/preview.mp4'), '无码地址失败后尝试字幕版');
    h.emit('error', { target: video });
    assert(state.candidateIndex === 2 && video.src === 'https://d.surrit.com/mida-902/preview.mp4', '字幕地址失败后尝试原始番号');
    h.emit('error', { target: video });
    assert(state.failed && state.mode === 'original' && video.src.includes('static.worldstatic.com'), '全部版本失败后恢复原 MP4');
    assert(video.loop && !video.paused, '恢复原预览的 loop 和播放状态');
    video.pause();
}

// SNOS-006 没有无码版：play() 直接拒绝时也要继续尝试实际存在的字幕版
{
    const h = createHarness();
    const video = new h.FakeVideo('snos-006', '无码 SNOS-006');
    video.rejectSources = new Set(['https://d.surrit.com/snos-006-uncensored-leak/preview.mp4']);
    video.play();
    await Promise.resolve();
    const state = h.api.getState(video);
    assert(state.candidateIndex === 1 &&
        video.src === 'https://d.surrit.com/snos-006-chinese-subtitle/preview.mp4',
    '首个地址 play() 拒绝后继续尝试 SNOS-006 字幕版');
    assert(!state.failed && state.mode === 'external' && !video.paused, '有效候选不会因首个 404 被提前恢复原预览');
    video.pause();
}

// 外部预览暂停后继续播放，不重置片源
{
    const h = createHarness();
    const video = new h.FakeVideo();
    video.play();
    h.emit('playing', { target: video });
    video.pause();
    const src = video.src;
    const state = h.api.getState(video);
    video.play();
    assert(video.src === src && state.mode === 'external' && !video.paused, '暂停后恢复同一 MissAV 预览');
    video.pause();
}

// 新预览开播会暂停旧预览
{
    const h = createHarness();
    const first = new h.FakeVideo('mida-902');
    const second = new h.FakeVideo('mida-902');
    first.play();
    h.emit('playing', { target: first });
    second.play();
    assert(first.paused && !h.api.getState(first).wantPlay, '新视频开播后旧视频暂停');
    assert(!second.paused && second.src.includes('d.surrit.com'), '只保留当前 MissAV 预览播放');
    h.emit('playing', { target: second });
    second.pause();
}

// GetAV 的 React 会在媒体 error 时卸载预览节点：脚本必须拦截候选错误，
// 否则首个 404 后节点被移除，后续候选和恢复原预览都收不到 error
{
    const h = createHarness();
    let siteErrorCalls = 0;
    h.document.addEventListener('error', () => { siteErrorCalls++; });
    const video = new h.FakeVideo('jur-945', 'JUR-945');
    const makeErrorEvent = () => ({
        target: video,
        __stopped: false,
        stopPropagation() { this.__stopped = true; },
        stopImmediatePropagation() { this.__stopped = true; },
    });
    video.play();
    h.emit('error', makeErrorEvent());
    const state = h.api.getState(video);
    assert(siteErrorCalls === 0, '候选 404 错误不传播给 GetAV 的 React 监听');
    assert(state.candidateIndex === 1 && state.mode === 'external', '拦截错误后继续探测下一候选');
    h.emit('error', makeErrorEvent());
    assert(siteErrorCalls === 0 && state.candidateIndex === 2, '连续候选 404 仍由脚本处理');
    h.emit('error', makeErrorEvent());
    assert(state.mode === 'original' && video.src.includes('static.worldstatic.com') && !video.paused,
        '三个候选全部 404 后恢复并播放 GetAV 原预览');
    h.emit('error', makeErrorEvent());
    assert(siteErrorCalls === 1, '恢复原预览后媒体错误交还 GetAV 处理');
    video.pause();
}

console.log('GetAV MissAV MP4 预览夹具全部通过');
