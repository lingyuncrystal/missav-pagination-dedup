import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'missav-enhancer.user.js'), 'utf8');

function extractFunction(start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    if (from < 0 || to < 0) throw new Error(`无法提取测试目标：${start}`);
    return source.slice(from, to);
}

function assert(condition, message) {
    if (!condition) throw new Error(message);
    console.log('ok', message);
}

/* ---------------- 头部：域名匹配与版本 ---------------- */

const header = source.slice(0, source.indexOf('// ==/UserScript=='));
assert(header.includes('// @match        https://123av.com/*'), '主域名 123av.com 已加入 @match');
assert(header.includes('// @match        https://www.123av.com/*'), 'www.123av.com 已加入 @match');
assert(header.includes('// @match        https://123av.me/*'), '旧域名 123av.me 已加入 @match');
assert(/^\/\/ @version\s+4\.0\.\d+-dev\.\d+$/m.test(header), 'dev 版本号符合 publish-dev.sh 规则');

/* ---------------- SITE 识别 ---------------- */

const siteExpr = source.match(/const SITE = ([\s\S]*?);\n/)[1];
const getSite = new Function('location', `return (${siteExpr});`);
assert(getSite({ hostname: '123av.com' }) === '123av', '123av.com 识别为 123av');
assert(getSite({ hostname: 'www.123av.me' }) === '123av', 'www.123av.me 识别为 123av');
assert(getSite({ hostname: 'missav.ws' }) === 'missav', 'MissAV 识别不受影响');
assert(getSite({ hostname: 'jable.tv' }) === 'jable', 'Jable 识别不受影响');
assert(getSite({ hostname: 'getav.net' }) === 'getav', 'GetAV 识别不受影响');

/* ---------------- 番号后缀剥离 ---------------- */

const baseSnippet = extractFunction('    function baseCodeFromSlug(raw)', '    /** 从链接（或当前 URL）提取番号 slug');
const baseCodeFromSlug = new Function(`${baseSnippet}; return baseCodeFromSlug;`)();
assert(baseCodeFromSlug('mida-903-uncensored-leaked') === 'mida-903', '123AV 的 -Uncensored-Leaked 后缀被剥离');
assert(baseCodeFromSlug('ipzz-963-chinese-subtitle') === 'ipzz-963', '原有中文字幕后缀仍被剥离');
assert(baseCodeFromSlug('start-679') === 'start-679', '普通番号原样保留');

function slugFromHref(href) {
    try {
        const seg = new URL(href, 'https://123av.com').pathname.split('/').filter(Boolean);
        const raw = (seg[seg.length - 1] || '').toLowerCase();
        return raw ? baseCodeFromSlug(raw) || null : null;
    } catch {
        return null;
    }
}

/* ---------------- 卡片采集 ---------------- */

const collectSnippet = extractFunction('    function collect123avCards()', '    /** 无需网络的 DOM 处理');
const makeCollector = new Function(
    'document', 'slugFromHref', 'location',
    `${collectSnippet}; return collect123avCards;`
);

function cardLink(href, innerTag) {
    const inner = { textContent: '标题', querySelector: () => null };
    return {
        textContent: innerTag ? '标题' : '标题',
        getAttribute: () => href,
        querySelector: () => (innerTag ? inner : null),
        _inner: inner,
    };
}

{
    const listLink = cardLink('/tw/v/start-679', 'h3');
    const homeLink = cardLink('/tw/v/mida-903-uncensored-leaked', 'h2');
    const document = {
        querySelectorAll: (sel) => {
            assert(sel.includes('a.card__link') && sel.includes('a.featured__link') && sel.includes('a.vside'), '选择器覆盖列表/轮播/相关侧栏标题链接');
            return [listLink, homeLink];
        },
        querySelector: () => null,
    };
    const collect = makeCollector(document, slugFromHref, { href: 'https://123av.com/tw/new', origin: 'https://123av.com', pathname: '/tw/new' });
    const cards = collect();
    assert(cards.length === 2, '列表卡与首页轮播卡都进入采集结果');
    assert(cards[0].slug === 'start-679' && cards[0].rawSlug === 'start-679', '列表卡番号与原始路径正确');
    assert(cards[0].anchor === listLink._inner, '写入目标是内层 h3，不直接改 <a>');
    assert(cards[1].slug === 'mida-903' && cards[1].rawSlug === 'mida-903-uncensored-leaked', '带后缀 URL 的缓存键与原始路径分开记录');
    assert(cards[1].anchor === homeLink._inner, '首页轮播写入内层 h2');
}

{
    const h1 = { textContent: 'MIDA-903-Uncensored-Leaked — 旦那直送おま●こレンタル' };
    const document = { querySelectorAll: () => [], querySelector: (sel) => (sel === 'h1.watch__title' ? h1 : null) };
    const collect = makeCollector(document, slugFromHref, {
        href: 'https://123av.com/ja/v/mida-903-uncensored-leaked',
        origin: 'https://123av.com',
        pathname: '/ja/v/mida-903-uncensored-leaked',
    });
    const cards = collect();
    assert(cards.length === 1 && cards[0].isDetail && cards[0].anchor === h1, '详情页 h1.watch__title 进入采集结果');
    assert(cards[0].slug === 'mida-903' && cards[0].rawSlug === 'mida-903-uncensored-leaked', '详情原始路径保留带后缀写法');
}

{
    const h1 = { textContent: '404 — 123AV' };
    const collect = makeCollector(
        { querySelectorAll: () => [], querySelector: () => h1 },
        slugFromHref,
        { href: 'https://123av.com/ja/v/mida-903', origin: 'https://123av.com', pathname: '/ja/v/mida-903' }
    );
    assert(collect().length === 0, '标题不含番号的 404 页不进入采集，避免污染缓存');
}

/* ---------------- /ja 日文原文解析 ---------------- */

const jaSnippet = extractFunction('    function parse123avJaTitle(html, slug)', '    async function fetch123avJaTitle');
class DOMParserStub {
    parseFromString(html) {
        const m = /<h1[^>]*class="[^"]*watch__title[^"]*"[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
        return { querySelector: () => (m ? { textContent: m[1].replace(/<[^>]+>/g, '') } : null) };
    }
}
const parse123avJaTitle = new Function('DOMParser', `${jaSnippet}; return parse123avJaTitle;`)(DOMParserStub);
assert(parse123avJaTitle('<h1 class="watch__title">MIDA-903 — 旦那直送おま●こレンタル</h1>', 'mida-903') === 'MIDA-903 — 旦那直送おま●こレンタル', '日文详情页标题解析正确');
assert(parse123avJaTitle('<h1 class="watch__title">START-679 — 街頭調査</h1>', 'mida-903') === null, '番号不吻合时拒绝入库');
assert(parse123avJaTitle('<html><body>404</body></html>', 'mida-903') === null, '无 h1 的页面返回 null');

/* ---------------- 完整显示样式与流程分发 ---------------- */

assert(source.includes("injectStyleOnce('mve-123av-full-title'"), '123AV 标题完整显示样式已注入');
assert(/\.card__title,\.featured__title,\.card__link,\.featured__link\{/.test(source), '样式覆盖列表与首页轮播标题');
assert(/\.vside__title\{-webkit-line-clamp:unset/.test(source), '相关侧栏标题解除 line-clamp 两行截断');
assert(source.includes("if (SITE === '123av') return enhance123avTitles();"), 'enhanceTitles 分发到 123AV 流程');
assert(source.includes("if (SITE === '123av') safe('123av-ui', init123avUi);"), 'init 启动 123AV 界面增强');

console.log('123AV 标题适配单测全部通过');
