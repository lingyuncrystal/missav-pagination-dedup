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

const header = source.slice(0, source.indexOf('// ==/UserScript=='));
assert(/^\/\/ @version\s+\d+\.\d+\.\d+(?:-dev\.\d+)?$/m.test(header), '版本号为 dev 或正式语义化格式');
assert(header.includes('「我的系列」收藏卡片页'), '头部描述包含我的系列收藏卡片页');

/* ---------------- 真实路由与语言门控 ---------------- */

const pageSnippet = extractFunction('    function is123avMySeriesPage()', '    /** 菜单由站点晚间重渲染');
const pageLocation = { pathname: '/cn/me/following', search: '?type=series' };
const isMySeries = new Function('location', 'is123avCnPage', 'URLSearchParams',
    `${pageSnippet}; return is123avMySeriesPage;`)(
    pageLocation, () => /^\/cn(?:\/|$)/.test(pageLocation.pathname), URLSearchParams);
assert(isMySeries(), '关注页 type=series 识别为我的系列');
pageLocation.search = '?type=actress';
assert(!isMySeries(), '关注页其他类型不误改');
pageLocation.search = '?type=series&sort=videos';
assert(isMySeries(), '系列页保留排序参数时仍可识别');
pageLocation.pathname = '/tw/me/following';
assert(!isMySeries(), '非 CN 页面不启用我的系列');
pageLocation.pathname = '/cn/me/actresses';
assert(!isMySeries(), '我的女演员原页面不被误判为系列页');

/* ---------------- 头像菜单：位置、图标、幂等 ---------------- */

const menuSnippet = extractFunction('    function ensure123avMySeriesMenu()', '    function filter123avMySeries');
let inserted = null;
let insertCount = 0;
const collectionLink = { className: 'usermenu__item' };
const actressLink = { closest: () => menu, previousElementSibling: null };
const menu = {
    querySelector(selector) {
        if (selector.includes('/me/collection')) return collectionLink;
        if (selector.includes('data-mve-my-series')) return inserted;
        return null;
    },
    insertBefore(link, before) {
        assert(before === actressLink, '我的系列必须插在我的女演员之前');
        inserted = link;
        actressLink.previousElementSibling = link;
        insertCount++;
    },
};
const menuDocument = {
    querySelectorAll: (selector) => selector.includes('/me/actresses') ? [actressLink] : [],
    createElement: () => ({ dataset: {}, innerHTML: '' }),
};
const ensureMenu = new Function('document', 'is123avCnPage', `${menuSnippet}; return ensure123avMySeriesMenu;`)(
    menuDocument, () => true);
ensureMenu();
assert(inserted && inserted.href === '/cn/me/following?type=series' &&
    inserted.className === 'usermenu__item' && inserted.innerHTML.includes('我的系列'),
    '入口使用真实系列关注地址、原菜单样式与图标');
assert(menuSnippet.includes('a.usermenu__item[href*="/me/collection"]') &&
    menuSnippet.includes("menu.insertBefore(link, actressLink)"),
    '入口固定位于我的收藏与我的女演员之间');
ensureMenu();
assert(insertCount === 1 && inserted.dataset.mveMySeries === '1',
    '菜单位置正确时复用入口且零 DOM 移动，避免观察器死循环');
actressLink.previousElementSibling = null;
ensureMenu();
assert(insertCount === 2, '菜单位置被站点改乱时仍能恢复到我的女演员之前');
const disabledMenu = new Function('document', 'is123avCnPage', `${menuSnippet}; return ensure123avMySeriesMenu;`)(
    menuDocument, () => false);
const beforeDisabled = insertCount;
disabledMenu();
assert(insertCount === beforeDisabled, '非 CN 页面不插入我的系列入口');

/* ---------------- 卡片搜索：即时过滤、清空恢复与空状态 ---------------- */

const filterSnippet = extractFunction('    function filter123avMySeries(grid, query)', '    /** 只改现有节点的 class/结构');
let emptyNode = null;
const filterDocument = {
    createElement: () => ({ className: '', textContent: '', remove() { emptyNode = null; } }),
};
function makeCard(name) {
    const style = { display: '' };
    let hidden = false;
    let writes = 0;
    Object.defineProperty(style, 'display', {
        get: () => style._display || '',
        set: (value) => { style._display = value; writes++; },
    });
    style._display = '';
    return {
        get hidden() { return hidden; },
        set hidden(value) { hidden = value; writes++; },
        get writes() { return writes; },
        style,
        querySelector: () => ({ textContent: name }),
    };
}
const cards = [makeCard('替代人类厕所'), makeCard('ABC Series')];
const grid = {
    querySelectorAll: (selector) => selector === '.mve-series-card' ? cards : [],
    querySelector: (selector) => selector === '.mve-series-empty' ? emptyNode : null,
    appendChild: (node) => { emptyNode = node; },
};
const filterSeries = new Function('document', `${filterSnippet}; return filter123avMySeries;`)(filterDocument);
filterSeries(grid, 'abc');
assert(cards[0].hidden && cards[0].style.display === 'none' && !cards[1].hidden,
    '搜索按系列名即时过滤且忽略英文大小写');
assert(emptyNode === null, '仍有匹配结果时不显示空状态');
const writesBeforeRepeat = cards.map((card) => card.writes);
filterSeries(grid, 'abc');
assert(cards.every((card, index) => card.writes === writesBeforeRepeat[index]),
    '观察器重复恢复时不写入相同样式，避免 DOM 突变死循环');
filterSeries(grid, '不存在');
assert(cards.every((card) => card.hidden) && emptyNode && emptyNode.textContent === '没有匹配的系列',
    '没有匹配系列时显示空状态');
filterSeries(grid, '');
assert(cards.every((card) => !card.hidden && card.style.display === '') && emptyNode === null,
    '清空搜索恢复全部收藏并移除空状态');

/* ---------------- 原站数据与 Alpine 行为保留 ---------------- */

const enhanceSnippet = extractFunction('    function enhance123avMySeries()', '    function init123avUi()');
assert(enhanceSnippet.includes("heading.textContent = '我的系列'") && enhanceSnippet.includes("document.title = '我的系列 — 123AV'"),
    '系列页标题与浏览器标题完整更新');
assert(enhanceSnippet.includes("form.insertBefore(typeInput, form.firstChild)") &&
    enhanceSnippet.includes("input.name = 'q'") && enhanceSnippet.includes("input.placeholder = '搜索系列…'"),
    '排序仍携带 type=series，并提供我的女演员同款搜索框');
assert(enhanceSnippet.includes("row.insertBefore(link, button || null)") &&
    enhanceSnippet.includes("button.className = 'follow-btn afollow__unfollow'") &&
    !enhanceSnippet.includes('button.remove()') && !enhanceSnippet.includes('button.outerHTML'),
    '保留原取消关注按钮节点和 Alpine 事件，仅切换为女演员卡片按钮样式');
assert(enhanceSnippet.includes("link.className = 'acard'") && enhanceSnippet.includes("row.className = 'afollow mve-series-card'") &&
    enhanceSnippet.includes("list.className = 'agrid'"),
    '关注列表转换为我的女演员同款 acard / afollow / agrid 结构');
assert(enhanceSnippet.includes("metaText.match(/[\\d,]+\\s*个(?:视频|关注者)/g)") &&
    enhanceSnippet.includes("metaParts.join(' · ')"),
    '卡片元信息保留视频数和关注者数，去除卡片不需要的关注时间');
assert(enhanceSnippet.includes("wrap.dataset.mveMySeries === '1'"),
    '已转换页面幂等返回，避免观察器重复改写');
assert(!enhanceSnippet.includes('fetch(') && !enhanceSnippet.includes('httpGet'),
    '我的系列只使用当前关注页数据，不增加网络请求');
assert(source.includes("safe('123av-my-series', enhance123avMySeries)") &&
    source.includes("safe('123av-my-series-recover', enhance123avMySeries)"),
    '首访初始化和 DOM 恢复均接入我的系列');

console.log('123AV 我的系列入口、路由、卡片与搜索单测全部通过');
