import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'missav-enhancer.user.js'), 'utf8');

function assert(condition, message) {
    if (!condition) throw new Error(message);
    console.log('ok', message);
}

function between(start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    if (from < 0 || to < 0) throw new Error(`无法提取测试目标：${start}`);
    return source.slice(from, to);
}

const css = between(
    '        /* ============ 手机端左侧抽屉：菜单项自适应多列',
    '        /* ============ 订阅页：网格 ============ */',
);

assert(css.includes('@media (max-width: 767px)'), '紧凑菜单仅在手机窄屏生效');
assert(css.includes('[role="dialog"].fixed.inset-y-0.start-0'),
    '命中当前无 data-state 的 start-0 左侧 Dialog');
assert(css.includes('[role="dialog"].fixed.inset-y-0.left-0[data-state="open"]'),
    '保留旧版已展开左侧 Dialog 兼容');
assert(css.includes('[data-vaul-drawer-direction="left"][data-state="open"]'),
    '兼容 Vaul 左侧抽屉');
assert(css.includes(':has(> a[href]:nth-child(4))'),
    '至少有四个直接链接的分组才改为网格');
assert(css.includes('ul:has(> li:nth-child(4) > a[href])'),
    '支持 ul > li > a 菜单结构');
assert(css.includes('repeat(auto-fit, minmax(108px, 1fr))'),
    '按抽屉实际可用宽度自适应排列多列');
assert(css.includes('gap: 6px !important') && css.includes('margin: 0 !important'),
    '压缩网格间距并清除原竖排 margin');
assert(css.includes('min-height: 40px !important'),
    '菜单项保留适合触摸的最小高度');
assert(css.includes('justify-content: center !important') && css.includes('text-align: center !important'),
    '菜单文字与图标在网格项内居中');
assert(css.includes('a[href$="/library"]') && css.includes('a[href$="/games"]'),
    '资料库与游戏中心单独修复通用标题样式覆盖');
assert(css.includes('flex-direction: row !important') && css.includes('flex-wrap: nowrap !important'),
    '资料库与游戏中心的图标和文字保持同一行');
assert(css.includes('justify-content: flex-start !important') && css.includes('text-align: start !important'),
    '两个入口与账户按钮一样从左对齐');
assert(!css.includes('fetch(') && !css.includes('httpGet') && !css.includes('<img'),
    '菜单增强不发起请求也不获取图片');
assert(source.includes('不搬动 React 管理的节点，也不绑定点击事件'),
    '实现保持原 React DOM 和菜单交互不变');
