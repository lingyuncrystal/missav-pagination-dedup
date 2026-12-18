import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'missav-enhancer.user.js'), 'utf8');

function assert(condition, message) {
    if (!condition) throw new Error(message);
    console.log('ok', message);
}

function extract(start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    if (from < 0 || to < 0) throw new Error('无法提取：' + start);
    return source.slice(from, to);
}

class DOMParserStub {
    parseFromString(html) {
        return {
            querySelector(selector) {
                if (selector !== 'h1') return null;
                const m = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
                return m ? { textContent: m[1].replace(/<[^>]*>/g, '') } : null;
            },
            querySelectorAll(selector) {
                if (!selector.includes('/zh/stars/')) return [];
                return [...html.matchAll(/<a[^>]*href="([^"]*\/zh\/stars\/\d+)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => {
                    const classes = (m[2].match(/class="([^"]*)"/) || [, ''])[1].split(/\s+/);
                    return {
                        getAttribute: () => m[1],
                        textContent: m[2].replace(/<[^>]*>/g, '').trim(),
                        querySelector: (q) => q.startsWith('.') && classes.includes(q.slice(1)) ? {} : null,
                    };
                });
            },
        };
    }
}

const parseSnippet = extract('    function parseGetavTitle(html, slug) {', '    /**\n     * 按番号查 GetAV 中文标题');
const parseGetavTitle = new Function('DOMParser', `${parseSnippet}; return parseGetavTitle;`)(DOMParserStub);
const actress = (id, name, female = true) =>
    `<a href="/zh/stars/${id}"><div class="h-6 ring-2 ${female ? 'ring-pink-400' : 'ring-blue-400'}"></div><span>${name}</span></a>`;
const h1 = (text) => `<h1>${text}</h1>`;

assert(parseGetavTitle(h1('ROYD-359 辣妹榨到极限！') + actress(1, '木下日葵') + actress(2, '玉米饼铃木', false), 'royd-359') ===
    'ROYD-359 辣妹榨到极限！ 木下日葵', '单人女演员且标题缺名字时补在末尾，男演员不计数');
assert(parseGetavTitle(h1('JUR-945 不伦情事 玉井晴香 写真照与内裤套装') + actress(1, '玉井晴香') + actress(2, '北山诗萝', false), 'jur-945') ===
    'JUR-945 不伦情事 玉井晴香 写真照与内裤套装', '标题已含女演员名时不重复追加');
assert(parseGetavTitle(h1('JUQ-986 两名偷窃人妻') + actress(1, '庵姬花') + actress(2, '小花暖') + actress(3, '羽田', false), 'juq-986') ===
    'JUQ-986 两名偷窃人妻', '多位女演员不加名字，避免标题塞满演员表');
assert(parseGetavTitle(h1('ABC-123 单人作品') + actress(1, '小花') + actress(1, '小花'), 'abc-123') ===
    'ABC-123 单人作品 小花', '同一演员重复链接只补一次');
assert(parseGetavTitle(h1('404'), 'abc-123') === null, '异常页面仍返回 null');

const cache = {};
const ZH_SRC_PRIORITY = { getav: 4, manko: 3, jable: 2, llm: 1 };
const setZhSnippet = extract('    function setZh(slug, zh, src) {', '    const PROMPT_VERSION');
const makeSetZh = (site, target) => new Function('cache', 'ZH_SRC_PRIORITY', 'GETAV_TITLE_VERSION', 'SITE',
    `${setZhSnippet}; return setZh;`)(target, ZH_SRC_PRIORITY, 1, site);
const setZh = makeSetZh('missav', cache);
assert(setZh('abc-123', 'ABC-123 单人作品 小花', 'getav') === true && cache['abc-123'].getavTitleVersion === 1,
    '跨站写入的 GetAV 标题带格式版本标记');
delete cache['abc-123'].getavTitleVersion;
assert(setZh('abc-123', 'ABC-123 单人作品 小花', 'getav') === true && cache['abc-123'].getavTitleVersion === 1,
    '旧格式缓存即使标题相同也标记为待升级');
const getavCache = {};
const setZhOnGetav = makeSetZh('getav', getavCache);
assert(setZhOnGetav('abc-456', 'ABC-456 网站原标题', 'getav') === true &&
    getavCache['abc-456'].zh === 'ABC-456 网站原标题' && !getavCache['abc-456'].getavTitleVersion,
'GetAV 本站标题只入缓存，不写升级标记、不触发跨站补名流程');
const querySnippet = extract('    function needGetavQuery(slugs) {', '    /* ---------------- Kimi 大模型翻译 ----------------');
const queryCache = {
    'atid-379': { zh: 'ATID-379 舔舐侵犯 义父的欲望4', zhSrc: 'manko', zhAt: Date.now() },
    'fresh-llm': { zh: 'FRESH-001 机翻标题', zhSrc: 'llm', zhAt: Date.now(), getavTitleVersion: 1 },
};
const needGetavQuery = new Function('cache', 'UPGRADE_AFTER', 'GETAV_TITLE_VERSION',
    `${querySnippet}; return needGetavQuery;`)(queryCache, 3 * 24 * 3600 * 1000, 1);
assert(needGetavQuery(['atid-379']).length === 1, '旧 Manko 缓存也重查 GetAV，才能拿到补名后的标题');
queryCache['atid-379'].getavTitleVersion = 1;
assert(needGetavQuery(['atid-379']).length === 0, '升级后不再重复重查');
assert(needGetavQuery(['fresh-llm']).length === 0, '新格式 llm 缓存仍按原有 3 天节奏升级');

console.log('GetAV 单人影片标题补女演员名夹具全部通过');
