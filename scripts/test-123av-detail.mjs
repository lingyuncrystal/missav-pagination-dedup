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
assert(header.includes('演员/制作商中文名'), '脚本描述包含新增的演员/制作商中文名功能');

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
assert(/function film123avSlug\(\)[\s\S]*?\/\^\\\[a-z-\]\+\\\/v\\\//.test(slugSnippet) ||
    /pathname\.match\(\/\^\\\/\[a-z-\]\+\\\/v\\\//.test(slugSnippet),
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

// 切换行为：简介正文与信息列表必须一起跟随「详情」Tab 隐藏/恢复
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

/* ---------------- 译名搜索词与解析 ---------------- */

const termSnippet = extractFunction('    function nameSearchTerm(slug)', '    /** 从 GetAV 搜索结果 HTML');
const nameSearchTerm = new Function(`${termSnippet}; return nameSearchTerm;`)();
assert(nameSearchTerm('hikaru-miyanishi') === 'hikaru miyanishi', '演员罗马音 slug 转换为搜索词');
assert(nameSearchTerm('sex-agentmousouzoku') === 'sex agentmousouzoku', '制作商罗马音 slug 转换为搜索词');

const parseSnippet = extractFunction('    function parseGetavName(html, kind)', '    async function fetchGetavName');
class DOMParserStub {
    parseFromString(html) {
        return {
            querySelectorAll: () => [...html.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => ({
                getAttribute: () => m[1],
                textContent: m[2],
            })),
        };
    }
}
const parseGetavName = new Function('DOMParser', 'HAN_RE', `${parseSnippet}; return parseGetavName;`)(DOMParserStub, /[一-鿿]/);
const actorHtml = '<a href="/zh/stars/1003">宫西光</a><a href="/zh/stars/1003">宫西光</a>' +
    '<a href="/zh/stars/977">今井勇太</a><a href="/zh/stars/1003">宫西光</a>';
assert(parseGetavName(actorHtml, 'actor') === '宫西光', '按出现次数取最可能的演员中文名');
assert(parseGetavName('<a href="/zh/stars/1">Hikaru Miyanishi</a>', 'actor') === null,
    '非汉字结果不采信（避免把罗马音当译文）');
assert(parseGetavName(actorHtml, 'maker') === null, '演员链接不会被误当成制作商译名');
const makerHtml = '<a href="/zh/makers/3">妄想族</a><a href="/zh/makers/3">妄想族</a><a href="/zh/makers/9">MOODYZ</a>';
assert(parseGetavName(makerHtml, 'maker') === '妄想族', '制作商中文名同样按出现次数提取');

const makerSourceSnippet = extractFunction('    function parse123avMakerName(html, slug)', '    async function fetch123avMakerName');
const parse123avMakerName = new Function('DOMParser', 'HAN_RE', `${makerSourceSnippet}; return parse123avMakerName;`)(
    DOMParserStub, /[一-鿿]/);
const makerJaHtml = '<a href="/ja/makers/sex-agentmousouzoku">Sex Agent/妄想族</a>';
assert(parse123avMakerName(makerJaHtml, 'sex-agentmousouzoku') === '妄想族',
    '123AV 日文详情按制作商链接精确提取中文原名');
assert(parse123avMakerName('<a href="/ja/makers/premium">Premium</a>', 'premium') === '',
    '纯英文制作商不误判为中文');
assert(parse123avMakerName('<a href="/ja/makers/s1-number-one-style">ｴｽﾜﾝ ﾅﾝﾊﾞｰﾜﾝｽﾀｲﾙ</a>', 's1-number-one-style') === '',
    'S1 日文详情只有片假名，不伪造成汉字译名');
assert(parse123avMakerName(makerJaHtml, 'other-maker') === '', '制作商 slug 不匹配时拒绝取错名字');

const localGetSnippet = extractFunction('    async function httpGet123avPage(url)', '    /** 123AV 日文详情会把制作商');
let nativeCalls = 0;
let gmCalls = 0;
const localGet = new Function('fetch', 'httpGet', 'log', `${localGetSnippet}; return httpGet123avPage;`)(
    async () => { nativeCalls++; return { status: 200, text: async () => '<h1>演员</h1>' }; },
    async () => { gmCalls++; return { status: 200, text: 'GM 回退' }; }, () => {});
const localRes = await localGet('https://123av.com/ja/actresses/momoe-horikita');
assert(localRes.text === '<h1>演员</h1>' && nativeCalls === 1 && gmCalls === 0,
    '123AV 日文页优先走原生同源请求，兼容 Alook 且不再调用 GM 同源请求');
const fallbackGet = new Function('fetch', 'httpGet', 'log', `${localGetSnippet}; return httpGet123avPage;`)(
    async () => { throw new Error('原生请求失败'); },
    async () => ({ status: 200, text: 'GM 回退' }), () => {});
assert((await fallbackGet('https://123av.com/ja/actresses/momoe-horikita')).text === 'GM 回退',
    '原生同源请求异常时仍可回退 GM，其他脚本管理器不受影响');

/* ---------------- 译名流程：免费源优先、Key 兜底 ---------------- */

assert(source.includes("const url = 'https://getav.net/zh/search?q=' + encodeURIComponent(term);"),
    '免费源按罗马音搜索 GetAV 中文页');
assert(source.includes('if (!names.length || !config.apiKey) return [];'),
    '大模型兜底仅在填了 Key 时才调用');
assert(/有通行中文译名用通行译名/.test(source) && /Mousouzoku→妄想族/.test(source),
    '大模型提示词包含演员与制作商的通行译名规则');
assert(source.includes('chip.title = original'), '替换后 title 保留原名供核对');
assert(source.includes('MAKER_NAME_ALIASES[t.slug] || await fetch123avMakerName(t.slug)'),
    '制作商先核对可靠品牌别名，再读取 123AV 日文详情');
assert(source.includes("'s1-number-one-style': '艾斯万（S1）'"),
    'S1 Number One Style 使用通行中文名艾斯万并保留 S1 识别');
assert(source.includes('zh = await fetchFollowedName(t.slug)'),
    '详情演员改用日文原名精确匹配，不再直接使用罗马音频次结果');
assert(source.includes("'kaede-fua': '枫富爱'") && source.includes('ACTOR_NAME_ALIASES[slug]'),
    'Kaede Fua 使用已核实的本地别名，避免手机跨站反查失败时显示原文');
assert(source.includes('hit.hitVersion === NAME_HIT_VERSION') && source.includes('hitVersion: NAME_HIT_VERSION'),
    '旧版演员正缓存按策略版本重验，避免持续复用错配译名');
assert(source.includes('hit.missVersion === NAME_MISS_VERSION') && source.includes('missVersion: NAME_MISS_VERSION') &&
    source.includes('const NAME_MISS_VERSION = 4;'),
    '负缓存带策略版本，Alook 原生同源请求修复后旧失败记录会自动重试');
assert(source.includes('let namesRerun = false;') && source.includes("safe('123av-names-rerun', enhance123avNames)"),
    '详情查询期间发生 DOM 重建时自动补跑，不静默丢任务');
assert(source.includes("return /\\/(?:actresses?|actors?|stars?|makers?|studios?)\\//i.test(href);"),
    '只改写演员/制作商 chip，跳过类别与标签');
assert(source.includes("safe('123av-names', enhance123avNames)"), '译名增强纳入定时调度并带容错');

console.log('123AV 详情增强单测全部通过');
