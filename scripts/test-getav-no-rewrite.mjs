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

const processSnippet = extract('    function processGetavDom() {', '    /** GetAV 主流程');
assert(!processSnippet.includes('applyCached('), 'GetAV 本站 DOM 处理只入缓存，不把缓存标题写回卡片');
assert(processSnippet.includes('setZh(slug, orig, \'getav\')'), 'GetAV 本站标题仍然入缓存供跨站复用');

const enhanceSnippet = extract('    async function enhanceGetavTitles() {', '    /* ---------------- 123AV');
assert(!enhanceSnippet.includes('applyCached('), 'GetAV 本站大模型兜底也只写缓存，不改页面标题');
assert(source.includes("if (SITE !== 'getav') applyCached(collectCards());"),
    '导入缓存后不会在 GetAV 本站回写标题');

console.log('GetAV 本站标题不回写夹具全部通过');
