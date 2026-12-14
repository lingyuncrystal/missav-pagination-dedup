import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'missav-enhancer.user.js'), 'utf8');

const from = source.indexOf('    let jableHeightTimer = 0;');
const to = source.indexOf('    function initJableUi()', from);
if (from < 0 || to < 0) throw new Error('无法提取 Jable 标题高度对齐函数');

const snippet = source.slice(from, to);
const make = new Function('document', `
    ${snippet};
    return normalizeJableTitleHeights;
`);

function assert(cond, msg) {
    if (!cond) throw new Error(msg);
    console.log('ok', msg);
}

function title(group, natural) {
    const box = { cls: 'video-img-box' };
    const el = {
        _natural: natural,
        _forced: 0,
        style: {
            props: {},
            removeProperty(name) {
                if (name === 'min-height') { delete this.props[name]; el._forced = 0; }
            },
            setProperty(name, value) {
                this.props[name] = value;
                if (name === 'min-height') el._forced = parseFloat(value);
            },
        },
        getClientRects: () => [{}],
        getBoundingClientRect: () => ({ height: el._forced || el._natural }),
        closest(sel) {
            if (sel === '.video-img-box') return box;
            if (sel === '.owl-stage, .row') return group;
            return null;
        },
    };
    return el;
}

{
    const carousel = { name: 'owl-stage' };
    const list = { name: 'row' };
    const titles = [
        title(carousel, 16.8), title(carousel, 50.4), title(carousel, 33.6), title(carousel, 67.2),
        title(list, 16.8), title(list, 33.6),
    ];
    const document = {
        body: { offsetHeight: 1 },
        querySelectorAll: () => titles,
    };
    const normalize = make(document);

    normalize();
    assert(titles.slice(0, 4).every((t) => t.style.props['min-height'] === '68px'),
        '轮播内标题统一到同组最大自然高度（68px）');
    assert(titles.slice(4).every((t) => t.style.props['min-height'] === '34px'),
        '普通列表单独分组，不被轮播的长标题撑高');

    normalize();
    assert(titles.slice(0, 4).every((t) => t.style.props['min-height'] === '68px')
        && titles.slice(4).every((t) => t.style.props['min-height'] === '34px'),
    '重复执行不会把上次 min-height 当自然高度越滚越大');
}
