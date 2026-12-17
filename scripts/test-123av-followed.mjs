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

/* ---------------- 头部、选择器与调度 ---------------- */

const cnGuardSnippet = extractFunction('    function is123avCnPage()', '    /** 统一日志');
const header = source.slice(0, source.indexOf('// ==/UserScript=='));
assert(/^\/\/ @version\s+4\.0\.\d+-dev\.\d+$/m.test(header), 'dev 版本号符合 publish-dev.sh 规则');
assert(header.includes('我的女演员'), '脚本描述包含「我的女演员」译名');
assert(source.includes("document.querySelectorAll('a.acard[href*=\"/actresses/\"] .acard__name')"),
    '只采集我的女演员列表卡片名，不碰页脚女演员导航');
assert(source.includes('/\\/me\\/actresses\\/?$/'), '译名只在 /me/actresses 页面激活');
assert(source.includes("watch123avFollowedNames();") && source.includes("safe('123av-followed-names', enhance123avFollowedActresses)"),
    '列表译名纳入 init123avUi 定时调度并带容错');
assert(source.includes("const key = 'actor:' + slug;") && source.includes('NAME_MISS_TTL'),
    '与详情页共用 actor:<slug> 缓存及 7 天负缓存');

/* ---------------- 日文名规范化与解析 ---------------- */

const variantsSnippet = extractFunction('    function jaNameVariants(name)', '    function parse123avJaName(html)');
const jaNameVariants = new Function(`${variantsSnippet}; return jaNameVariants;`)();
assert(JSON.stringify(jaNameVariants('ｲﾁ花')) === JSON.stringify(['イチ花', 'いち花']),
    '半角片假名还原为全角并生成平假名变体');
assert(JSON.stringify(jaNameVariants('本庄鈴')) === JSON.stringify(['本庄鈴']),
    '纯汉字日文名无需假名变体');

class DOMParserStub {
    parseFromString(html) {
        return {
            querySelector: (sel) => {
                if (sel === 'h1.ahero__name' || sel === 'h1') {
                    const m = html.match(/<h1[^>]*>([^<]*)<\/h1>/);
                    return m ? { textContent: m[1] } : null;
                }
                return null;
            },
            querySelectorAll: (sel) => {
                if (!sel.includes('/ja/stars/')) return [];
                return [...html.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => ({
                    getAttribute: () => m[1],
                    textContent: m[2],
                }));
            },
        };
    }
}
const jaNameSnippet = extractFunction('    function parse123avJaName(html)', '    /** GetAV 日文搜索结果里按原名精确匹配');
const parse123avJaName = new Function('DOMParser', `${jaNameSnippet}; return parse123avJaName;`)(DOMParserStub);
assert(parse123avJaName('<h1 class="ahero__name">本庄鈴</h1>') === '本庄鈴', '从 123AV 日文演员页 h1 取日文原名');
assert(parse123avJaName('<h1 class="ahero__name">Nao(美竹ｽｽﾞ)</h1>') === '美竹ｽｽﾞ',
    '「艺名(本名)」混合 h1 取括号内的日文原名，去掉拉丁艺名前缀');
assert(parse123avJaName('<h1 class="ahero__name">Nao (Suzu Mitake)</h1>') === 'Nao (Suzu Mitake)',
    '纯拉丁别名无括号日文时不误截取，保留原文');

const starIdSnippet = extractFunction('    function parseGetavJaStarId(html, variants)', '    /** GetAV 中文演员页 h1');
const parseGetavJaStarId = new Function('DOMParser', `${starIdSnippet}; return parseGetavJaStarId;`)(DOMParserStub);
const jaSearchHtml = '<a href="/ja/stars/588">有栖花あか</a>' +
    '<a href="/ja/stars/9">凪ひかる</a><a href="/ja/stars/588">有栖花あか</a>';
assert(parseGetavJaStarId(jaSearchHtml, ['凪ヒカル', '凪ひかる']) === '9',
    '按日文原名精确匹配演员（不会被频次更高但名字不同的人冒领）');
assert(parseGetavJaStarId(jaSearchHtml, ['存在しない']) === '', '无精确匹配时不返回任何 id');

const zhStarSnippet = extractFunction('    function parseGetavZhStar(html)', '    /** 影片页可能重复输出同一演员链接');
const parseGetavZhStarName = new Function('DOMParser', 'HAN_RE', `${zhStarSnippet}; return parseGetavZhStarName;`)(
    DOMParserStub, /[一-鿿]/);
assert(parseGetavZhStarName('<h1>凪光女优</h1>') === '凪光', '剥掉 GetAV 中文演员页 h1 的女优后缀');
assert(parseGetavZhStarName('<h1>Yua Mikami女优</h1>') === '', '非汉字结果不采信');

/* ---------------- 反查流程：日文原名精确定位 + 罗马音兜底 ---------------- */

// 测试通过 new Function 注入 lookupJavdbName 形参，去掉默认值避免引用脚本内的真实函数
const fetchSnippet = extractFunction('    async function fetchFollowedName(slug, lookupJavdbName = lookupJavdbNameFromMapping)', '    const followedNameInFlight = new Map();')
    .replace('slug, lookupJavdbName = lookupJavdbNameFromMapping', 'slug');
function makeFetch(log) {
    const get = async (url) => {
        if (url.includes('123av.com/ja/actresses/')) return { status: 200, text: '<h1 class="ahero__name">凪ﾋｶﾙ</h1>' };
        if (url.includes('getav.net/ja/search')) return { status: 200, text: jaSearchHtml };
        if (url.includes('getav.net/zh/stars/9')) return { status: 200, text: '<h1>凪光女优</h1>' };
        return { status: 404, text: '' };
    };
    return new Function('httpGet', 'log', 'parse123avJaName', 'jaNameVariants', 'parseGetavJaStarId',
        'parseGetavZhStarName', 'fetchGetavName', 'encodeURIComponent', 'httpGet123avPage', 'lookupJavdbName', 'NAME_OVERRIDES',
        `${fetchSnippet}; return fetchFollowedName;`)(
        get, log, parse123avJaName, jaNameVariants, parseGetavJaStarId, parseGetavZhStarName,
        async () => '兜底罗马音名', encodeURIComponent, get, async () => null, {});
}
assert(await makeFetch(() => {})('nagi-hikaru') === '凪光',
    '日文名经 GetAV 日文搜索精确定位后取回中文名');
const calls = [];
assert(await makeFetch((m) => calls.push(m))('nagi-hikaru') === '凪光' && calls.length === 0,
    '精确命中时不写错误日志');
let kaedeRequests = 0;
const kaedeGet = async (url) => {
    kaedeRequests++;
    if (url.includes('123av.com/ja/actresses/kaede-fua')) return { status: 200, text: '<h1 class="ahero__name">楓ﾌｳｱ</h1>' };
    if (url.includes('getav.net/ja/search')) return { status: 200, text: '<a href="/ja/stars/36">楓ふうあ</a>' };
    if (url.includes('getav.net/zh/stars/36')) return { status: 200, text: '<h1>枫富爱女优</h1>' };
    return { status: 404, text: '' };
};
const fetchKaede = new Function('httpGet', 'log', 'parse123avJaName', 'jaNameVariants', 'parseGetavJaStarId',
        'parseGetavZhStarName', 'fetchGetavName', 'encodeURIComponent', 'httpGet123avPage', 'lookupJavdbName', 'NAME_OVERRIDES',
        `${fetchSnippet}; return fetchFollowedName;`)(
    kaedeGet, () => {}, parse123avJaName, jaNameVariants, parseGetavJaStarId, parseGetavZhStarName,
    async () => null, encodeURIComponent, kaedeGet, async () => null, {});
assert(await fetchKaede('kaede-fua') === '枫富爱' && kaedeRequests > 0,
    'Kaede Fua 也走通用日文原名精确链，不依赖个别本地别名');

const failedFetch = new Function('httpGet', 'log', 'parse123avJaName', 'jaNameVariants', 'parseGetavJaStarId',
        'parseGetavZhStarName', 'fetchGetavName', 'encodeURIComponent', 'httpGet123avPage', 'lookupJavdbName', 'NAME_OVERRIDES',
        `${fetchSnippet}; return fetchFollowedName;`)(
    async () => { throw new Error('GetAV 网络失败'); }, () => {}, parse123avJaName, jaNameVariants,
    parseGetavJaStarId, parseGetavZhStarName, async () => { throw new Error('罗马音兜底网络失败'); },
    encodeURIComponent, async () => { throw new Error('123AV 网络失败'); }, async () => null, {});
let fetchThrew = false;
try { await failedFetch('network-error'); } catch { fetchThrew = true; }
assert(fetchThrew, '所有来源都发生网络异常时抛出错误，不能伪装成确定未命中');
const definiteMissFetch = new Function('httpGet', 'log', 'parse123avJaName', 'jaNameVariants', 'parseGetavJaStarId',
        'parseGetavZhStarName', 'fetchGetavName', 'encodeURIComponent', 'httpGet123avPage', 'lookupJavdbName', 'NAME_OVERRIDES',
        `${fetchSnippet}; return fetchFollowedName;`)(
    async () => ({ status: 404, text: '' }), () => {}, parse123avJaName, jaNameVariants,
    parseGetavJaStarId, parseGetavZhStarName, async () => null,
    encodeURIComponent, async () => ({ status: 404, text: '' }), async () => null, {});
assert(await definiteMissFetch('not-found') === null, '明确的 404 与正常无匹配仍返回未命中');

/* ---------------- 列表替换：缓存命中、原文保留、负缓存 ---------------- */

const helperSnippet = extractFunction('    // 同一个演员的并发补跑共享一个 Promise；', '    async function enhance123avFollowedActresses()');
const enhanceSnippet = extractFunction('    async function enhance123avFollowedActresses()', '    /** 收藏演员列表同样持续监听');
assert(source.includes("document.querySelectorAll('footer a[href*=\"/actresses/\"]')"),
    '页脚演员导航是独立采集目标');
assert(source.includes("safe('123av-footer-names', enhance123avFooterActresses)"),
    '页脚译名在所有 123AV 页面定时执行');
function makeNode(href, text) {
    return {
        dataset: {},
        title: '',
        textContent: text,
        closest: () => ({ getAttribute: () => href }),
    };
}
// 通用桩：缩放只记调用，有限并发按序执行，保证既测到调用点又不改变原有语义
function makeStubs(pathname, nodes, cache, saved) {
    const scaled = [];
    const concurrency = [];
    return {
        scaled, concurrency,
        args: [
            '123av', { pathname }, { querySelectorAll: () => [...nodes], querySelector: () => nodes[0] || null },
            cache, 1000, 6,
            async (slug) => ({ 'honjo-bell': '本庄铃', 'kaede-fua': '枫富爱' }[slug] || null),
            async () => [], { apiKey: '' }, () => saved.push('save'),
            (el) => scaled.push(el),
            async (items, limit, fn) => {
                concurrency.push({ n: items.length, limit });
                const out = new Array(items.length);
                for (let i = 0; i < items.length; i++) out[i] = await fn(items[i], i);
                return out;
            },
            2,
        ],
    };
}
function createEnhance(stubs, which = 'enhance123avFollowedActresses') {
    return new Function('SITE', 'location', 'document', 'nameCache', 'NAME_MISS_TTL', 'NAME_MISS_VERSION',
        'fetchFollowedName', 'translateNamesBatch', 'config', 'saveNameCache',
        'restoreTranslatedFont', 'mapWithLimit', 'NAME_HIT_VERSION',
        `let lastError = null; let log = () => {}; let safe = () => {}; let MutationObserver = class {}; let setTimeout = () => {}; ${cnGuardSnippet} ${helperSnippet} ${enhanceSnippet}; return ${which};`)(...stubs.args);
}
async function runEnhance(nodes, cache, which = 'enhance123avFollowedActresses', pathname = '/cn/me/actresses') {
    const saved = [];
    const stubs = makeStubs(pathname, nodes, cache, saved);
    await createEnhance(stubs, which)();
    return { saved, scaled: stubs.scaled, concurrency: stubs.concurrency };
}
const cachedNode = makeNode('/cn/actresses/honjo-bell', 'Honjo Bell');
await runEnhance([cachedNode], { 'actor:honjo-bell': { zh: '本庄铃', hitVersion: 2 } });
assert(cachedNode.textContent === '本庄铃' && cachedNode.title === 'Honjo Bell' && cachedNode.dataset.mveOriginal === 'Honjo Bell',
    '命中跨页共享缓存时直接换名，并保留原始罗马音');
const staleActorNode = makeNode('/cn/actresses/kaede-fua', 'Kaede Fua');
const staleActorCache = { 'actor:kaede-fua': { zh: '冬月枫' } };
await runEnhance([staleActorNode], staleActorCache);
assert(staleActorNode.textContent === '枫富爱' && staleActorCache['actor:kaede-fua'].hitVersion === 2,
    '旧版罗马音频次缓存会重验，Kaede Fua 不再错配为冬月枫');
const otherLanguageNode = makeNode('/tw/actresses/honjo-bell', 'Honjo Bell');
await runEnhance([otherLanguageNode], { 'actor:honjo-bell': { zh: '本庄铃', hitVersion: 2 } }, 'enhance123avFollowedActresses', '/tw/me/actresses');
assert(otherLanguageNode.textContent === 'Honjo Bell' && !otherLanguageNode.dataset.mveOriginal,
    '其他语言的我的女演员页不读取缓存也不改写 DOM');

const freshNode = makeNode('/cn/actresses/honjo-bell', 'Honjo Bell');
const missNode = makeNode('/cn/actresses/nagi-hikaru', 'Nagi Hikaru');
const cache = {};
const { saved, scaled, concurrency } = await runEnhance([freshNode, missNode], cache);
assert(freshNode.textContent === '本庄铃' && freshNode.title === 'Honjo Bell' && saved.length >= 1,
    '未命中时反查并写缓存');
assert(scaled.includes(freshNode), '译文写回后调用旧版字号清理');
assert(concurrency.length === 1 && concurrency[0].limit === 3 && concurrency[0].n === 2,
    '批量反查走有限并发池（上限 3）');
assert(cache['actor:nagi-hikaru'] && cache['actor:nagi-hikaru'].miss && !missNode.title,
    '查不到的名字记负缓存且不改 DOM');

const progressiveNodes = [
    makeNode('/cn/actresses/honjo-bell', 'Honjo Bell'),
    makeNode('/cn/actresses/nagi-hikaru', 'Nagi Hikaru'),
];
const progressiveStubs = makeStubs('/cn/me/actresses', progressiveNodes, {}, []);
let secondTextAfterFirst = '';
progressiveStubs.args[11] = async (items, limit, fn) => {
    const out = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
        out[i] = await fn(items[i], i);
        if (i === 0) secondTextAfterFirst = progressiveNodes[1].textContent;
    }
    return out;
};
const progressiveFn = new Function('SITE', 'location', 'document', 'nameCache', 'NAME_MISS_TTL', 'NAME_MISS_VERSION',
    'fetchFollowedName', 'translateNamesBatch', 'config', 'saveNameCache', 'restoreTranslatedFont', 'mapWithLimit', 'NAME_HIT_VERSION',
    `let lastError = null; let log = () => {}; let safe = () => {}; let MutationObserver = class {}; let setTimeout = () => {}; ${cnGuardSnippet} ${helperSnippet} ${enhanceSnippet}; return enhance123avFollowedActresses;`)(...progressiveStubs.args);
await progressiveFn();
assert(progressiveNodes[0].textContent === '本庄铃' && secondTextAfterFirst === 'Nagi Hikaru',
    '每个名字查到就立即写回，不等待整批最慢请求');

const queueNodes = [makeNode('/cn/actresses/honjo-bell', 'Honjo Bell')];
const queueSecond = makeNode('/cn/actresses/yui-tenma', 'Yui Tenma');
const queueStubs = makeStubs('/cn/me/actresses', queueNodes, {}, []);
queueStubs.args[6] = async (slug) => ({ 'honjo-bell': '本庄铃', 'yui-tenma': '天马唯' }[slug] || null);
let queueFn;
let queued = false;
queueStubs.args[11] = async (items, limit, fn) => {
    const out = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
        if (!queued) {
            queued = true;
            queueNodes.push(queueSecond);
            await queueFn(); // 运行中再次采集：新节点应入队，而不是被运行锁丢弃
        }
        out[i] = await fn(items[i], i);
    }
    return out;
};
queueFn = new Function('SITE', 'location', 'document', 'nameCache', 'NAME_MISS_TTL', 'NAME_MISS_VERSION',
    'fetchFollowedName', 'translateNamesBatch', 'config', 'saveNameCache', 'restoreTranslatedFont', 'mapWithLimit', 'NAME_HIT_VERSION',
    `let lastError = null; let log = () => {}; let safe = () => {}; let MutationObserver = class {}; let setTimeout = () => {}; ${cnGuardSnippet} ${helperSnippet} ${enhanceSnippet}; return enhance123avFollowedActresses;`)(...queueStubs.args);
await queueFn();
assert(queueSecond.textContent === '天马唯' && queueSecond.title === 'Yui Tenma',
    '查询期间新增的姓名节点进入下一轮队列并完成翻译');

// 旧页面有一个请求永久 pending 时，新页面的缓存和新查询都不能被全局锁拖住。
const blockedOldNode = makeNode('/cn/actresses/old-stuck', 'Old Stuck');
const blockedCachedNode = makeNode('/cn/actresses/kaede-fua', 'Kaede Fua');
const blockedFreshNode = makeNode('/cn/actresses/honjo-bell', 'Honjo Bell');
const blockedVisibleNodes = [blockedOldNode];
const blockedCache = { 'actor:kaede-fua': { zh: '枫富爱', hitVersion: 2 } };
const blockedStubs = makeStubs('/cn/actresses', blockedVisibleNodes, blockedCache, []);
let releaseOldRequest;
const oldRequest = new Promise((resolve) => { releaseOldRequest = resolve; });
blockedStubs.args[6] = async (slug) => {
    if (slug === 'old-stuck') return oldRequest;
    return { 'honjo-bell': '本庄铃', 'kaede-fua': '枫富爱' }[slug] || null;
};
const blockedFn = createEnhance(blockedStubs, 'enhance123avActressDirectory');
const blockedOldPromise = blockedFn();
await Promise.resolve();
blockedVisibleNodes.splice(0, 1, blockedCachedNode);
await blockedFn();
assert(blockedCachedNode.textContent === '枫富爱' && blockedCachedNode.title === 'Kaede Fua',
    '旧请求 pending 时，新页面缓存命中仍同步显示，不等待旧请求超时');
blockedVisibleNodes.splice(0, 1, blockedFreshNode);
await blockedFn();
assert(blockedFreshNode.textContent === '本庄铃' && blockedFreshNode.title === 'Honjo Bell',
    '旧请求 pending 时，新页面未命中演员也能独立查询并写回');
blockedOldNode.isConnected = false;
releaseOldRequest('旧页演员');
await blockedOldPromise;
assert(blockedOldNode.textContent === 'Old Stuck' && blockedCache['actor:old-stuck'].zh === '旧页演员',
    '旧页面结果可写共享缓存，但不再改写已脱离文档的节点');

const dedupFirstNode = makeNode('/cn/actresses/yui-tenma', 'Yui Tenma');
const dedupSecondNode = makeNode('/cn/actresses/yui-tenma', 'Yui Tenma');
const dedupVisibleNodes = [dedupFirstNode];
const dedupStubs = makeStubs('/cn/actresses', dedupVisibleNodes, {}, []);
let dedupCalls = 0;
let releaseDedupRequest;
const dedupRequest = new Promise((resolve) => { releaseDedupRequest = resolve; });
dedupStubs.args[6] = async () => { dedupCalls++; return dedupRequest; };
const dedupFn = createEnhance(dedupStubs, 'enhance123avActressDirectory');
const dedupFirstPromise = dedupFn();
dedupVisibleNodes.splice(0, 1, dedupSecondNode);
const dedupSecondPromise = dedupFn();
await Promise.resolve();
assert(dedupCalls === 1, '不同页面补跑同一演员时合并在途请求，不重复发网络查询');
releaseDedupRequest('天马唯');
await Promise.all([dedupFirstPromise, dedupSecondPromise]);
assert(dedupFirstNode.textContent === '天马唯' && dedupSecondNode.textContent === '天马唯',
    '共享请求完成后，两个页面的同名节点都能收到译名');

const transientNodes = [
    makeNode('/cn/actresses/honjo-bell', 'Honjo Bell'),
    makeNode('/cn/actresses/nagi-hikaru', 'Nagi Hikaru'),
    makeNode('/cn/actresses/kaede-fua', 'Kaede Fua'),
];
const transientCache = {};
const transientStubs = makeStubs('/cn/actresses', transientNodes, transientCache, []);
let nagiAttempts = 0;
transientStubs.args[6] = async (slug) => {
    if (slug === 'nagi-hikaru' && nagiAttempts++ === 0) throw new Error('临时网络失败');
    return { 'honjo-bell': '本庄铃', 'nagi-hikaru': '凪光', 'kaede-fua': '枫富爱' }[slug] || null;
};
await createEnhance(transientStubs, 'enhance123avActressDirectory')();
assert(transientNodes.map((node) => node.textContent).join('|') === '本庄铃|凪光|枫富爱' && nagiAttempts === 2,
    '单个演员临时失败不阻断同批后续演员，并自动重试成功');
assert(!transientCache['actor:nagi-hikaru'].miss && transientCache['actor:nagi-hikaru'].zh === '凪光',
    '临时失败重试成功后只写正缓存，不写负缓存');

const persistentNodes = [
    makeNode('/cn/actresses/nagi-hikaru', 'Nagi Hikaru'),
    makeNode('/cn/actresses/honjo-bell', 'Honjo Bell'),
];
const persistentCache = {};
const persistentStubs = makeStubs('/cn/actresses', persistentNodes, persistentCache, []);
let persistentAttempts = 0;
persistentStubs.args[6] = async (slug) => {
    if (slug === 'nagi-hikaru') { persistentAttempts++; throw new Error('持续网络失败'); }
    return '本庄铃';
};
await createEnhance(persistentStubs, 'enhance123avActressDirectory')();
assert(persistentNodes[0].textContent === 'Nagi Hikaru' && persistentNodes[1].textContent === '本庄铃' &&
    persistentAttempts === 3 && !persistentCache['actor:nagi-hikaru'],
    '持续失败最多两轮重试且不落负缓存，同页其他演员仍正常完成');

const llmNodes = [makeNode('/cn/actresses/test-a', 'Test A'), makeNode('/cn/actresses/test-b', 'Test B')];
const llmCache = {};
const llmStubs = makeStubs('/cn/actresses', llmNodes, llmCache, []);
let llmAttempts = 0;
llmStubs.args[8] = { apiKey: 'test-key' };
llmStubs.args[7] = async () => {
    if (llmAttempts++ === 0) throw new Error('大模型临时失败');
    return ['测试甲', '测试乙'];
};
await createEnhance(llmStubs, 'enhance123avActressDirectory')();
assert(llmNodes[0].textContent === '测试甲' && llmNodes[1].textContent === '测试乙' && llmAttempts === 2 &&
    !llmCache['actor:test-a'].miss && !llmCache['actor:test-b'].miss,
    '大模型整批异常也进入有界重试，不写负缓存且能恢复');

const oldMissNode = makeNode('/cn/actresses/honjo-bell', 'Honjo Bell');
await runEnhance([oldMissNode], { 'actor:honjo-bell': { miss: Date.now() } });
assert(oldMissNode.textContent === '本庄铃', '旧版无策略编号的负缓存不会挡住新版重试');

const footerNode = makeNode('/cn/actresses/honjo-bell', 'Honjo Bell');
await runEnhance([footerNode], { 'actor:honjo-bell': { zh: '本庄铃', hitVersion: 2 } }, 'enhance123avFooterActresses');
assert(footerNode.textContent === '本庄铃' && footerNode.title === 'Honjo Bell',
    '详情页等页面的页脚演员导航也复用同一缓存译为中文');

/* ---------------- 演员专页 h1.ahero__name 译名 ---------------- */

assert(source.includes("document.querySelector('h1.ahero__name')") &&
    source.includes('/^\\/cn\\/actresses\\/[^/]+\\/?$/i'),
    '演员专页标题只在 /cn/actresses/<slug> 页激活');
assert(source.includes('h1.dataset.mveSlug = slug') && source.includes('node.dataset.mveSlug ||'),
    '无父链接的 h1 从 URL 注入 slug，译名函数优先用它取缓存键');
assert(source.includes("safe('123av-footer-names', enhance123avFooterActresses)") &&
    !source.includes("safe('123av-hero-name', enhance123avActressHero)"),
    '演员专页标题并入页脚统一批处理，避免独立入口争用译名锁');
assert(source.includes('collect123avActressHero(nodes);'),
    '页脚批处理把演员专页 h1 收进同批，避免与标题译名争用 nameLinksRunning 锁');

function makeHeroNode(text) {
    return {
        dataset: {},
        title: '',
        textContent: text,
        closest: () => null, // 演员专页 h1 没有父 <a>
    };
}
const heroSnippet = extractFunction('    /** 把演员专页 /<lang>/actresses/<slug>', '    /** 收藏演员列表同样持续监听');
async function runHero(pathname, cache, heroNode) {
    const saved = [];
    const stubs = makeStubs(pathname, [heroNode], cache, saved);
    const fn = new Function('SITE', 'location', 'document', 'nameCache', 'NAME_MISS_TTL', 'NAME_MISS_VERSION',
        'fetchFollowedName', 'translateNamesBatch', 'config', 'saveNameCache',
        'restoreTranslatedFont', 'mapWithLimit', 'NAME_HIT_VERSION',
        `let lastError = null; let log = () => {}; let safe = () => {}; ${cnGuardSnippet} ${helperSnippet} ${heroSnippet}; return enhance123avActressHero;`)(...stubs.args);
    await fn();
    return saved;
}

const heroNode = makeHeroNode('Honjo Bell');
await runHero('/cn/actresses/honjo-bell', { 'actor:honjo-bell': { zh: '本庄铃', hitVersion: 2 } }, heroNode);
assert(heroNode.textContent === '本庄铃' && heroNode.title === 'Honjo Bell' &&
    heroNode.dataset.mveSlug === 'honjo-bell' && heroNode.dataset.mveOriginal === 'Honjo Bell',
    '演员专页 h1 命中跨页缓存后换成中文名，slug/原名写入 dataset');

const heroFresh = makeHeroNode('Honjo Bell');
const heroCache = {};
await runHero('/cn/actresses/honjo-bell', heroCache, heroFresh);
assert(heroFresh.textContent === '本庄铃' && heroCache['actor:honjo-bell'].zh === '本庄铃',
    '演员专页 h1 未命中时按 URL slug 反查并写回共享缓存');

const heroSkipped = makeHeroNode('Honjo Bell');
await runHero('/cn/me/actresses', {}, heroSkipped);
assert(heroSkipped.textContent === 'Honjo Bell' && !heroSkipped.dataset.mveSlug,
    '/me/actresses 等非演员专页不触发标题译名');
const heroOtherLanguage = makeHeroNode('Honjo Bell');
await runHero('/tw/actresses/honjo-bell', { 'actor:honjo-bell': { zh: '本庄铃', hitVersion: 2 } }, heroOtherLanguage);
assert(heroOtherLanguage.textContent === 'Honjo Bell' && !heroOtherLanguage.dataset.mveSlug,
    '其他语言演员专页不触发标题译名');

/* ---------------- 女演员目录 /<lang>/actresses ---------------- */

assert(source.includes("document.querySelectorAll('a.actress__name[href*=\"/actresses/\"]')") &&
    source.includes('/^\\/cn\\/actresses\\/?$/i'),
    '目录页按 a.actress__name 采集，路径限定 /cn/actresses');
assert(source.includes('collect123avDirectoryNames(nodes);') &&
    source.includes('watch123avDirectoryNames();'),
    '目录卡片并入统一批处理，并带增量刷新观察器');
assert(source.includes("safe('123av-directory-names', enhance123avActressDirectory)"),
    '观察器补跑走目录页独立入口');
assert(source.includes('a.actress__name[href*="/actresses/"]:not([data-mve-original])'),
    '观察器只在新卡片未打原名标记时补跑');
const directoryWatchSnippet = extractFunction('    /** 目录筛选和任意分页', '    /** 收藏演员列表同样持续监听');
assert(directoryWatchSnippet.includes('observer.observe(document.documentElement') &&
    !directoryWatchSnippet.includes('15000') && !directoryWatchSnippet.includes('observer.disconnect();\n                safe'),
    '目录观察器跨 body 替换持续生效，不再首轮补跑或 15 秒后断开');
let observerCallback = null;
let observerDisconnects = 0;
let observedTarget = null;
let directoryRuns = 0;
const pendingTimers = [];
const watchLocation = { pathname: '/cn/actresses' };
const watchDocument = { documentElement: { id: 'root' }, querySelector: () => ({}) };
class DirectoryObserverStub {
    constructor(cb) { observerCallback = cb; }
    observe(target) { observedTarget = target; }
    disconnect() { observerDisconnects++; }
}
const watchDirectory = new Function('location', 'document', 'MutationObserver', 'setTimeout', 'clearTimeout',
    'is123avCnPage', 'safe', 'enhance123avActressDirectory',
    `${directoryWatchSnippet}; return watch123avDirectoryNames;`)(
    watchLocation, watchDocument, DirectoryObserverStub,
    (fn) => { pendingTimers.push(fn); return pendingTimers.length; }, () => {},
    () => true, (name, fn) => fn(), async () => { directoryRuns++; });
watchDirectory();
observerCallback();
pendingTimers.shift()();
observerCallback();
pendingTimers.shift()();
assert(observedTarget === watchDocument.documentElement && directoryRuns === 2 && observerDisconnects === 0,
    '连续两次分页局部刷新都会触发补跑，首次触发后观察器保持连接');

const dirSnippet = extractFunction('    /** 女演员目录 /<lang>/actresses', '    /** 收藏演员列表同样持续监听');
async function runDirectory(pathname, nodes, cache) {
    const saved = [];
    const stubs = makeStubs(pathname, nodes, cache, saved);
    const fn = new Function('SITE', 'location', 'document', 'nameCache', 'NAME_MISS_TTL', 'NAME_MISS_VERSION',
        'fetchFollowedName', 'translateNamesBatch', 'config', 'saveNameCache',
        'restoreTranslatedFont', 'mapWithLimit', 'NAME_HIT_VERSION',
        `let lastError = null; let log = () => {}; let safe = () => {}; let MutationObserver = class {}; let setTimeout = () => {}; ${cnGuardSnippet} ${helperSnippet} ${dirSnippet}; return enhance123avActressDirectory;`)(...stubs.args);
    await fn();
    return { saved, scaled: stubs.scaled, concurrency: stubs.concurrency };
}
const dirNode = makeNode('/cn/actresses/yui-hatano', 'Yui Hatano');
await runDirectory('/cn/actresses', [dirNode], { 'actor:yui-hatano': { zh: '波多野结衣', hitVersion: 2 } });
assert(dirNode.textContent === '波多野结衣' && dirNode.title === 'Yui Hatano',
    '目录页卡片名命中缓存后换成中文并保留罗马音');

const dirFresh = makeNode('/cn/actresses/honjo-bell', 'Honjo Bell');
const dirRes = await runDirectory('/cn/actresses', [dirFresh], {});
assert(dirFresh.textContent === '本庄铃' && dirRes.concurrency[0].limit === 3,
    '目录页 24 卡片规模仍走并发上限 3');
const dirSkipped = makeNode('/cn/actresses/honjo-bell', 'Honjo Bell');
await runDirectory('/cn/actresses/honjo-bell', [dirSkipped], { 'actor:honjo-bell': { zh: '本庄铃', hitVersion: 2 } });
assert(dirSkipped.textContent === 'Honjo Bell', '演员专页不触发目录页译名');
const dirOtherLanguage = makeNode('/tw/actresses/yui-hatano', 'Yui Hatano');
await runDirectory('/tw/actresses', [dirOtherLanguage], { 'actor:yui-hatano': { zh: '波多野结衣', hitVersion: 2 } });
assert(dirOtherLanguage.textContent === 'Yui Hatano', '其他语言目录页不触发译名');

/* ---------------- 译文保留原字号，只清理旧版缩放 ---------------- */

assert(!source.includes('TRANSLATED_FONT_SCALE') && !source.includes('scaleTranslatedFont'),
    '脚本不再包含译文缩放系数或旧缩放函数');
const restoreSnippet = extractFunction('    function restoreTranslatedFont(el)', '    /** 有限并发');
const restoreFont = new Function(`${restoreSnippet}; return restoreTranslatedFont;`)();
const removed = [];
const fsNode = {
    dataset: { mveFontScaled: '1' },
    style: { removeProperty: (key) => removed.push(key), setProperty: () => { throw new Error('不应再写入字号'); } },
};
restoreFont(fsNode);
assert(removed.length === 1 && removed[0] === 'font-size' && !fsNode.dataset.mveFontScaled,
    '旧版标记节点只移除内联字号和缩放标记，不写入新字号');
const originalStyleNode = {
    dataset: {},
    style: { removeProperty: () => { throw new Error('不应删除站点原样式'); } },
};
restoreFont(originalStyleNode);
assert(!originalStyleNode.dataset.mveFontScaled, '没有旧版脚本标记的站点内联字号保持不动');
assert(source.includes('if (isTranslated) restoreTranslatedFont(el)') &&
    source.includes("setTextSafe(anchor, want, SITE !== '123av')"),
    '译文写回只清理旧缩放；123AV 标题继续按响应式字号与 1.4 行高显示');
assert(source.includes('restoreTranslatedFont(t.node);') && source.includes('restoreTranslatedFont(chip);'),
    '演员译名各写回点均清理旧版缩放，不再调整字号');

const limitSnippet = extractFunction('    async function mapWithLimit(items, limit, fn)', '    /**\n     * MissAV 给带字幕');
const mapWithLimit = new Function(`${limitSnippet}; return mapWithLimit;`)();
let peak = 0, active = 0;
const result = await mapWithLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 1));
    active--; return n * 2;
});
assert(JSON.stringify(result) === JSON.stringify([2, 4, 6, 8, 10, 12, 14]) && peak === 3,
    '有限并发池最多同时 3 个任务且保持结果顺序');

/* ---------------- JavDB 映射表：jp 优先、规范化、别名冲突、缓存降级 ---------------- */

const javdbSnippet = extractFunction('    const JAVDB_MAPPING_URL =', '    async function fetchFollowedName(slug,');
const sampleXml = '<?xml version="1.0" encoding="UTF-8"?>' +
    '<actor-mapping><actor>' +
    '<a zh_cn="本庄铃" zh_tw="本庄鈴" jp="本庄鈴" keyword="本庄铃,本庄鈴,Honjo Suzu,Bell Honrin" />' +
    '<a zh_cn="枫富爱" zh_tw="楓富愛" jp="楓ふうあ" keyword="Kaede Fua,楓富愛" />' +
    '<a zh_cn="甲" jp="别名冲突甲" keyword="共用别名" />' +
    '<a zh_cn="乙" jp="别名冲突乙" keyword="共用别名" />' +
    // 上游脏数据：jp 是日文名，但 zh_cn 误填罗马音（真实案例 桃瀬ゆり→Yuri Momose）
    '<a zh_cn="Yuri Momose" jp="桃瀬ゆり" keyword="Yuri Momose,Momose Yuri" />' +
    '</actor></actor-mapping>';
const javdbApi = new Function('hasGM', 'GM_getValue', 'GM_setValue', 'localStorage', 'httpGet', 'log', 'jaNameVariants',
    `${javdbSnippet}; return { parseJavdbMapping, lookupJavdbNameFromMapping, loadJavdbIndex, javdbKey,
        getIndexPromise: () => javdbIndexPromise, reset: () => { javdbIndexPromise = null; } };`);

function makeJavdbStore(fetchImpl) {
    const store = {};
    const ls = { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } };
    const api = javdbApi(false, null, null, ls, fetchImpl, () => {}, jaNameVariants);
    return { api, store };
}

const { api: parsed } = makeJavdbStore(async () => ({ status: 200, text: sampleXml }));
const idx = parsed.parseJavdbMapping(sampleXml);
assert(idx.jp['本庄鈴'] === '本庄铃' && idx.jp['楓ふうあ'] === '枫富爱',
    '按 jp 日文原名字段建成主索引，取 zh_cn 简体译名');
assert(idx.alias['honjosuzu'] === '本庄铃' && idx.alias['bellhonrin'] === '本庄铃',
    'keyword 罗马音别名规范化为小写去空格后入补充索引');
assert(!('共用别名' in idx.alias),
    '跨多条记录共用的别名被弃用，不产生歧义');
assert(idx.jp['别名冲突甲'] === '甲' && idx.jp['别名冲突乙'] === '乙',
    'jp 字段仍各自独立成键，不受别名冲突影响');
assert(parsed.javdbKey('楓ﾌｳｱ') === '楓ふうあ' && parsed.javdbKey(' Honjo Suzu ') === 'honjosuzu',
    '半角片假名转平假名、去首尾与内部空白统一 key');

// jp 命中优先：即使 keyword 有罗马音，也以日文原名走主索引
const hit = makeJavdbStore(async () => ({ status: 200, text: sampleXml }));
assert(await hit.api.lookupJavdbNameFromMapping('本庄鈴') === '本庄铃',
    'jp 日文原名精确命中返回简体中文名');
assert(await hit.api.lookupJavdbNameFromMapping('楓ﾌｳｱ') === '枫富爱',
    '半角片假名日文名也能命中 jp 索引');
assert(await hit.api.lookupJavdbNameFromMapping('共用别名') === null,
    '冲突别名不会返回任何译名');
assert(!('桃瀬ゆり' in idx.jp) && !('yurimomose' in idx.alias) && !('momoseyuri' in idx.alias),
    'jp 是日文名但 zh_cn 为罗马音的脏数据不进索引（jp 与 alias 都不入）');
assert(await hit.api.lookupJavdbNameFromMapping('桃瀬ﾕﾘ') === null,
    '罗马音脏值即使 jp 命中也不返回，让链路落到 GetAV 精确链');

// 旧缓存残留脏值：lookup 返回前二次校验，仍拦截罗马音（双保险，无需用户清缓存）
const dirtyIndex = JSON.stringify({ jp: { '桃瀬ゆり': 'Yuri Momose', '本庄鈴': '本庄铃' },
    alias: { momoseyuri: 'Yuri Momose' }, at: Date.now() });
const dirtyStore = { 'mve-javdbindex': dirtyIndex };
const dirtyApi = javdbApi(false, null, null,
    { getItem: (k) => dirtyStore[k] || null, setItem: () => {} },
    async () => { throw new Error('不应重新拉取'); }, () => {}, jaNameVariants);
assert(await dirtyApi.lookupJavdbNameFromMapping('桃瀬ゆり') === null,
    '旧缓存里的罗马音脏值被返回前校验拦截');
assert(await dirtyApi.lookupJavdbNameFromMapping('本庄鈴') === '本庄铃',
    '旧缓存里的正常中文译名仍可用');

// 缓存：首次写入 localStorage，第二次即使网络失败也读缓存
const cacheFlow = makeJavdbStore(async () => ({ status: 200, text: sampleXml }));
assert(await cacheFlow.api.loadJavdbIndex() !== null, '首次加载映射表成功');
assert(!!cacheFlow.store['mve-javdbindex'], '索引已写入 localStorage 缓存');
cacheFlow.api.reset();
const offline = javdbApi(false, null, null,
    { getItem: (k) => cacheFlow.store[k] || null, setItem: () => {} },
    async () => { throw new Error('网络失败'); }, () => {}, jaNameVariants);
assert((await offline.loadJavdbIndex()).jp['本庄鈴'] === '本庄铃',
    '网络失败时从缓存兜底，不影响后续 GetAV 链');

// fetchFollowedName 中 jp 命中即返回，不再请求 GetAV /ja/search
let getavCalled = false;
const javdbFirstFetch = new Function('httpGet', 'log', 'parse123avJaName', 'jaNameVariants', 'parseGetavJaStarId',
    'parseGetavZhStarName', 'fetchGetavName', 'encodeURIComponent', 'httpGet123avPage', 'lookupJavdbName', 'NAME_OVERRIDES',
    `${fetchSnippet}; return fetchFollowedName;`)(
    async (url) => { if (url.includes('getav.net')) getavCalled = true; return { status: 404, text: '' }; },
    () => {}, parse123avJaName, jaNameVariants, parseGetavJaStarId, parseGetavZhStarName,
    async () => null, encodeURIComponent,
    async () => ({ status: 200, text: '<h1 class="ahero__name">本庄鈴</h1>' }),
    async (ja) => ja === '本庄鈴' ? '本庄铃' : null, {});
assert(await javdbFirstFetch('honjo-bell') === '本庄铃' && !getavCalled,
    'JavDB jp 命中后直接返回，跳过 GetAV 反查链路');

// 端到端：旧缓存残留罗马音脏值时，真实 lookup 返回 null 不截胡，链路继续走 GetAV 精确链拿到正确中文名
const jaStarHtml = '<a href="/ja/stars/102">桃瀬ゆり</a>';
const zhStarHtml = '<h1 class="title">桃濑友里女优</h1>';
const chainFetch = new Function('httpGet', 'log', 'parse123avJaName', 'jaNameVariants', 'parseGetavJaStarId',
    'parseGetavZhStarName', 'fetchGetavName', 'encodeURIComponent', 'httpGet123avPage', 'lookupJavdbName', 'NAME_OVERRIDES',
    `${fetchSnippet}; return fetchFollowedName;`)(
    async (url) => {
        if (url.includes('/ja/search')) return { status: 200, text: jaStarHtml };
        if (url.includes('/zh/stars/102')) return { status: 200, text: zhStarHtml };
        return { status: 404, text: '' };
    }, () => {}, parse123avJaName, jaNameVariants, parseGetavJaStarId, parseGetavZhStarName,
    async () => null, encodeURIComponent,
    async () => ({ status: 200, text: '<h1 class="ahero__name">桃瀬ﾕﾘ</h1>' }),
    dirtyApi.lookupJavdbNameFromMapping, {}); // 真实 lookup，带罗马音脏缓存 → 返回 null
assert(await chainFetch('yuri-momose') === '桃濑友里',
    'JavDB 罗马音脏值被过滤后不截胡，链路继续走 GetAV 精确链拿到正确中文名「桃濑友里」');

/* ---------------- 人工译名兜底 + 译名缓存可清除 ---------------- */
// nao-suzu-mitake 日文页只有 Nao(美竹ｽｽﾞ)、JavDB/GetAV 均未收录，须按 slug 兜底为美竹铃，
// 且优先于罗马音猜测；用注入的 NAME_OVERRIDES 验证，网络请求一次都不发。
const overrideFetch = new Function('httpGet', 'log', 'parse123avJaName', 'jaNameVariants', 'parseGetavJaStarId',
    'parseGetavZhStarName', 'fetchGetavName', 'encodeURIComponent', 'httpGet123avPage', 'lookupJavdbName', 'NAME_OVERRIDES',
    `${fetchSnippet}; return fetchFollowedName;`)(
    async () => { throw new Error('不应发起任何网络请求'); }, () => {}, parse123avJaName, jaNameVariants,
    parseGetavJaStarId, parseGetavZhStarName, async () => null, encodeURIComponent,
    async () => { throw new Error('不应读日文页'); }, async () => null,
    { 'nao-suzu-mitake': '美竹铃' });
assert(await overrideFetch('nao-suzu-mitake') === '美竹铃',
    '人工兜底译名优先返回，不经过日文页/GetAV/罗马音链');

// 源码级断言：命中版本升级使旧缓存重验；清缓存按钮同时清 nameCache。
assert(source.includes('const NAME_HIT_VERSION = 3;'), '译名命中版本升到 3，强制重验旧版错译缓存');
assert(source.includes("const NAME_OVERRIDES = { 'nao-suzu-mitake': '美竹铃' };"),
    'nao-suzu-mitake 有人工确认兜底译名');
const clearHandlerSnippet = extractFunction('        panel.querySelector(\'#mve-clear\').addEventListener', '        panel.querySelector(\'#mve-export\')');
assert(/nameCache\s*=\s*\{\}/.test(clearHandlerSnippet) && /saveNameCache\(\)/.test(clearHandlerSnippet),
    '「清缓存」按钮同时清空并保存演员译名缓存，错译可被重新翻译');

/* ---------------- GetAV 链路自检（Alook 排障）源码断言 ---------------- */
assert(source.includes("id=\"mve-actor-check\""), '诊断面板有「演员译名自检」入口按钮');
assert(source.includes("panel.querySelector('#mve-actor-check').addEventListener('click', runActorNameDiagnostics)"),
    '自检按钮绑定 runActorNameDiagnostics');
const diagSnippet = extractFunction('    async function runActorNameDiagnostics()', '    /* ---------------- 导出 / 导入');
assert(diagSnippet.includes('https://123av.com/ja/actresses/'), '自检请求 123AV 日文页取原名');
assert(diagSnippet.includes('https://getav.net/ja/search?q='), '自检请求 GetAV /ja/search 精确链');
assert(diagSnippet.includes('https://getav.net/zh/stars/'), '自检请求 GetAV /zh/stars 中文演员页');
assert(diagSnippet.includes('https://getav.net/zh/search?q='), '自检请求 GetAV /zh/search 罗马音兜底');
assert(diagSnippet.includes('httpGet(jaUrl)'), '自检单独测 GM 通道读取日文页，便于区分原生 fetch 与 GM');
assert(diagSnippet.includes('fetchFollowedName(slug)'), '自检复刻完整链最终译名');
assert(/GetAV 跨站查询走通/.test(diagSnippet) && /GetAV 跨站查询未走通/.test(diagSnippet),
    '自检给出「走通 / 未走通」明确结论');
assert(/status >= 200 && status < 500|status >= 200 && x\.r\.v\.status < 500/.test(diagSnippet),
    '自检把 404 未收录判定为已走通（请求已到达 GetAV）');
assert(!/saveNameCache\(|nameCache\s*=/.test(diagSnippet), '自检只读不写 nameCache，不污染用户缓存');
assert(/replace\(\/\[\\s_\]\+\/g, '-'\)/.test(diagSnippet),
    '自检把手输 slug 的空格/下划线规范化为连字符，避免 honjo bell 拼成 404');

console.log('123AV 我的女演员、目录、页脚、演员专页译名、原字号保留、JavDB 映射表、括号名兜底、缓存清除与 GetAV 链路自检单测全部通过');
