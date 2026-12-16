import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'missav-enhancer.user.js'), 'utf8');

function assert(condition, message) {
    if (!condition) throw new Error(message);
    console.log('ok', message);
}

function extractFunction(start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    if (from < 0 || to < 0) throw new Error(`无法提取测试目标：${start}`);
    return source.slice(from, to);
}

/* ---------------- 头部与版本 ---------------- */

const header = source.slice(0, source.indexOf('// ==/UserScript=='));
assert(/^\/\/ @version\s+4\.0\.\d+-dev\.\d+$/m.test(header), 'dev 版本号符合 publish-dev.sh 规则');
assert(header.includes('演员中文名') && header.includes('制作商保持原文'),
    '脚本描述明确只翻译演员，制作商保持原文');

/* ---------------- 详情页 Tab ---------------- */

assert(source.includes("const film123avState = { installed: false, active: false, loading: false, observer: null };"),
    '123AV 影片介绍有独立状态机');
assert(source.includes("if (!is123avCnPage()) return '';") && /function film123avSlug\(\)/.test(source),
    '影片介绍只在 123AV /cn 页面激活');

const cnGuardSnippet = extractFunction('    function is123avCnPage()', '    /** 统一日志');
const slugSnippet = extractFunction('    function film123avSlug()', '    function initFilm123avStyles()');
const filmLocation = { pathname: '/cn/v/mida-903-uncensored-leaked' };
const film123avSlug = new Function('SITE', 'location', 'baseCodeFromSlug',
    `${cnGuardSnippet} ${slugSnippet}; return film123avSlug;`)(
    '123av',
    filmLocation,
    (raw) => String(raw || '').replace(/-(chinese-subtitle|english-subtitle|uncensored-leaked|uncensored-leak|uncensored)$/i, '')
);
assert(film123avSlug() === 'mida-903', '详情页番号从 /cn/v/<slug> 提取并剥离版本后缀');
filmLocation.pathname = '/tw/v/mida-903-uncensored-leaked';
assert(film123avSlug() === '', '同页切换到其他语言后不再启用影片介绍');
assert(/pathname\.match\(\/\^\\\/\[a-z-\]\+\\\/v\\\//.test(slugSnippet),
    '番号提取限定 /<语言>/v/ 详情路径');

assert(source.includes('h2.watch__bhead') && source.includes('.watch__info'),
    'Tab 安装定位 123AV 真实 DOM（详情标题 + 信息列表）');
assert(source.includes("filmTab.textContent = '影片介绍'"), '插入的 Tab 文案与 MissAV 一致');
assert(source.includes("panel.id = 'mve-123av-film-panel'"), '影片介绍面板有稳定 id');
assert(source.includes('info.insertAdjacentElement(\'afterend\', panel)'), '介绍面板紧邻详情区块，不落到页脚');
assert(source.includes('initFilmIntroStyles(); // 正文/图片/来源样式与 MissAV 共用'),
    '介绍正文复用 MissAV 同款样式与数据渲染');
assert(source.includes('if (filmIntroState.cache[slug])') && source.includes('loadFilmIntro(slug).then((data) => renderFilmIntro(panel, data))'),
    '点击 Tab 先读缓存，未命中才发请求');
assert(source.includes("initFilm123avTab();"), 'init123avUi 启动影片介绍 Tab');

const activateSnippet = extractFunction('    function activateFilm123avTab(active)', '    function ensureFilm123avTab()');
assert(activateSnippet.includes("document.querySelector('.watch__desc')"), 'Tab 切换逻辑取到简介正文节点');
function stubNode() {
    return { hidden: false, attrs: {}, style: { setProperty(k, v) { this[k] = v; } }, setAttribute(k, v) { this.attrs[k] = v; } };
}
const descStub = stubNode();
const infoStub = stubNode();
const panelStub = stubNode();
const tabButtons = [stubNode(), stubNode()];
tabButtons[0].dataset = { mveTab: 'detail' };
tabButtons[1].dataset = { mveTab: 'film' };
const barStub = { querySelectorAll: () => tabButtons };
const docStub = {
    querySelector: (sel) => ({ '.mve-123av-tabbar': barStub, '.watch__info': infoStub, '.watch__desc': descStub }[sel] || null),
    getElementById: (id) => (id === 'mve-123av-film-panel' ? panelStub : null),
};
const activateFilm123avTab = new Function(
    'film123avState', 'document', 'film123avSlug', 'filmIntroState',
    `${activateSnippet}; return activateFilm123avTab;`
)({ installed: true, active: false, loading: false, observer: null }, docStub, () => '', {});
activateFilm123avTab(true);
assert(descStub.hidden && infoStub.hidden && !panelStub.hidden &&
    descStub.style.display === 'none' && infoStub.style.display === 'none' && panelStub.style.display === 'block',
    '切到影片介绍时简介正文与信息列表一起隐藏，只显示介绍面板');
assert(tabButtons[1].attrs['aria-selected'] === 'true' && tabButtons[0].attrs['aria-selected'] === 'false',
    '切到影片介绍时 Tab 选中态同步更新');
activateFilm123avTab(false);
assert(!descStub.hidden && !infoStub.hidden && panelStub.hidden &&
    descStub.style.display === '' && infoStub.style.display === '',
    '切回详情时简介正文与信息列表一起恢复');

/* ---------------- 演员搜索词与通用解析 ---------------- */

const termSnippet = extractFunction('    function nameSearchTerm(slug)', '    /** 从 GetAV 搜索结果 HTML');
const nameSearchTerm = new Function(`${termSnippet}; return nameSearchTerm;`)();
assert(nameSearchTerm('hikaru-miyanishi') === 'hikaru miyanishi', '演员罗马音 slug 转换为搜索词');
assert(nameSearchTerm('momoe-horikita') === 'momoe horikita', 'IDPC-025 演员 slug 转为通用查询词');

const parseSnippet = extractFunction('    function parseGetavName(html)', '    async function fetchGetavName');
class DOMParserStub {
    parseFromString(html) {
        return {
            querySelector: (sel) => {
                if (sel !== 'h1') return null;
                const match = html.match(/<h1[^>]*>([^<]*)<\/h1>/);
                return match ? { textContent: match[1] } : null;
            },
            querySelectorAll: () => [...html.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => ({
                getAttribute: () => m[1],
                textContent: m[2],
            })),
        };
    }
}
const parseGetavName = new Function('DOMParser', 'HAN_RE', `${parseSnippet}; return parseGetavName;`)(DOMParserStub, /[一-鿿]/);
const actorHtml = '<a href="/zh/stars/1003">宫西光</a><a href="/zh/stars/1003">宫西光</a>' +
    '<a href="/zh/stars/977">今井勇太</a><a href="/zh/stars/1003">宫西光</a>';
assert(parseGetavName(actorHtml) === '宫西光', '按出现次数取最可能的演员中文名');
assert(parseGetavName('<a href="/zh/stars/1">Hikaru Miyanishi</a>') === null,
    '非汉字结果不采信（避免把罗马音当译文）');
assert(parseGetavName('<a href="/zh/makers/3">妄想族</a>') === null,
    '制作商链接不会进入演员译名结果');

const localGetSnippet = extractFunction('    async function httpGet123avPage(url)', '    /** 填了 Key 才走');
let nativeCalls = 0;
let gmCalls = 0;
const localGet = new Function('fetch', 'httpGet', 'log', `${localGetSnippet}; return httpGet123avPage;`)(
    async () => { nativeCalls++; return { status: 200, text: async () => '<h1>演员</h1>' }; },
    async () => { gmCalls++; return { status: 200, text: 'GM 回退' }; }, () => {});
const localRes = await localGet('https://123av.com/ja/actresses/momoe-horikita');
assert(localRes.text === '<h1>演员</h1>' && nativeCalls === 1 && gmCalls === 0,
    '非详情演员页仍优先走 123AV 原生同源请求');
const fallbackGet = new Function('fetch', 'httpGet', 'log', `${localGetSnippet}; return httpGet123avPage;`)(
    async () => { throw new Error('原生请求失败'); },
    async () => ({ status: 200, text: 'GM 回退' }), () => {});
assert((await fallbackGet('https://123av.com/ja/actresses/momoe-horikita')).text === 'GM 回退',
    '原生同源请求异常时仍可回退 GM');
let nativeAbortCount = 0;
let timeoutFallbackCount = 0;
class AbortControllerStub {
    constructor() { this.signal = {}; }
    abort() { nativeAbortCount++; }
}
const timeoutGet = new Function('fetch', 'httpGet', 'log', 'AbortController', 'setTimeout', 'clearTimeout',
    `${localGetSnippet}; return httpGet123avPage;`)(
    () => new Promise(() => {}),
    async () => { timeoutFallbackCount++; return { status: 200, text: '超时后 GM 回退' }; },
    () => {}, AbortControllerStub, (fn) => { fn(); return 1; }, () => {});
assert((await timeoutGet('https://123av.com/ja/actresses/momoe-horikita')).text === '超时后 GM 回退' &&
    nativeAbortCount === 1 && timeoutFallbackCount === 1,
    '原生同源请求挂起时触发超时，中止原请求并回退 GM');
assert(localGetSnippet.includes('clearTimeout(timer)'), '原生请求完成后清理超时计时器');

/* ---------------- 详情影片级演员链：性别、顺序与数量防错配 ---------------- */

const detailStarSnippet = extractFunction('    function parseGetavZhStar(html)', '    async function fetchFollowedName(slug)');
function makeDetailFetch(get, code = 'snos-494') {
    return new Function('DOMParser', 'HAN_RE', 'httpGet', 'film123avSlug', 'mapWithLimit', 'log',
        `${detailStarSnippet}; return { parseGetavZhStar, parseGetavVideoStars, fetchGetavDetailActresses };`)(
        DOMParserStub, /[一-鿿]/, get, () => code,
        async (items, limit, fn) => {
            const out = [];
            for (const item of items) out.push(await fn(item));
            return out;
        }, () => {});
}
const mixedCalls = [];
const mixed = makeDetailFetch(async (url) => {
    mixedCalls.push(url);
    if (url.endsWith('/zh/videos/snos-494')) return { status: 200, text:
        '<a href="/zh/stars/36">枫富爱</a><a href="/zh/stars/200">吉村卓</a><a href="/zh/stars/36">枫富爱</a>' };
    if (url.endsWith('/zh/stars/36')) return { status: 200, text: '<h1>枫富爱女优</h1>' };
    if (url.endsWith('/zh/stars/200')) return { status: 200, text: '<h1>吉村卓男优</h1>' };
    return { status: 404, text: '' };
});
const mixedResult = await mixed.fetchGetavDetailActresses(['kaede-fua']);
assert(mixedResult.get('kaede-fua') === '枫富爱' && mixedResult.size === 1,
    'SNOS-494 混合男女演员时过滤男优，并正确映射枫富爱');
assert(mixedCalls.length === 3 && mixedCalls.every((url) => url.startsWith('https://getav.net/')),
    '详情影片级链路只请求一次影片页和演员页，不依赖 123AV 请求');
assert(mixed.parseGetavVideoStars('<a href="/zh/stars/1">甲</a><a href="/zh/stars/1">甲</a>').length === 1,
    '影片页重复演员链接按 id 去重且保留顺序');

const single = makeDetailFetch(async (url) => {
    if (url.endsWith('/zh/videos/idpc-025')) return { status: 200, text: '<a href="/zh/stars/88">堀北桃爱</a>' };
    if (url.endsWith('/zh/stars/88')) return { status: 200, text: '<h1>堀北桃爱女优</h1>' };
    return { status: 404, text: '' };
}, 'idpc-025');
assert((await single.fetchGetavDetailActresses(['momoe-horikita'])).get('momoe-horikita') === '堀北桃爱',
    'IDPC-025 单女演员通过通用影片级链路翻译，无需个别别名');

const multiple = makeDetailFetch(async (url) => {
    if (url.endsWith('/zh/videos/test-001')) return { status: 200, text:
        '<a href="/zh/stars/1">本庄铃</a><a href="/zh/stars/9">吉村卓</a><a href="/zh/stars/2">天马唯</a>' };
    if (url.endsWith('/zh/stars/1')) return { status: 200, text: '<h1>本庄铃女优</h1>' };
    if (url.endsWith('/zh/stars/2')) return { status: 200, text: '<h1>天马唯女优</h1>' };
    if (url.endsWith('/zh/stars/9')) return { status: 200, text: '<h1>吉村卓男优</h1>' };
    return { status: 404, text: '' };
}, 'test-001');
const multipleResult = await multiple.fetchGetavDetailActresses(['honjo-bell', 'yui-tenma']);
assert(multipleResult.get('honjo-bell') === '本庄铃' && multipleResult.get('yui-tenma') === '天马唯',
    '多女演员过滤男优后仍按原顺序一一对应');

const mismatch = makeDetailFetch(async (url) => {
    if (url.endsWith('/zh/videos/test-002')) return { status: 200, text:
        '<a href="/zh/stars/1">本庄铃</a><a href="/zh/stars/2">天马唯</a>' };
    if (url.endsWith('/zh/stars/1')) return { status: 200, text: '<h1>本庄铃女优</h1>' };
    if (url.endsWith('/zh/stars/2')) return { status: 200, text: '<h1>天马唯女优</h1>' };
    return { status: 404, text: '' };
}, 'test-002');
assert((await mismatch.fetchGetavDetailActresses(['honjo-bell'])).size === 0,
    'GetAV 女演员数量与 123AV chip 数量不一致时拒绝映射');

/* ---------------- 译名流程：免费源优先、Key 兜底 ---------------- */

assert(source.includes("const url = 'https://getav.net/zh/search?q=' + encodeURIComponent(term);"),
    '免费源按罗马音搜索 GetAV 中文页');
assert(source.includes('if (!names.length || !config.apiKey) return [];'),
    '大模型兜底仅在填了 Key 时才调用');
assert(/有通行中文译名用通行译名/.test(source) && !source.includes('Mousouzoku→妄想族'),
    '大模型提示词只处理演员，不再包含制作商规则');
assert(source.includes('chip.title = original'), '替换后 title 保留原名供核对');
assert(source.includes('fetchGetavDetailActressesShared(todo.map((t) => t.slug))') &&
    source.includes('detailNames.get(t.slug) || await fetchFollowedNameShared(t.slug)'),
    '详情演员先用影片级通用链，未可靠命中才回退日文原名精确链，并合并重复请求');
assert(!source.includes('ACTOR_NAME_ALIASES') && !source.includes('MAKER_NAME_ALIASES') &&
    !source.includes('fetch123avMakerName') && !source.includes('parse123avMakerName'),
    '删除个别演员别名和全部制作商翻译分支');
assert(source.includes('hit.hitVersion === NAME_HIT_VERSION') && source.includes('hitVersion: NAME_HIT_VERSION'),
    '旧版演员正缓存按策略版本重验，避免持续复用错配译名');
assert(source.includes('hit.missVersion === NAME_MISS_VERSION') && source.includes('missVersion: NAME_MISS_VERSION') &&
    source.includes('const NAME_MISS_VERSION = 6;'),
    '负缓存升至 6，旧版误记的网络失败会自动重试');
assert(source.includes('const detailNamesInFlight = new Map();') &&
    source.includes('const followedNameInFlight = new Map();') &&
    !source.includes('let namesRunning = false;') && !source.includes('let nameLinksRunning = false;'),
    '详情与列表移除跨页全局锁，同影片或同演员的重复请求仍共享 Promise');
assert(source.includes("return /\\/(?:actresses?|actors?|stars?)\\//i.test(href);") &&
    !source.includes('actresses?|actors?|stars?|makers?|studios?'),
    '只采集演员 chip，制作商、类别与标签保持原文');
assert(source.includes("safe('123av-names', enhance123avNames)"), '译名增强纳入定时调度并带容错');

/* ---------------- 跨详情页导航：旧请求不能挡住缓存或新页面 ---------------- */

const detailNamesEnhanceSnippet = extractFunction(
    '    async function enhance123avNames()',
    '    /* ---------------- 123AV「我的女演员」'
);
function makeDetailChip(slug, text) {
    return {
        dataset: {}, title: '', textContent: text,
        getAttribute: () => `/cn/actresses/${slug}`,
    };
}
const detailOldChip = makeDetailChip('old-stuck', 'Old Stuck');
const detailCachedChip = makeDetailChip('kaede-fua', 'Kaede Fua');
const detailFreshChip = makeDetailChip('new-face', 'New Face');
const detailVisibleChips = [detailOldChip];
const detailSharedCache = { 'actor:kaede-fua': { zh: '枫富爱', hitVersion: 2 } };
let releaseDetailRequest;
const detailOldRequest = new Promise((resolve) => { releaseDetailRequest = resolve; });
const detailDocument = {
    querySelector: (selector) => (selector === 'h1.watch__title' ? {} : null),
    querySelectorAll: () => [...detailVisibleChips],
};
const runDetailNames = new Function(
    'is123avCnPage', 'document', 'nameCache', 'NAME_HIT_VERSION', 'NAME_MISS_TTL', 'NAME_MISS_VERSION',
    'restoreTranslatedFont', 'fetchGetavDetailActresses', 'fetchFollowedName', 'translateNamesBatch',
    'config', 'saveNameCache', 'nameSearchTerm', 'shouldRetry123avName',
    `let namesRunning = false; let namesRerun = false; let lastError = null;
     const log = () => {}; const safe = () => {};
     const fetchGetavDetailActressesShared = fetchGetavDetailActresses;
     const fetchFollowedNameShared = fetchFollowedName;
     ${detailNamesEnhanceSnippet}; return enhance123avNames;`
)(
    () => true, detailDocument, detailSharedCache, 2, 1000, 6, () => {},
    async (slugs) => {
        if (slugs.includes('old-stuck')) return detailOldRequest;
        if (slugs.includes('new-face')) return new Map([['new-face', '新演员']]);
        return new Map();
    },
    async () => null, async () => [], { apiKey: '' }, () => {}, (slug) => slug, () => false
);
const detailOldPromise = runDetailNames();
await Promise.resolve();
detailVisibleChips.splice(0, 1, detailCachedChip);
await runDetailNames();
assert(detailCachedChip.textContent === '枫富爱' && detailCachedChip.title === 'Kaede Fua',
    '详情旧请求 pending 时，新详情页缓存命中立即显示');
detailVisibleChips.splice(0, 1, detailFreshChip);
await runDetailNames();
assert(detailFreshChip.textContent === '新演员' && detailFreshChip.title === 'New Face',
    '详情旧请求 pending 时，新详情页独立查询并完成写回');
detailOldChip.isConnected = false;
releaseDetailRequest(new Map([['old-stuck', '旧页演员']]));
await detailOldPromise;
assert(detailOldChip.textContent === 'Old Stuck' && detailSharedCache['actor:old-stuck'].zh === '旧页演员',
    '详情旧页结果只更新共享缓存，不写回已移除的旧 chip');

console.log('123AV 详情增强与影片级演员译名单测全部通过');
