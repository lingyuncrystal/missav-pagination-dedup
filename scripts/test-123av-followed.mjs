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

const starIdSnippet = extractFunction('    function parseGetavJaStarId(html, variants)', '    /** GetAV 中文演员页 h1');
const parseGetavJaStarId = new Function('DOMParser', `${starIdSnippet}; return parseGetavJaStarId;`)(DOMParserStub);
const jaSearchHtml = '<a href="/ja/stars/588">有栖花あか</a>' +
    '<a href="/ja/stars/9">凪ひかる</a><a href="/ja/stars/588">有栖花あか</a>';
assert(parseGetavJaStarId(jaSearchHtml, ['凪ヒカル', '凪ひかる']) === '9',
    '按日文原名精确匹配演员（不会被频次更高但名字不同的人冒领）');
assert(parseGetavJaStarId(jaSearchHtml, ['存在しない']) === '', '无精确匹配时不返回任何 id');

const zhStarSnippet = extractFunction('    function parseGetavZhStarName(html)', '    async function fetchFollowedName(slug)');
const parseGetavZhStarName = new Function('DOMParser', 'HAN_RE', `${zhStarSnippet}; return parseGetavZhStarName;`)(
    DOMParserStub, /[一-鿿]/);
assert(parseGetavZhStarName('<h1>凪光女优</h1>') === '凪光', '剥掉 GetAV 中文演员页 h1 的女优后缀');
assert(parseGetavZhStarName('<h1>Yua Mikami女优</h1>') === '', '非汉字结果不采信');

/* ---------------- 反查流程：日文原名精确定位 + 罗马音兜底 ---------------- */

const fetchSnippet = extractFunction('    async function fetchFollowedName(slug)', '    let nameLinksRunning = false;');
function makeFetch(log) {
    return new Function('httpGet', 'log', 'parse123avJaName', 'jaNameVariants', 'parseGetavJaStarId',
        'parseGetavZhStarName', 'fetchGetavName', 'encodeURIComponent',
        `${fetchSnippet}; return fetchFollowedName;`)(
        async (url) => {
            if (url.includes('123av.com/ja/actresses/')) return { status: 200, text: '<h1 class="ahero__name">凪ﾋｶﾙ</h1>' };
            if (url.includes('getav.net/ja/search')) return { status: 200, text: jaSearchHtml };
            if (url.includes('getav.net/zh/stars/9')) return { status: 200, text: '<h1>凪光女优</h1>' };
            return { status: 404, text: '' };
        },
        log, parse123avJaName, jaNameVariants, parseGetavJaStarId, parseGetavZhStarName,
        async () => '兜底罗马音名',
        encodeURIComponent);
}
assert(await makeFetch(() => {})('nagi-hikaru') === '凪光',
    '日文名经 GetAV 日文搜索精确定位后取回中文名');
const calls = [];
assert(await makeFetch((m) => calls.push(m))('nagi-hikaru') === '凪光' && calls.length === 0,
    '精确命中时不写错误日志');

/* ---------------- 列表替换：缓存命中、原文保留、负缓存 ---------------- */

const helperSnippet = extractFunction('    let nameLinksRunning = false;', '    async function enhance123avFollowedActresses()');
const enhanceSnippet = extractFunction('    async function enhance123avFollowedActresses()', '    /** 列表可能由 Alpine 增量刷新');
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
async function runEnhance(nodes, cache, which = 'enhance123avFollowedActresses') {
    const saved = [];
    const fn = new Function('SITE', 'location', 'document', 'nameCache', 'NAME_MISS_TTL',
        'fetchFollowedName', 'translateNamesBatch', 'config', 'saveNameCache',
        `let lastError = null; ${helperSnippet} ${enhanceSnippet}; return ${which};`)(
        '123av', { pathname: '/cn/me/actresses' }, { querySelectorAll: () => nodes }, cache, 1000,
        async (slug) => (slug === 'honjo-bell' ? '本庄铃' : null),
        async () => [], { apiKey: '' }, () => saved.push('save'));
    await fn();
    return saved;
}
const cachedNode = makeNode('/cn/actresses/honjo-bell', 'Honjo Bell');
await runEnhance([cachedNode], { 'actor:honjo-bell': { zh: '本庄铃' } });
assert(cachedNode.textContent === '本庄铃' && cachedNode.title === 'Honjo Bell' && cachedNode.dataset.mveOriginal === 'Honjo Bell',
    '命中跨页共享缓存时直接换名，并保留原始罗马音');

const freshNode = makeNode('/cn/actresses/honjo-bell', 'Honjo Bell');
const missNode = makeNode('/cn/actresses/nagi-hikaru', 'Nagi Hikaru');
const cache = {};
const saved = await runEnhance([freshNode, missNode], cache);
assert(freshNode.textContent === '本庄铃' && freshNode.title === 'Honjo Bell' && saved.length >= 1,
    '未命中时反查并写缓存');
assert(cache['actor:nagi-hikaru'] && cache['actor:nagi-hikaru'].miss && !missNode.title,
    '查不到的名字记负缓存且不改 DOM');

const footerNode = makeNode('/cn/actresses/honjo-bell', 'Honjo Bell');
await runEnhance([footerNode], { 'actor:honjo-bell': { zh: '本庄铃' } }, 'enhance123avFooterActresses');
assert(footerNode.textContent === '本庄铃' && footerNode.title === 'Honjo Bell',
    '详情页等页面的页脚演员导航也复用同一缓存译为中文');

/* ---------------- 演员专页 h1.ahero__name 译名 ---------------- */

assert(source.includes("document.querySelector('h1.ahero__name')") &&
    source.includes('/^\\/[a-z]{2}\\/actresses\\/[^/]+\\/?$/'),
    '演员专页标题只在 /<lang>/actresses/<slug> 页激活');
assert(source.includes('h1.dataset.mveSlug = slug') && source.includes('node.dataset.mveSlug ||'),
    '无父链接的 h1 从 URL 注入 slug，译名函数优先用它取缓存键');
assert(source.includes("safe('123av-hero-name', enhance123avActressHero)"),
    '演员专页标题译名纳入 init123avUi 定时调度');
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
const heroSnippet = extractFunction('    /** 把演员专页 /<lang>/actresses/<slug>', '    /** 列表可能由 Alpine 增量刷新');
async function runHero(pathname, cache, heroNode) {
    const saved = [];
    const fn = new Function('SITE', 'location', 'document', 'nameCache', 'NAME_MISS_TTL',
        'fetchFollowedName', 'translateNamesBatch', 'config', 'saveNameCache',
        `let lastError = null; ${helperSnippet} ${heroSnippet}; return enhance123avActressHero;`)(
        '123av', { pathname }, { querySelector: () => heroNode }, cache, 1000,
        async (slug) => (slug === 'honjo-bell' ? '本庄铃' : null),
        async () => [], { apiKey: '' }, () => saved.push('save'));
    await fn();
    return saved;
}

const heroNode = makeHeroNode('Honjo Bell');
await runHero('/cn/actresses/honjo-bell', { 'actor:honjo-bell': { zh: '本庄铃' } }, heroNode);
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

console.log('123AV 我的女演员、页脚与演员专页标题译名单测全部通过');
