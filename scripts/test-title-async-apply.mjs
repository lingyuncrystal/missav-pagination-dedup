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

const resolveSnippet = extract('    async function resolveVia(slugs, fetchTitle, src, concurrency = 2) {', '    const resolveViaGetav');
const applied = [];
const resolveVia = new Function('setZh', 'saveCache', 'applyCached', 'collectCards', 'cache',
    `${resolveSnippet}; return resolveVia;`)(
    () => true,
    () => {},
    () => applied.push(Date.now()),
    () => [],
    {},
);

const resolvers = [];
const pending = resolveVia(['a', 'b', 'c', 'd', 'e'], (s) => new Promise((r) => resolvers.push({ s, r })), 'getav', 2);
assert(resolvers.length === 2, '首批只发 2 个请求');
resolvers[0].r('A');
resolvers[1].r('B');
await new Promise((r) => setTimeout(r, 0));
assert(applied.length === 2, '首批一到就回写，不等剩余请求');
resolvers[2].r('C');
resolvers[3].r('D');
await new Promise((r) => setTimeout(r, 0));
assert(applied.length === 4, '第二批继续逐批回写');
resolvers[4].r('E');
await pending;
assert(applied.length === 5, '最后一批完成后全部回写');

assert(source.includes("resolveVia(slugs, fetchGetavTitle, 'getav', 4)"), 'GetAV 主流程使用 4 并发');
assert(source.includes("resolveVia(slugs, fetchMankoTitle, 'manko', 2)"), 'Manko 仍使用 2 并发');

const splitSnippet = extract('    function splitGetavQueries(slugs) {', '    function scheduleGetavUpgrade(slugs) {');
const upgradeCache = {
    cached: { zh: '已缓存标题', zhSrc: 'manko' },
    fresh: { zh: '已有标题', zhSrc: 'getav', getavTitleVersion: 1 },
};
const splitGetavQueries = new Function('needGetavQuery', 'cache', 'GETAV_TITLE_VERSION',
    `${splitSnippet}; return splitGetavQueries;`)(() => ['cached', 'fresh', 'missing'], upgradeCache, 1);
const { urgent, upgradeOnly } = splitGetavQueries([]);
assert(upgradeOnly.join() === 'cached' && urgent.join() === 'fresh,missing',
    '旧缓存的重查从主流程拆出，缺中文/待升级译文仍走主流程');

assert(source.includes('if (upgradeOnly.length) scheduleGetavUpgrade(upgradeOnly);'),
    '三条主流程结束后才安排后台升级');
assert(source.includes("function backgroundUpgradeGetav(slugs)") && source.includes("if (location.href !== href || running)"),
    '后台升级低并发慢启动，翻页或再次翻译时让位');

console.log('标题分批回写与后台升级夹具全部通过');
