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

function title({ stage = null, natural, cardCount = 0, first = true, initialMin = 0 }) {
    const box = { cls: 'video-img-box' };
    const cards = Array.from({ length: cardCount }, (_, index) => index === 0 && first ? box : {});
    if (cardCount && first) cards[0] = box;
    const item = cardCount ? {
        querySelectorAll: (sel) => sel === '.video-img-box' ? cards : [],
    } : null;
    const el = {
        _natural: natural,
        _forced: initialMin,
        style: {
            props: initialMin ? { 'min-height': initialMin + 'px' } : {},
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
            if (sel === '.owl-item') return item;
            if (sel === '.owl-stage') return stage;
            return null;
        },
    };
    return el;
}

{
    const carousel = { name: 'owl-stage-a' };
    const otherCarousel = { name: 'owl-stage-b' };
    const titles = [
        title({ stage: carousel, natural: 16.8, cardCount: 2 }),
        title({ stage: carousel, natural: 50.4, cardCount: 2, first: false }),
        title({ stage: carousel, natural: 50.4, cardCount: 2 }),
        title({ stage: carousel, natural: 33.6, cardCount: 2, first: false }),
        title({ natural: 16.8, initialMin: 68 }),
        title({ natural: 33.6, initialMin: 68 }),
        title({ stage: carousel, natural: 16.8, cardCount: 1, initialMin: 68 }),
        title({ stage: otherCarousel, natural: 67.2, cardCount: 2 }),
    ];
    const document = {
        body: { offsetHeight: 1 },
        querySelectorAll: () => titles,
    };
    const normalize = make(document);
    const expected = ['51px', undefined, '51px', undefined, undefined, undefined, undefined, '68px'];

    normalize();
    assert(titles.every((t, i) => t.style.props['min-height'] === expected[i]),
        '只统一多卡轮播第一张卡标题，普通列表和其余标题不保留 min-height');
    assert(titles[7].style.props['min-height'] === '68px'
        && titles[0].style.props['min-height'] === '51px',
    '不同轮播容器独立计算最大自然高度');

    normalize();
    assert(titles.every((t, i) => t.style.props['min-height'] === expected[i]),
        '重复执行不会把旧 min-height 当自然高度，也不会恢复普通列表空白');
}
