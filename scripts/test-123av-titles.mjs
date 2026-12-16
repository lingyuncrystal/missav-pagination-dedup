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
for (const host of ['123av.com', 'www.123av.com', '123av.me', 'www.123av.me']) {
    assert(header.includes(`// @match        https://${host}/cn\n`), `${host} 精确匹配无尾斜杠的 /cn`);
    assert(header.includes(`// @match        https://${host}/cn/*`), `${host} 匹配 /cn 子路径`);
}
assert(!header.includes('// @match        https://123av.com/*') &&
    !header.includes('// @match        https://123av.me/*'), '123AV 不再匹配其他语言路径');
const comInclude = /^https:\/\/(?:www\.)?123av\.com\/cn(?:[/?#]|$)/;
assert(header.includes('// @include      /^https:\\/\\/(?:www\\.)?123av\\.com\\/cn(?:[/?#]|$)/') &&
    comInclude.test('https://123av.com/cn?from=share') && !comInclude.test('https://123av.com/cnfoo'),
    '@include 覆盖无尾斜杠且带查询参数的 /cn 入口，同时排除 /cnfoo');
assert(/^\/\/ @version\s+\d+\.\d+\.\d+(?:-dev\.\d+)?$/m.test(header), '版本号为 dev 或正式语义化格式');

/* ---------------- SITE 与 /cn 运行时门控 ---------------- */

const siteExpr = source.match(/const SITE = ([\s\S]*?);\n/)[1];
const getSite = new Function('location', `return (${siteExpr});`);
assert(getSite({ hostname: '123av.com' }) === '123av', '123av.com 识别为 123av');
assert(getSite({ hostname: 'www.123av.me' }) === '123av', 'www.123av.me 识别为 123av');
assert(getSite({ hostname: 'missav.ws' }) === 'missav', 'MissAV 识别不受影响');
assert(getSite({ hostname: 'jable.tv' }) === 'jable', 'Jable 识别不受影响');
assert(getSite({ hostname: 'getav.net' }) === 'getav', 'GetAV 识别不受影响');

const cnGuardSnippet = extractFunction('    function is123avCnPage()', '    /** 统一日志');
const makeCnGuard = (site, pathname) => new Function('SITE', 'location', `${cnGuardSnippet}; return is123avCnPage();`)(
    site, { pathname }
);
assert(makeCnGuard('123av', '/cn') && makeCnGuard('123av', '/cn/v/start-679'), '运行时门控接受 /cn 与其子路径');
assert(!makeCnGuard('123av', '/tw/v/start-679') && !makeCnGuard('123av', '/ja'), '其他语言页不执行 123AV 增强');
assert(!makeCnGuard('123av', '/cnfoo') && !makeCnGuard('missav', '/cn'), '语言段必须完整且仅对 123AV 生效');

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

const normalizerSnippet = extractFunction('    function normalize123avTitleStyle(el)', '    function collect123avCards()');
const collectSnippet = extractFunction('    function collect123avCards()', '    /** 无需网络的 DOM 处理');
const makeCollector = new Function(
    'document', 'slugFromHref', 'location',
    `const SITE = '123av'; ${cnGuardSnippet} ${normalizerSnippet} ${collectSnippet}; return collect123avCards;`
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
    const listLink = cardLink('/cn/v/start-679', 'h3');
    const homeLink = cardLink('/cn/v/mida-903-uncensored-leaked', 'h2');
    const document = {
        querySelectorAll: (sel) => {
            assert(sel.includes('a.card__link') && sel.includes('a.featured__link') && sel.includes('a.vside'), '选择器覆盖列表/轮播/相关侧栏标题链接');
            return [listLink, homeLink];
        },
        querySelector: () => null,
    };
    const collect = makeCollector(document, slugFromHref, { href: 'https://123av.com/cn/new', origin: 'https://123av.com', pathname: '/cn/new' });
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
        href: 'https://123av.com/cn/v/mida-903-uncensored-leaked',
        origin: 'https://123av.com',
        pathname: '/cn/v/mida-903-uncensored-leaked',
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
        { href: 'https://123av.com/cn/v/mida-903', origin: 'https://123av.com', pathname: '/cn/v/mida-903' }
    );
    assert(collect().length === 0, '标题不含番号的 404 页不进入采集，避免污染缓存');
}

{
    const listLink = cardLink('/tw/v/start-679', 'h3');
    const collect = makeCollector(
        { querySelectorAll: () => [listLink], querySelector: () => null },
        slugFromHref,
        { href: 'https://123av.com/tw/v/start-679', origin: 'https://123av.com', pathname: '/tw/v/start-679' }
    );
    assert(collect().length === 0, '即使同页切到 /tw，采集器也立即停用');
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

/* ---------------- 完整显示、GetAV 同字号与首访调度 ---------------- */

assert(source.includes("injectStyleOnce('mve-123av-full-title'"), '123AV 标题完整显示样式已注入');
assert(/\.card__title,\.featured__title,\.card__link,\.featured__link\{/.test(source), '样式覆盖列表与首页轮播标题');
assert(/\.vside__title\{-webkit-line-clamp:unset/.test(source), '相关侧栏标题解除 line-clamp 两行截断');
assert(source.includes('font-size:15px !important;line-height:1.4 !important;'),
    '123AV 桌面标题使用 GetAV 同款 15px / 1.4 行高');
assert(source.includes('@media (max-width:767px)') && source.includes('font-size:16px !important;') &&
    source.includes('@media (max-width:639px)') && source.includes('font-size:13px !important;'),
    '123AV 跟随 GetAV 实测响应式字号：手机 13px、小平板 16px、桌面 15px');
const apply123avStyleSnippet = extractFunction(
    '    function apply123avTitleStyles()',
    '    /* ---------------- 123AV「我的系列」'
);
const injectedStyles = [];
const apply123avTitleStyles = new Function(
    'is123avCnPage', 'injectStyleOnce',
    `${apply123avStyleSnippet}; return apply123avTitleStyles;`
)(() => true, (id, css) => injectedStyles.push({ id, css }));
apply123avTitleStyles();
assert(injectedStyles.length === 1 && injectedStyles[0].id === 'mve-123av-full-title',
    '123AV 列表样式仍由原有恢复入口注入');
assert(injectedStyles[0].css.includes(
    '.card__poster>button.card__save,.featured__poster>button.card__save{display:none !important;}'
), '只隐藏普通视频卡与首页轮播封面里的真实收藏加号按钮');
assert(!/button\s*\{[^}]*display\s*:\s*none/i.test(injectedStyles[0].css) &&
    !/\.card__save-add\s*\{[^}]*display\s*:\s*none/i.test(injectedStyles[0].css),
    '不使用通用 button 规则，也不只藏 SVG 留下透明点击区，其他按钮不受影响');
assert(!apply123avStyleSnippet.includes('.remove(') && !apply123avStyleSnippet.includes('.removeAttribute('),
    '加号仅用 CSS 隐藏，不删除节点或 Alpine 事件属性');
const normalize123avTitleStyle = new Function(`${normalizerSnippet}; return normalize123avTitleStyle;`)();
const styleNode = {
    dataset: { mveFontScaled: '1' },
    style: {
        values: { 'font-size': '11.25px', 'line-height': '1.35' },
        removeProperty(k) { delete this.values[k]; },
    },
};
normalize123avTitleStyle(styleNode);
assert(!styleNode.style.values['font-size'] && !styleNode.style.values['line-height'],
    '采集时清除旧内联字号和行高，让响应式 CSS 在翻译前后一致生效');
assert(!styleNode.dataset.mveFontScaled, '清除旧版译文缩放标记，避免残留 11.25px 内联字号');
assert(source.includes("if (SITE === '123av') return enhance123avTitles();"), 'enhanceTitles 分发到 123AV 流程');
assert(source.includes("if (SITE === '123av') safe('123av-ui', init123avUi);"), 'init 启动 123AV 界面增强');
assert(source.includes("if (SITE === '123av') safe('titles', enhanceTitles);"),
    '123AV 冷启动立即执行标题链，不必等刷新或首个定时器');
assert(source.includes("if (SITE === '123av') window.addEventListener('load', () => safe('titles', enhanceTitles), { once: true });"),
    '123AV 在 load 时再补跑一次标题链');
assert(source.includes('runNames();') && source.includes('[600, 2200, 6000].forEach((ms) => setTimeout(runNames, ms));'),
    '演员译名立即执行并保留多轮补跑');
assert(source.includes("observe(SITE === '123av' ? document.documentElement : document.body"),
    '123AV 观察器挂在 documentElement，整个 body 被替换后仍有效');
const startObserverSnippet = extractFunction('    function startObserver()', '    /**\n     * 标题链启动节奏');
function runObserver(site) {
    let callback;
    let observed;
    let recoveries = 0;
    let titleRuns = 0;
    class MutationObserverStub {
        constructor(cb) { callback = cb; }
        observe(target) { observed = target; }
    }
    const document = { documentElement: 'documentElement', body: 'body' };
    const startObserver = new Function(
        'SITE', 'MutationObserver', 'safe', 'recover123avUi',
        'debouncedRelocate', 'debouncedReapplyTitles', 'document',
        `${startObserverSnippet}; return startObserver;`
    )(
        site, MutationObserverStub, (name, fn) => fn(), () => { recoveries++; },
        () => {}, () => { titleRuns++; }, document
    );
    startObserver();
    callback();
    return { observed, recoveries, titleRuns };
}
const cnObserver = runObserver('123av');
assert(cnObserver.observed === 'documentElement' && cnObserver.recoveries === 1 && cnObserver.titleRuns === 1,
    '123AV 入口恢复直接响应 DOM 变化，不被标题防抖拖延');
const missavObserver = runObserver('missav');
assert(missavObserver.observed === 'body' && missavObserver.recoveries === 0 && missavObserver.titleRuns === 1,
    '其他站仍观察 body，且不执行 123AV 专属恢复');
assert(source.includes('function recover123avUi()') && source.includes("safe('settings-ui-recover', buildUI)"),
    '检测到首页重渲染移除按钮后自动重建设置入口');
assert(source.includes("film123avState.installed && document.querySelector('.mve-123av-tabbar')") &&
    source.includes('film123avState.installed = false;'),
    '详情 Tab 的 installed 标记以当前 DOM 为准，重渲染后可重新安装');
assert(source.includes("setTextSafe(anchor, want, SITE !== '123av')"),
    '123AV 标题翻译后不再二次缩放，其他站点译文缩放保持不变');

console.log('123AV 标题适配单测全部通过');
