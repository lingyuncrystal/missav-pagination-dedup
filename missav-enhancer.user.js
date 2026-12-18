// ==UserScript==
// @name         MissAV 综合增强（含 Jable / GetAV）
// @namespace    https://missav.ws/
// @version      4.0.31-dev.37
// @description  四站（MissAV / Jable / GetAV / 123AV）通用增强：中文标题链按「缓存 → GetAV 精校中字 → Manko 中文资料 → 大模型兜底」解析，番号为主键跨站复用，不填 Key 也能用；MissAV 翻页去重、片单网格化、预览独占、影片介绍（netflav 主源 + 7mmtv 兜底）；Jable 标题增强与影片介绍；GetAV 标题完整显示、订阅页网格、系列卡、演员 Tab；123AV（仅 /cn）标题修正与完整显示、详情影片介绍 Tab、演员中文名、「我的系列」收藏卡片页、「我的女演员」列表、女演员目录、页脚演员导航与演员专页标题译名，制作商保持原文；123AV 卡片标题按 GetAV 响应式字号 / 1.4 行高显示，隐藏视频封面右上角收藏加号，其他译文保留页面原字号；演员跨页翻译独立执行、缓存立即写回，相同请求自动去重。大模型内置 Kimi / DeepSeek / OpenAI / GLM 预设。
// @author       Phaeton
// @license      MIT
// @icon         https://missav.ws/favicon.ico
// @updateURL    https://raw.githubusercontent.com/lingyuncrystal/missav-pagination-dedup/dev/missav-enhancer.user.js
// @downloadURL  https://raw.githubusercontent.com/lingyuncrystal/missav-pagination-dedup/dev/missav-enhancer.user.js
// @match        https://missav.ws/*
// @match        https://missav.com/*
// @match        https://missav.ai/*
// @match        https://jable.tv/*
// @match        *://getav.net/*
// @match        *://*.getav.net/*
// @match        *://getav.co/*
// @match        *://*.getav.co/*
// @match        *://getav.live/*
// @match        *://*.getav.live/*
// @match        *://getav.top/*
// @match        *://*.getav.top/*
// @match        *://getav.me/*
// @match        *://*.getav.me/*
// @match        https://123av.com/cn
// @match        https://123av.com/cn/*
// @match        https://www.123av.com/cn
// @match        https://www.123av.com/cn/*
// @match        https://123av.me/cn
// @match        https://123av.me/cn/*
// @match        https://www.123av.me/cn
// @match        https://www.123av.me/cn/*
// @include      /^https:\/\/(?:www\.)?123av\.com\/cn(?:[/?#]|$)/
// @include      /^https:\/\/(?:www\.)?123av\.me\/cn(?:[/?#]|$)/
// MissAV 经常更换域名后缀，用 @include 正则兜底所有 missav.<TLD> 变体
// （正则要求 missav. 后紧跟纯字母 TLD 和 /，不会被 missav.evil.com 这类域名欺骗）
// @include      /^https?:\/\/([^/]*\.)?missav\.[a-z]{2,}\//
// @run-at       document-start
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @grant        unsafeWindow
// @connect      getav.net
// @connect      getav.co
// @connect      getav.live
// @connect      getav.top
// @connect      getav.me
// @connect      jable.tv
// @connect      netflav.com
// @connect      7mmtv.sx
// @connect      manko.fun
// @connect      healertanker.com
// @connect      alpharomeo.shop
// @connect      api.moonshot.cn
// @connect      api.deepseek.com
// @connect      api.openai.com
// @connect      open.bigmodel.cn
// @connect      *
// ==/UserScript==

(function () {
    'use strict';

    /* ================================================================
     * 模块〇 utils：共享工具
     * 凡是两个以上模块需要的能力都沉到这里；业务模块之间不互相调用，
     * 只通过共享的 DOM 约定（.thumbnail、dataset 标记）间接协作。
     * ================================================================ */

    const LOG_PREFIX = '[MissAV 综合增强]';

    /** 站点识别：rescue/grid/dedup/preview 是 MissAV 专属，getav-ui 是 GetAV 专属；titles 与设置面板四站共用 */
    const SITE = /(^|\.)jable\.tv$/i.test(location.hostname) ? 'jable'
        : /(^|\.)getav\.(?:net|co|live|top|me)$/i.test(location.hostname) ? 'getav'
        : /(^|\.)123av\.(?:com|me)$/i.test(location.hostname) ? '123av'
        : 'missav';

    /** 123AV 只增强简体中文路径；运行时判断也覆盖同页语言切换，避免样式与译名留在其他语言页。 */
    function is123avCnPage() {
        return SITE === '123av' && /^\/cn(?:\/|$)/i.test(location.pathname);
    }

    /** 统一日志（用 warn 级别，普通控制台过滤 info 时仍可见） */
    function log(...args) {
        console.warn(LOG_PREFIX, ...args);
    }

    /**
     * 短轮询等待某个条件成立，返回 Promise<boolean>（true = 条件达成）。
     * 页面是服务端渲染 + Alpine，document-idle 时 DOM 通常已就绪；
     * 轮询几秒应对慢网络 / 客户端渲染。超时静默放弃，由调用方降级。
     */
    function waitFor(checkFn, { interval = 300, tries = 20 } = {}) {
        return new Promise((resolve) => {
            let n = 0;
            const timer = setInterval(() => {
                let ok = false;
                try {
                    ok = checkFn();
                } catch (e) {
                    log(e);
                }
                if (ok || ++n > tries) {
                    clearInterval(timer);
                    resolve(!!ok);
                }
            }, interval);
        });
    }

    /** 尾随防抖：合并 MutationObserver 的高频回调 */
    function debounce(fn, ms) {
        let timer = null;
        return (...args) => {
            clearTimeout(timer);
            timer = setTimeout(() => fn(...args), ms);
        };
    }

    /**
     * 安全改写元素文本：优先改「文本节点的值」，不替换节点本身。
     * GetAV 已迁到 React（Next.js），React 的 fiber 持有服务端生成的文本节点引用；
     * 一旦我们按老办法 `el.textContent = ...` 整块换掉，React 之后卸载该节点时
     * removeChild 一个已脱离文档的旧节点会抛 NotFoundError，直接搞崩页面。
     * 改 nodeValue 则引用不变，React 自己重渲染时也能正常覆盖。
     * 附带好处：characterData 变动不触发 childList 型 MutationObserver，不会自我回环。
     * 结构复杂（含元素子节点）时退回整块替换，并计数供诊断面板上报。
     */
    const textWrites = { node: 0, block: 0, samples: [] };

    function setTextSafe(el, text, isTranslated) {
        if (!el) return false;
        if (isTranslated) restoreTranslatedFont(el); // 清理旧版缩放，译文保留站点原字号
        const kids = el.childNodes;
        if (kids.length === 1 && kids[0].nodeType === Node.TEXT_NODE) {
            if (kids[0].nodeValue !== text) kids[0].nodeValue = text;
            textWrites.node++;
            return true;
        }
        if (!el.children.length) {
            // 纯文本多节点：只改第一个、其余置空——删节点会破坏 React 的引用
            let first = true;
            for (const n of kids) {
                if (n.nodeType !== Node.TEXT_NODE) continue;
                n.nodeValue = first ? text : '';
                first = false;
            }
            if (!first) {
                textWrites.node++;
                return true;
            }
        }
        el.textContent = text;
        textWrites.block++;
        // 记录前 3 个「整块替换」节点，诊断面板展示——这类节点结构复杂，
        // 是 React 站点上唯一还可能引发卸载异常的写入口，便于远程定位
        if (textWrites.samples.length < 3) {
            const cls = (el.getAttribute && el.getAttribute('class')) || '';
            textWrites.samples.push(el.tagName.toLowerCase() + (cls ? '.' + cls.split(/\s+/)[0] : ''));
        }
        return false;
    }

    /** 译文不再改字号；仅清除旧版脚本明确标记过的内联缩放，避免误删站点自己的样式。 */
    function restoreTranslatedFont(el) {
        if (!el || !el.style || !el.dataset || el.dataset.mveFontScaled !== '1') return;
        el.style.removeProperty('font-size');
        delete el.dataset.mveFontScaled;
    }

    /** 有限并发：大列表（如 123AV 女演员目录一页 24 个）不能一次性全发跨站请求 */
    async function mapWithLimit(items, limit, fn) {
        const out = new Array(items.length);
        let cursor = 0;
        const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
            while (cursor < items.length) {
                const i = cursor++;
                out[i] = await fn(items[i], i);
            }
        });
        await Promise.all(workers);
        return out;
    }

    /**
     * MissAV 给带字幕/无码版本的详情页 URL 追加后缀（如 ipzz-963-chinese-subtitle）。
     * 番号是跨站同一性主键（缓存键 + GetAV 查询参数 + netflav 影片介绍查询），必须剥掉后缀
     * 还原成标准番号，否则 GetAV 查询全部 404、缓存键被污染、跨站复用失效。
     * Jable / GetAV 各自解析出 slug 后也复用这一个剥离规则。
     */
    function baseCodeFromSlug(raw) {
        // 123AV 常用 -Uncensored-Leaked 后缀（如 mida-903-uncensored-leaked），
        // 不剥掉会让 GetAV / Manko / 跨站缓存全部按错误番号查询
        return String(raw || '').replace(/-(chinese-subtitle|english-subtitle|uncensored-leaked|uncensored-leak|uncensored)$/i, '');
    }

    /** 从链接（或当前 URL）提取番号 slug：路径末段小写并去掉版本后缀，如 madv-646 */
    function slugFromHref(href) {
        try {
            const seg = new URL(href, location.origin).pathname.split('/').filter(Boolean);
            const raw = (seg[seg.length - 1] || '').toLowerCase();
            if (!raw) return null;
            return baseCodeFromSlug(raw) || null;
        } catch {
            return null;
        }
    }

    /* ================================================================
     * 模块一 rescue：反爬挑战页自救
     * 站点偶尔对某个 URL 只返回混淆 JS 验证页（body 极小、无任何内容，
     * 且验证脚本在部分环境（尤其手机）根本不执行，页面永久空白）。
     * 实测同一 URL 加一个无用参数即可绕过（验证按「完整 URL」触发）。
     * ================================================================ */

    function isChallengePage() {
        // 验证页：无卡片无 h1、正文几乎无文本、含混淆脚本特征
        if (document.querySelector('.thumbnail') || document.querySelector('h1')) return false;
        const text = document.body ? document.body.textContent.trim() : '';
        const html = document.documentElement.innerHTML;
        return text.length < 100 && /_0x[0-9a-f]{4,}/i.test(html);
    }

    function rescueChallengePage() {
        const check = () =>
            setTimeout(() => {
                if (!isChallengePage()) return;
                const u = new URL(location.href);
                if (u.searchParams.has('_mve')) return; // 已试过一次，防止循环
                console.warn(LOG_PREFIX, '检测到反爬验证空白页，自动绕过…');
                u.searchParams.set('_mve', Date.now().toString(36));
                location.replace(u.href);
            }, 2000);
        if (document.readyState === 'complete') check();
        else window.addEventListener('load', check, { once: true });
    }

    /* ================================================================
     * 模块二 grid：片单页网格化（仿分类页样式）
     * 只做 class / 位置调整，不碰 Alpine.js 的 x-data / x-ref 绑定，
     * 因此「提交评语」「删除」功能保持可用。
     * ================================================================ */

    const isPlaylistPage = location.pathname.includes('/playlists/');
    let gridUl = null; // 网格化完成的列表容器，供 Observer 纠正 MissAV Plus 注入错位

    function applyGridLayout() {
        // 片单条目列表（页面里唯一一个 mb-12 space-y-8 的 ul）
        const ul = document.querySelector('ul.mb-12.space-y-8');
        if (!ul) return false;
        if (ul.dataset.maeGridified === '1') return true; // 已处理过

        // 1. 容器：竖向列表 -> 分类页同款响应式网格
        ul.classList.remove('space-y-8');
        ul.classList.add('grid', 'grid-cols-2', 'md:grid-cols-3', 'xl:grid-cols-4', 'gap-5');

        ul.querySelectorAll(':scope > li').forEach((li) => {
            // 2. 条目：去掉横向 flex 布局，变成普通块级卡片
            li.classList.remove('sm:flex', 'w-72', 'sm:w-full', 'mx-auto');

            // 3. 缩略图外层包装：去掉固定宽度，让封面铺满卡片
            const wrap = li.querySelector(':scope > div');
            if (wrap) wrap.className = '';

            const thumbnail = li.querySelector('.thumbnail');
            const form = li.querySelector(':scope > form');
            const label = form ? form.querySelector('label') : null;

            // 4. 标题：把表单里的 label 换成分类页同款「图下方标题链接」。
            //    结构与分类页一致（.thumbnail 内的 .my-2.text-sm > a），
            //    只用 class 不加内联样式：装了 MissAV Plus 的用户由其
            //    「完整标题」等设置接管显示效果，未装则为单行截断。
            //    该结构同时被 titles 模块的 collectCards 识别，
            //    因此片单页标题也能自动获得统一的中文标题（缓存/GetAV/Jable/大模型）。
            if (thumbnail && label) {
                const href = (thumbnail.querySelector('a[href]') || {}).href || '#';
                const titleDiv = document.createElement('div');
                titleDiv.className = 'my-2 text-sm text-nord4 truncate';
                const a = document.createElement('a');
                a.className = 'text-secondary group-hover:text-primary';
                a.href = href;
                a.textContent = label.textContent.trim();
                titleDiv.appendChild(a);
                // 放进 .thumbnail.group 内部，和分类页 DOM 结构一致
                thumbnail.appendChild(titleDiv);
                label.remove();
            }

            // 5. 评语表单：默认折叠，加一个小开关，保持卡片整洁
            if (form) {
                form.classList.remove('grow');
                form.style.display = 'none';
                const textarea = form.querySelector('textarea');
                if (textarea) textarea.rows = 2;

                const toggle = document.createElement('button');
                toggle.type = 'button';
                toggle.textContent = '评语 / 删除';
                toggle.className =
                    'mt-1 text-xs text-nord8 hover:text-primary underline underline-offset-2';
                toggle.addEventListener('click', () => {
                    const hidden = form.style.display === 'none';
                    form.style.display = hidden ? '' : 'none';
                    toggle.textContent = hidden ? '收起' : '评语 / 删除';
                });
                // 插到缩略图后面、表单前面
                li.insertBefore(toggle, form);
            }
        });

        ul.dataset.maeGridified = '1';
        gridUl = ul;
        relocateStrayFilterBars(ul);
        return true;
    }

    /**
     * MissAV Plus 在找不到站内排序栏时，会把 .mv-filter-injected-header
     * 注入到片单第一个卡片的包装 div 里，把该卡封面顶下去造成一行图片错位。
     * 把误入卡片的筛选条移到列表容器外（ul 之前），恢复卡片对齐。
     */
    function relocateStrayFilterBars(ul) {
        ul.querySelectorAll(':scope > li .mv-filter-injected-header').forEach((bar) => {
            ul.parentElement.insertBefore(bar, ul);
        });
    }

    /* ================================================================
     * 模块三 dedup：翻页去重（列表页码边界重叠的影片自动隐藏）
     * ================================================================ */

    const DEDUP_STORE_KEY = 'missav-dedup-v1';

    function currentPage() {
        const p = parseInt(new URL(location.href).searchParams.get('page') || '1', 10);
        return Number.isFinite(p) && p > 0 ? p : 1;
    }

    function listKey() {
        const u = new URL(location.href);
        u.searchParams.delete('page');
        u.searchParams.delete('_mve'); // 绕过反爬的缓存破坏参数，不影响列表身份
        return u.pathname + u.search;
    }

    function loadDedupStore() {
        try {
            return JSON.parse(sessionStorage.getItem(DEDUP_STORE_KEY) || '{}');
        } catch {
            return {};
        }
    }

    function saveDedupStore(store) {
        try {
            sessionStorage.setItem(DEDUP_STORE_KEY, JSON.stringify(store));
        } catch {
            /* 存储满时静默放弃，去重退化为当页无效 */
        }
    }

    /** 从卡片元素提取番号 slug（复用 utils 的 slugFromHref） */
    function slugOf(card) {
        const a = card.querySelector('a[href]');
        return a ? slugFromHref(a.href) : null;
    }

    function showNotice(grid, count) {
        const id = 'missav-dedup-notice';
        let bar = document.getElementById(id);
        if (count <= 0) {
            if (bar) bar.remove();
            return;
        }
        if (!bar) {
            bar = document.createElement('div');
            bar.id = id;
            bar.style.cssText =
                'margin:0 0 12px;padding:8px 12px;border-radius:8px;' +
                'background:rgba(59,124,215,.12);border:1px solid rgba(59,124,215,.35);' +
                'color:#9db8dd;font-size:13px;line-height:1.4;';
            grid.parentElement.insertBefore(bar, grid);
        }
        bar.textContent = `已隐藏 ${count} 部与之前页面重复的影片（站点翻页重叠）`;
    }

    function dedup() {
        const hasPagination = !!document.querySelector('a[href*="page="]');
        // 注意：只认 div.grid。grid 模块网格化出来的是 ul，但片单页没有
        // ?page= 翻页链接，hasPagination 前置条件不成立，天然不会误伤
        const grid = [...document.querySelectorAll('div.grid')].find((e) =>
            e.className.includes('xl:grid-cols-4')
        );
        if (!hasPagination || !grid) return false;
        if (grid.dataset.maeDeduped === '1') return true;

        const page = currentPage();
        const store = loadDedupStore();
        const listData = store[listKey()] || { pages: {} };

        const seen = new Set();
        Object.entries(listData.pages).forEach(([p, slugs]) => {
            if (parseInt(p, 10) < page) slugs.forEach((s) => seen.add(s));
        });

        const current = [];
        let hidden = 0;
        grid.querySelectorAll(':scope > *').forEach((card) => {
            const slug = slugOf(card);
            if (!slug) return;
            current.push(slug);
            if (seen.has(slug)) {
                card.style.display = 'none';
                hidden++;
            }
        });

        listData.pages[page] = current;
        store[listKey()] = listData;
        saveDedupStore(store);
        showNotice(grid, hidden);

        grid.dataset.maeDeduped = '1';
        return true;
    }

    /* ================================================================
     * 模块四 preview：预览独占播放
     * 每张卡片自带一个 <video muted loop>（display:none），站点用 Alpine
     * 管理预览：桌面悬停驱动 showPreview，手机点按调用 clickPreview(uuid)
     * 把卡片 id 存进 holdPreviews 数组「保持预览」——video 和封面 img 的
     * hidden class 都由这个数组驱动。站点从不清理旧 id，连点多张卡片
     * 就会多个预览同时挂着播放，浪费流量和性能。
     * 原理：play 事件【不冒泡】，但捕获阶段会经过祖先节点，所以在
     * document 上以捕获方式监听即可截获所有 video 的播放；
     * 新预览开播时：1) 暂停其余预览视频；2) 把其余 id 从 holdPreviews
     * 中移除，让 Alpine 重渲染自动藏起旧视频、还原封面图。
     * （不能只改 class——Alpine 下次重渲染会按旧状态改回去）
     * 只动预览视频，不碰详情页主播放器。
     * ================================================================ */

    /** 判断是否为预览视频（loop 循环或 preview.mp4 源）；详情页主播放器不符合 */
    function isPreviewVideo(v) {
        return v instanceof HTMLVideoElement &&
            (v.loop || /preview/i.test(v.currentSrc || v.src || ''));
    }

    function initPreviewExclusive() {
        document.addEventListener('play', (e) => {
            const v = e.target;
            if (!isPreviewVideo(v)) return;

            // 1. 暂停其余预览视频
            document.querySelectorAll('video').forEach((other) => {
                if (other !== v && isPreviewVideo(other) && !other.paused) {
                    other.pause();
                }
            });

            // 2. 还原封面：从 Alpine 组件数据栈里找 holdPreviews，只保留当前 id。
            //    原地 splice 修改，确保 Alpine 响应式捕获并重渲染 class。
            const keepId = (v.id || '').replace(/^preview-/, '');
            if (!keepId) return;
            document.querySelectorAll('[x-data]').forEach((el) => {
                (el._x_dataStack || []).forEach((frame) => {
                    if (!frame || !Array.isArray(frame.holdPreviews)) return;
                    const rest = frame.holdPreviews.filter((id) => id === keepId);
                    if (rest.length !== frame.holdPreviews.length) {
                        frame.holdPreviews.splice(0, frame.holdPreviews.length, ...rest);
                    }
                });
            });
        }, true); // 第三个参数 true = 捕获阶段监听
    }

    /* ================================================================
     * 模块四-b getav-no-autoplay：GetAV 视频详情禁止自动播放
     * Vidstack 可能通过 player.play() 自动播放，仅删除 autoplay 属性不够。
     * document-start 时装好捕获监听；非用户手势触发的 play/playing 立即暂停。
     * 用户主动点击/按键操作播放器后，把对应 video 加入白名单，后续缓冲恢复、
     * 暂停后继续播放均不受影响。只监听，不在 React 水合前改 DOM。
     * ================================================================ */

    function isGetavVideoDetailPage() {
        return SITE === 'getav' && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?videos\/[^/]+\/?$/i.test(location.pathname);
    }

    const getavManualPlayVideos = new WeakSet();
    let getavManualPlayer = null;
    let getavManualPlayAt = 0;
    let getavNoAutoplayInstalled = false;

    function getavPlayerRoot(target) {
        if (!target || typeof target.closest !== 'function') return null;
        return target.closest('[data-media-player]') || (target.tagName === 'VIDEO' ? target : null);
    }

    function noteGetavManualPlay(event) {
        if (!config.getavNoAutoplay || !isGetavVideoDetailPage() || event.isTrusted === false) return;
        if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
        const player = getavPlayerRoot(event.target);
        if (!player) return;
        getavManualPlayer = player;
        getavManualPlayAt = Date.now();
    }

    function guardGetavAutoplay(video, event) {
        if (!config.getavNoAutoplay || !isGetavVideoDetailPage()) return;
        if (!video || video.tagName !== 'VIDEO' || isPreviewVideo(video)) return;
        const player = getavPlayerRoot(video);
        if (player && player === getavManualPlayer && Date.now() - getavManualPlayAt < 15000) {
            getavManualPlayVideos.add(video);
        }
        video.autoplay = false;
        if (typeof video.removeAttribute === 'function') video.removeAttribute('autoplay');
        if (getavManualPlayVideos.has(video)) return;
        if (!video.paused && typeof video.pause === 'function') video.pause();
        if (event) {
            // play 不可取消，但停止继续传播可避免播放器把这次自动播放当成用户播放。
            if (typeof event.preventDefault === 'function') event.preventDefault();
            if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
        }
    }

    function applyGetavNoAutoplay() {
        if (!config.getavNoAutoplay || !isGetavVideoDetailPage()) return;
        document.querySelectorAll('video').forEach((video) => guardGetavAutoplay(video));
    }

    function initGetavNoAutoplay() {
        if (getavNoAutoplayInstalled) return;
        getavNoAutoplayInstalled = true;
        document.addEventListener('pointerdown', noteGetavManualPlay, true);
        document.addEventListener('keydown', noteGetavManualPlay, true);
        document.addEventListener('play', (event) => guardGetavAutoplay(event.target, event), true);
        document.addEventListener('playing', (event) => guardGetavAutoplay(event.target, event), true);
        window.addEventListener('pageshow', applyGetavNoAutoplay);
    }

    /* ================================================================
     * 模块四-c 123av-preview-no-autoplay：列表卡片预览自动播放拦截
     * 123AV 卡片预览由 Alpine 组件 preview() 管理：
     * - hover 端 mouseenter 延迟 150ms → start() → video.style.display='block' + play()
     * - touch 端 touchstart 直接 start()（列表滑动也会误触发）
     * 站点只有 pause() 才会把 video 隐藏；只 pause 不隐藏会留下原生播放按钮。
     * 本模块：
     * - 无用户手势的 play：调用 Alpine 组件 stop() 隐藏视频并还原封面
     * - 桌面 pointerdown / 键盘：短时窗白名单，保留手动预览
     * - 触摸：拦截 touchstart 避免滑动误触发，仅 touchend 判定为轻点时手动 start()
     * 只动预览视频（isPreviewVideo），不碰详情页主播放器；捕获阶段监听，
     * 对动态插入的 video 同样生效。document-start 安装，早于站点播放器。
     * ================================================================ */
    function is123avVideoDetailPage() {
        return SITE === '123av' && /\/v\/[^/]+/i.test(location.pathname);
    }

    const previewManualVideos = new WeakSet();
    let previewManualTarget = null;
    let previewManualAt = 0;
    let previewManualFrame = null;
    let previewTouch = null;
    let previewGuardInstalled = false;

    function findPreviewFrame(el) {
        let node = el;
        while (node && node !== document.documentElement) {
            const stack = node._x_dataStack;
            if (Array.isArray(stack)) {
                for (const frame of stack) {
                    if (frame && typeof frame.start === 'function' &&
                        typeof frame.stop === 'function' && 'active' in frame) return frame;
                }
            }
            node = node.parentElement;
        }
        return null;
    }

    function notePreviewManual(event) {
        if (!config.noPreviewAutoplay || SITE !== '123av' || is123avVideoDetailPage()) return;
        if (event.isTrusted === false) return;
        // 记录用户手势命中的卡片容器；后续该卡片内的预览播放视为手动触发
        const t = event.target;
        previewManualTarget = (t && typeof t.closest === 'function')
            ? (t.closest('.card, .card__poster, [x-data]') || t) : null;
        previewManualAt = Date.now();
    }

    function notePreviewTouchStart(event) {
        if (!config.noPreviewAutoplay || SITE !== '123av' || is123avVideoDetailPage()) return;
        if (event.isTrusted === false) return;
        const t = event.target;
        if (!t || typeof t.closest !== 'function') return;
        // 收藏按钮等控件不按预览处理，避免影响站点交互
        if (t.closest('button, input, select, textarea')) return;
        const frame = findPreviewFrame(t);
        if (!frame) return;
        const touch = event.touches && event.touches[0];
        previewTouch = {
            frame,
            target: t.closest('.card, .card__poster, [x-data]') || t,
            x: touch ? touch.clientX || 0 : 0,
            y: touch ? touch.clientY || 0 : 0,
            at: Date.now(),
            id: touch ? touch.identifier : null,
        };
        // 截断站点 touchstart → preview.start()，避免滑动列表时自动预览；
        // 不调用 preventDefault，保留卡片点击跳转。
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
    }

    function notePreviewTouchEnd(event) {
        if (!previewTouch) return;
        const pending = previewTouch;
        previewTouch = null;
        if (!config.noPreviewAutoplay || SITE !== '123av' || is123avVideoDetailPage()) return;
        const touch = event.changedTouches && event.changedTouches[0];
        if (!touch) return;
        if (pending.id !== null && touch.identifier !== pending.id) return;
        const moved = Math.hypot((touch.clientX || 0) - pending.x, (touch.clientY || 0) - pending.y);
        if (moved > 12 || Date.now() - pending.at > 700) return;
        // 只有短距离、短时间的轻点才算手动预览；滑动/长按不触发
        if (previewManualFrame && previewManualFrame !== pending.frame) {
            try { previewManualFrame.stop(); } catch (e) {}
        }
        previewManualFrame = pending.frame;
        previewManualTarget = pending.target;
        previewManualAt = Date.now();
        try { pending.frame.start(); } catch (e) {}
    }

    function notePreviewTouchCancel() {
        previewTouch = null;
    }

    function guardPreviewAutoplay(video, event) {
        if (!config.noPreviewAutoplay || SITE !== '123av' || is123avVideoDetailPage()) return;
        if (!video || video.tagName !== 'VIDEO' || !isPreviewVideo(video)) return;
        // 近期用户手势命中同一卡片（或其祖先）→ 手动触发，加入白名单放行
        if (previewManualTarget && Date.now() - previewManualAt < 2000 &&
            (previewManualTarget === video || previewManualTarget.contains?.(video) || video.contains?.(previewManualTarget))) {
            previewManualVideos.add(video);
        }
        if (previewManualVideos.has(video)) return;
        // 无手势的自动播放：暂停 + 隐藏视频（否则原生播放按钮会留在封面上）
        video.autoplay = false;
        if (typeof video.removeAttribute === 'function') {
            video.removeAttribute('autoplay');
            video.removeAttribute('controls');
        }
        if ('controls' in video) video.controls = false;
        if (!video.paused && typeof video.pause === 'function') video.pause();
        if (event) {
            if (typeof event.preventDefault === 'function') event.preventDefault();
            if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
        }
        const frame = findPreviewFrame(video);
        if (frame && typeof frame.stop === 'function') {
            try {
                frame.active = false;
                frame.stop();
            } catch (e) {}
        }
        // 兜底：某些版本 Alpine 未挂数据栈时也要把预览层藏回封面
        if (video.style) video.style.display = 'none';
    }

    function init123avPreviewGuard() {
        if (previewGuardInstalled) return;
        previewGuardInstalled = true;
        document.addEventListener('pointerdown', notePreviewManual, true);
        document.addEventListener('keydown', notePreviewManual, true);
        document.addEventListener('touchstart', notePreviewTouchStart, true);
        document.addEventListener('touchend', notePreviewTouchEnd, true);
        document.addEventListener('touchcancel', notePreviewTouchCancel, true);
        document.addEventListener('play', (event) => guardPreviewAutoplay(event.target, event), true);
        document.addEventListener('playing', (event) => guardPreviewAutoplay(event.target, event), true);
    }

    /* ================================================================
     * 模块四-d getav-long-preview：GetAV 封面改用 MissAV MP4 预览
     * 只有用户触发原短预览的 play 事件后才换源，不请求接口、不加载 hls.js。
     * MissAV 的预览地址由番号与版本 slug 组成：无码卡优先 uncensored-leak，
     * 字幕卡优先 chinese-subtitle；某个版本不存在时依次尝试下一地址，全部
     * 失败则恢复原 MP4。保留 loop，不在 60 秒截停。
     * ================================================================ */

    const getavLongPreviewStates = new WeakMap();
    let getavLongPreviewInstalled = false;

    function normalizeGetavLongPreviewCode(value) {
        const text = baseCodeFromSlug(String(value || '').toLowerCase());
        const match = text.match(/[a-z]{1,12}[-_\s]?\d{1,7}/i);
        return match ? match[0].replace(/[^a-z0-9]/g, '') : '';
    }

    function validMissavPreviewUrl(value) {
        try {
            const url = new URL(String(value || ''));
            if (url.protocol !== 'https:' || url.hostname !== 'd.surrit.com' || url.username || url.password) return null;
            if (!/^\/[a-z0-9-]+\/preview\.mp4$/i.test(url.pathname)) return null;
            return url.href;
        } catch {
            return null;
        }
    }

    function findGetavLongPreviewSlug(video) {
        let node = video;
        for (let depth = 0; node && depth < 8 && node !== document.body; depth++) {
            const link = (typeof node.matches === 'function' && node.matches('a[href*="/videos/"]'))
                ? node : (typeof node.querySelector === 'function' ? node.querySelector('a[href*="/videos/"]') : null);
            const slug = link && slugFromHref(link.href || link.getAttribute('href'));
            if (slug && normalizeGetavLongPreviewCode(slug)) return slug;
            node = node.parentElement;
        }
        return null;
    }

    function buildMissavPreviewUrls(video, slug) {
        // 卡片上的「无码 / 字幕」决定首选 MissAV 版本，避免先请求一个必然不存在的地址。
        let text = '';
        let node = video;
        for (let depth = 0; node && depth < 8 && node !== document.body; depth++) {
            if (node.textContent) text = node.textContent;
            if (text && typeof node.querySelector === 'function' && node.querySelector('a[href*="/videos/"]')) break;
            node = node.parentElement;
        }
        const uncensored = /无码|無碼|uncensored/i.test(text);
        const subtitle = /字幕|chinese/i.test(text);
        const suffixes = uncensored ? ['-uncensored-leak', '-chinese-subtitle', '']
            : subtitle ? ['-chinese-subtitle', '', '-uncensored-leak']
            : ['', '-uncensored-leak', '-chinese-subtitle'];
        return suffixes.map((suffix) => validMissavPreviewUrl(
            'https://d.surrit.com/' + slug + suffix + '/preview.mp4'
        )).filter(Boolean);
    }

    function getavLongPreviewState(video) {
        let state = getavLongPreviewStates.get(video);
        if (!state) {
            state = {
                originalSrc: (typeof video.getAttribute === 'function' && video.getAttribute('src')) || video.currentSrc || video.src,
                originalLoop: video.loop,
                mode: 'original',
                token: 0,
                wantPlay: false,
                failed: false,
                ready: false,
                candidates: [],
                candidateIndex: 0,
                attachTimer: null,
                ignorePauseEvent: false,
                restoring: false,
            };
            getavLongPreviewStates.set(video, state);
        }
        return state;
    }

    function clearGetavLongPreviewTimer(state) {
        if (state.attachTimer) clearTimeout(state.attachTimer);
        state.attachTimer = null;
    }

    function pauseGetavLongPreviewVideo(video, state) {
        if (typeof video.pause !== 'function') return;
        state.ignorePauseEvent = !video.paused;
        video.pause();
    }

    function restoreGetavOriginalPreview(video, state, resume, failed = true) {
        if (!state || state.restoring) return;
        state.restoring = true;
        state.token++;
        state.wantPlay = !!resume;
        state.ready = false;
        state.failed = failed;
        state.mode = 'original';
        clearGetavLongPreviewTimer(state);
        pauseGetavLongPreviewVideo(video, state);
        video.loop = state.originalLoop;
        if (state.originalSrc) video.src = state.originalSrc;
        if (typeof video.load === 'function') {
            try { video.load(); } catch (e) {}
        }
        state.restoring = false;
        if (resume && video.isConnected !== false && typeof video.play === 'function') {
            // failed=true 时 play 捕获监听直接放行，避免回退后再次进入增强流程。
            try {
                const playing = video.play();
                if (playing && typeof playing.catch === 'function') playing.catch(() => {});
            } catch (e) {}
        }
    }

    function currentGetavLongPreviewRequest(video, state, token) {
        return getavLongPreviewStates.get(video) === state && state.token === token &&
            state.wantPlay && video.isConnected !== false && config.getavLongPreview && !isGetavVideoDetailPage();
    }

    function stopOtherGetavLongPreviews(current) {
        document.querySelectorAll('video').forEach((other) => {
            if (other === current) return;
            const state = getavLongPreviewStates.get(other);
            if (!state || (!state.wantPlay && other.paused)) return;
            state.wantPlay = false;
            pauseGetavLongPreviewVideo(other, state);
        });
    }

    function playGetavExternalPreview(video, state, token) {
        if (!currentGetavLongPreviewRequest(video, state, token) || typeof video.play !== 'function') return;
        // 404 等媒体错误除了触发 error，也可能直接拒绝 play()；两者都应尝试下一候选地址，
        // 不能在第一个版本不存在时就恢复原预览（例如 SNOS-006 没有 uncensored-leak）。
        const candidateIndex = state.candidateIndex;
        const failCurrentCandidate = () => {
            if (currentGetavLongPreviewRequest(video, state, token) && state.candidateIndex === candidateIndex) {
                failGetavExternalPreview(video, state, token);
            }
        };
        try {
            const playing = video.play();
            if (playing && typeof playing.catch === 'function') playing.catch(failCurrentCandidate);
        } catch (e) {
            failCurrentCandidate();
        }
    }

    function attachMissavMp4Preview(video, state, token) {
        const url = state.candidates[state.candidateIndex];
        if (!url) {
            restoreGetavOriginalPreview(video, state, state.wantPlay, true);
            return;
        }
        state.mode = 'external';
        state.ready = false;
        clearGetavLongPreviewTimer(state);
        // 保留原站的循环行为；用户只要求替换预览片源，不增加播放时长限制。
        video.loop = state.originalLoop;
        video.src = url;
        if (typeof video.load === 'function') video.load();
        state.attachTimer = setTimeout(() => {
            if (currentGetavLongPreviewRequest(video, state, token) && !state.ready) {
                failGetavExternalPreview(video, state, token);
            }
        }, 15000);
        playGetavExternalPreview(video, state, token);
    }

    function failGetavExternalPreview(video, state, token) {
        if (getavLongPreviewStates.get(video) !== state || state.token !== token || state.restoring) return;
        clearGetavLongPreviewTimer(state);
        if (state.wantPlay && state.candidateIndex + 1 < state.candidates.length) {
            state.candidateIndex++;
            attachMissavMp4Preview(video, state, token);
            return;
        }
        restoreGetavOriginalPreview(video, state, state.wantPlay, true);
    }

    function onGetavLongPreviewPlay(event) {
        const video = event.target;
        if (!config.getavLongPreview || SITE !== 'getav' || isGetavVideoDetailPage()) return;
        if (!video || video.tagName !== 'VIDEO') return;
        let state = getavLongPreviewStates.get(video);
        if (!state && !isPreviewVideo(video)) return;
        state = state || getavLongPreviewState(video);
        state.wantPlay = true;
        stopOtherGetavLongPreviews(video);
        if (state.mode === 'external' || state.failed) return;
        const slug = findGetavLongPreviewSlug(video);
        const candidates = slug ? buildMissavPreviewUrls(video, slug) : [];
        if (!slug || !state.originalSrc || !candidates.length) {
            state.failed = true;
            return;
        }
        state.slug = slug;
        state.candidates = candidates;
        state.candidateIndex = 0;
        const token = ++state.token;
        pauseGetavLongPreviewVideo(video, state);
        attachMissavMp4Preview(video, state, token);
    }

    function onGetavLongPreviewPause(event) {
        const state = getavLongPreviewStates.get(event.target);
        if (!state || state.restoring) return;
        if (state.ignorePauseEvent) {
            state.ignorePauseEvent = false;
            return;
        }
        state.wantPlay = false;
    }

    function onGetavLongPreviewPlaying(event) {
        const state = getavLongPreviewStates.get(event.target);
        if (!state || state.mode !== 'external') return;
        state.ready = true;
        clearGetavLongPreviewTimer(state);
        stopOtherGetavLongPreviews(event.target);
    }

    function onGetavLongPreviewError(event) {
        const video = event.target;
        const state = getavLongPreviewStates.get(video);
        if (!state || state.mode !== 'external' || state.restoring) return;
        // GetAV 的 React 媒体错误监听会直接卸载预览节点：首个候选 404 后节点被移除，
        // 后续候选的 error 不再到达 document，既无法继续探测也恢复不了原预览。
        // 候选地址由本脚本探测，错误只交给本脚本处理，不能传给站点的 React 监听。
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
        else if (typeof event.stopPropagation === 'function') event.stopPropagation();
        failGetavExternalPreview(video, state, state.token);
    }

    function initGetavLongPreview() {
        if (getavLongPreviewInstalled || !config.getavLongPreview) return;
        getavLongPreviewInstalled = true;
        document.addEventListener('play', onGetavLongPreviewPlay, true);
        document.addEventListener('pause', onGetavLongPreviewPause, true);
        document.addEventListener('playing', onGetavLongPreviewPlaying, true);
        document.addEventListener('error', onGetavLongPreviewError, true);
    }

    /* ================================================================
     * 模块五 titles：标题修正（中文标题链：缓存 → GetAV → Manko → 大模型）
     * 大模型服务商预设见 PROVIDERS：选中即自动填好地址与默认模型，
     * 用户只需粘贴 Key；「自定义」保留手填入口（OpenAI 兼容接口）。
     * Jable 走独立流程：中文原标题封面加「字幕」徽章，日文原标题
     * 就在当前页 DOM（无需抓镜像页），llm 模式下大模型翻译为中文。
     * ================================================================ */

    // 预设核对日期 2026-11-13（官方文档/变更日志逐一查证）：
    // - kimi-k2.6 在现行模型列表（k3 始终推理、不适合翻译；k2.6 可关思考提速）
    // - deepseek-chat / deepseek-reasoner 已于 2026-07-24 停用，现行为 v4-flash / v4-pro
    // - gpt-4o-mini 目前可调，但官方已公告 2027-01-14 退役——届时 404 自动发现机制接管
    // - glm-4.7-flash 为现行免费款（glm-4.5-flash 已下线并自动路由到 4.7-flash）
    // modelPrefs：/models 自动发现时的挑选优先级（正则按序匹配），服务商专属
    const PROVIDERS = [
        { id: 'kimi', name: 'Kimi（Moonshot）', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k2.6', keyHint: 'platform.kimi.com', modelPrefs: [/^kimi-k2\.6$/, /^kimi-k2\./, /^kimi-k3/, /^kimi/] },
        { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-flash', keyHint: 'platform.deepseek.com', modelPrefs: [/^deepseek-v4-flash$/, /^deepseek-v4/, /^deepseek/] },
        { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', keyHint: 'platform.openai.com', modelPrefs: [/^gpt-4o-mini$/, /mini/i, /^gpt-4o$/, /^gpt-/] },
        { id: 'glm', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.7-flash', keyHint: 'open.bigmodel.cn', modelPrefs: [/^glm-4\.7-flash$/i, /flash/i, /^glm-4\./i, /^glm-/i] },
        { id: 'custom', name: '自定义…', baseUrl: '', model: '', keyHint: '', modelPrefs: [] },
    ];

    const DEFAULTS = {
        provider: 'kimi', // 大模型服务预设；custom 时用手填的 baseUrl/model
        baseUrl: 'https://api.moonshot.cn/v1',
        apiKey: '',
        model: 'kimi-k2.6',
        showButton: true, // 右下角浮动「译」按钮
        titlesEnabled: true,
        dedupEnabled: true, // 翻页去重总开关（保存后刷新页面生效）
        gridEnabled: true, // 片单网格化总开关（保存后刷新页面生效）
        previewExclusive: true, // 预览独占：新预览播放时自动暂停上一个（保存后刷新页面生效）
        getavNoAutoplay: true, // GetAV 视频详情：禁止自动播放，用户主动播放后不再拦截
        getavLongPreview: true, // GetAV 列表：用户触发预览后直接改用 MissAV 同版本 MP4
        noPreviewAutoplay: true, // 123AV 列表：禁止预览视频自动播放，用户主动点按仍可预览
    };

    const hasGM = typeof GM_setValue === 'function' && typeof GM_getValue === 'function';

    function loadConfig() {
        try {
            const raw = hasGM ? GM_getValue('config', null) : localStorage.getItem('mve-config');
            // Object.assign 自动为旧配置补齐新增字段的默认值，向后兼容
            return Object.assign({}, DEFAULTS, raw ? JSON.parse(raw) : {});
        } catch {
            return Object.assign({}, DEFAULTS);
        }
    }

    function saveConfig(cfg) {
        const raw = JSON.stringify(cfg);
        if (hasGM) GM_setValue('config', raw);
        else localStorage.setItem('mve-config', raw);
    }

    function loadCache() {
        try {
            const raw = hasGM ? GM_getValue('cache', null) : localStorage.getItem('mve-cache');
            return raw ? JSON.parse(raw) : {};
        } catch {
            return {};
        }
    }

    function saveCache(cache) {
        const raw = JSON.stringify(cache);
        if (hasGM) GM_setValue('cache', raw);
        else localStorage.setItem('mve-cache', raw);
    }

    /* ---------------- 中文标题来源优先级 ----------------
     * getav（精校中字）> manko（中文资料）> jable（官方繁中）> llm（大模型译文）。
     * 高优先级来源可以覆盖低优先级；低优先级永远不能覆盖高优先级。
     * 旧缓存条目没有 zhSrc 字段：有 zh 即视为 llm 级（1）。 */
    const ZH_SRC_PRIORITY = { getav: 4, manko: 3, jable: 2, llm: 1 };
    // GetAV 标题格式升级：单人影片会在标题末尾补女演员名；旧缓存需要一次性重查。
    const GETAV_TITLE_VERSION = 1;

    /** 按优先级写入中文标题；返回是否真正发生变更（供保存缓存判断） */
    function setZh(slug, zh, src) {
        const hit = cache[slug] || {};
        const curPri = hit.zh ? (ZH_SRC_PRIORITY[hit.zhSrc] || ZH_SRC_PRIORITY.llm) : 0;
        if ((ZH_SRC_PRIORITY[src] || 0) < curPri) return false; // 低优先级不覆盖
        // GetAV 本站直接从卡片 DOM 取标题，不解析演员、也不需要改显示；
        // 不写版本标记，跨站首次用到时仍会重查一次带补名的精校标题。
        const fromCrossSiteGetav = src === 'getav' && SITE !== 'getav';
        const needVersionMark = fromCrossSiteGetav && hit.getavTitleVersion !== GETAV_TITLE_VERSION;
        if (hit.zh === zh && hit.zhSrc === src) {
            if (!needVersionMark) return false;
            hit.getavTitleVersion = GETAV_TITLE_VERSION;
            return true;
        }
        hit.zh = zh;
        hit.zhSrc = src;
        hit.zhAt = Date.now(); // 写入时间：llm 译文「来源升级」按此判断新旧
        if (fromCrossSiteGetav) hit.getavTitleVersion = GETAV_TITLE_VERSION;
        cache[slug] = hit;
        return true;
    }

    const PROMPT_VERSION = 2; // 提示词版本：变更后旧 zh 译文作废

    let config = loadConfig();
    // provider 由 baseUrl 反推确定（而不是信任存储值）：旧配置没有 provider
    // 字段会被 DEFAULTS 填成 'kimi'，反推能把它修正为真正匹配的服务商；
    // 推不出（手填地址）一律视为 custom，手填内容原样保留
    const normUrl = (u) => String(u || '').replace(/\/+$/, '');
    const matchedPreset = PROVIDERS.find((p) => p.id !== 'custom' && normUrl(p.baseUrl) === normUrl(config.baseUrl));
    config.provider = matchedPreset ? matchedPreset.id : 'custom';
    // 4.0.20 起取消「日文原标题」选项：标题统一走中文链，清掉旧配置里的 mode 字段
    if ('mode' in config) {
        delete config.mode;
        saveConfig(config);
    }
    // 已停用/下线模型名自动迁移（官方公告日期见 PROVIDERS 注释）。
    // 按服务商限定：自定义网关用户恰好用同名模型时不受打扰
    const MODEL_MIGRATIONS = {
        deepseek: {
            'deepseek-chat': 'deepseek-v4-flash', // 2026-07-24 停用
            'deepseek-reasoner': 'deepseek-v4-flash',
        },
        glm: {
            'glm-4-flash': 'glm-4.7-flash', // 旧款免费模型，已由 4.7-flash 接替
            'glm-4.5-flash': 'glm-4.7-flash', // 2026-01-30 下线（官方自动路由，这里直接改干净）
        },
    };
    const providerMigrations = MODEL_MIGRATIONS[config.provider];
    if (providerMigrations && providerMigrations[config.model]) {
        config.model = providerMigrations[config.model];
        saveConfig(config);
    }
    // moonshot-v1 系列与 kimi-k2.5 已于 2026-08-31 全平台下线（404），自动迁移
    if (/^moonshot-v1-/.test(config.model) || config.model === 'kimi-k2.5') {
        config.model = DEFAULTS.model;
        saveConfig(config);
    }
    let cache = loadCache(); // slug -> { ja, zh? }
    // v4.0.5 一次性缓存清洗：早期版本在异常网络下可能把跳转/提示页的文本
    // （如 h1 为 miss.ws 的页面）当作标题入库。规则：ja/zh 必须包含番号本体，
    // 不含即判定为污染数据删除（番号键为小写，标题里的番号大小写不敏感比较）
    try {
        const sanitizeKey = 'cacheSanitizedV1';
        const sanitized = hasGM ? GM_getValue(sanitizeKey, false) : localStorage.getItem('mve-sanitized-v1');
        if (!sanitized) {
            let removed = 0;
            Object.keys(cache).forEach((k) => {
                const c = cache[k];
                if (!c) return;
                ['ja', 'zh'].forEach((f) => {
                    if (c[f] && String(c[f]).toLowerCase().indexOf(k) === -1) {
                        delete c[f];
                        removed++;
                    }
                });
            });
            if (removed) {
                saveCache(cache);
                log('缓存清洗完成，移除疑似污染条目', removed, '个');
            }
            if (hasGM) GM_setValue(sanitizeKey, true);
            else localStorage.setItem('mve-sanitized-v1', '1');
        }
    } catch {}
    // 提示词升级后丢弃旧译文（日文原标题保留，无需重新抓取）
    try {
        const verKey = 'promptVersion';
        const storedVer = hasGM ? GM_getValue(verKey, 0) : Number(localStorage.getItem('mve-prompt-ver') || 0);
        if (storedVer !== PROMPT_VERSION) {
            Object.keys(cache).forEach((k) => {
                // 免费来源不是大模型产物，不随提示词升级作废
                if (cache[k] && !['getav', 'jable', 'manko'].includes(cache[k].zhSrc)) delete cache[k].zh;
            });
            saveCache(cache);
            if (hasGM) GM_setValue(verKey, PROMPT_VERSION);
            else localStorage.setItem('mve-prompt-ver', String(PROMPT_VERSION));
        }
    } catch {}

    function jaListUrl() {
        // 当前列表页的日文版，可能带镜像前缀：
        // /dm635/cn/release?page=6 -> /dm635/ja/release?page=6；/cn/x -> /ja/x；/x -> /ja/x
        const u = new URL(location.href);
        if (/\/(cn|en|zh-tw|ko|vi|th|de|fr|it|es|pt|ru)\//.test(u.pathname)) {
            u.pathname = u.pathname.replace(
                /\/(cn|en|zh-tw|ko|vi|th|de|fr|it|es|pt|ru)\//,
                '/ja/'
            );
        } else if (!u.pathname.startsWith('/ja')) {
            u.pathname = '/ja' + u.pathname;
        }
        return u.href;
    }

    function jaDetailUrl(slug) {
        return location.origin + '/ja/' + slug;
    }

    /**
     * 抓取并解析一个页面，返回 slug -> 日文标题。
     * 站点有 Cloudflare 人机验证，fetch/XHR 拿不到未缓存页面（403 challenge），
     * 必须用隐藏 iframe 让浏览器自己完成验证，再读同源 DOM。
     */
    function fetchJaTitles(url, isDetail) {
        return new Promise((resolve, reject) => {
            // 缓存破坏参数：站点反爬按「完整 URL」触发验证，带个无用参数常可绕过
            // （与 rescue 模块同原理）；不影响标题解析
            const u = new URL(url);
            u.searchParams.set('_mve', Date.now().toString(36));
            const f = document.createElement('iframe');
            f.style.cssText =
                'position:fixed;left:-9999px;top:0;width:800px;height:600px;' +
                'opacity:0;pointer-events:none;z-index:-1;';
            let settled = false;
            const finish = (fn, val) => {
                if (settled) return;
                settled = true;
                clearInterval(poll);
                clearTimeout(timer);
                f.remove();
                fn(val);
            };
            const timer = setTimeout(
                () => finish(reject, new Error('日文页加载超时（Cloudflare 验证未完成，可刷新页面重试；多为网络/代理波动）')),
                30000
            );
            let noContentSince = 0; // 页面已加载但一直无卡片/标题：可能是 404 或空页
            const poll = setInterval(() => {
                let doc;
                try {
                    doc = f.contentDocument;
                } catch {
                    return; // 跨域异常说明还在跳转，继续等
                }
                if (!doc || !doc.title) return;
                if (doc.title.includes('Just a moment')) return; // Cloudflare 验证页，继续等
                if (isDetail) {
                    // 详情页：等 h1 出现
                    const h1 = doc.querySelector('h1');
                    const slug = slugFromHref(url);
                    if (h1 && slug) {
                        const t = h1.textContent.trim();
                        // MissAV 详情页 h1 必含番号；不含说明 iframe 被重定向到了
                        // 跳转/提示页（如某些网络环境下 h1 为 miss.ws 的页面），
                        // 直接放弃本番号，绝不入库污染缓存
                        if (t.toLowerCase().indexOf(slug) !== -1) finish(resolve, { [slug]: t });
                        else finish(resolve, {});
                    }
                } else {
                    // 列表页：必须等到卡片标题锚点渲染完成（页面是客户端渲染，
                    // 过早解析会只拿到 h1，导致 slug 对不上）
                    const map = {};
                    doc.querySelectorAll('.my-2 a[href], a.mv-full-title[href]').forEach((a) => {
                        const slug = slugFromHref(a.href);
                        if (slug && !map[slug]) map[slug] = a.textContent.trim();
                    });
                    // 详情页被当作列表抓取其自身 h1（补当前页番号）
                    const own = slugFromHref(url);
                    const h1 = doc.querySelector('h1');
                    if (h1 && own && /\d/.test(own) && !map[own]) {
                        const t = h1.textContent.trim();
                        // 同上：h1 必须含番号本体，防跳转/提示页污染
                        if (t.toLowerCase().indexOf(own) !== -1) map[own] = t;
                    }
                    if (Object.keys(map).length >= 3 || (own && map[own])) {
                        finish(resolve, map);
                        return;
                    }
                }
                // 页面已就绪但连续约 6 秒取不到任何标题（如 /ja/playlists/* 这类
                // 无对应日文页的 404）：按「无标题可取」静默收尾，不再干等到 30 秒超时
                if (!noContentSince) noContentSince = Date.now();
                else if (Date.now() - noContentSince > 6000) finish(resolve, {});
            }, 600);
            f.src = u.href;
            (document.body || document.documentElement).appendChild(f);
        });
    }

    /* ---------------- GetAV 中文标题源（优先级第三：精校中字） ----------------
     * GetAV 视频页（/zh/videos/<番号>）服务端直出完整中文标题，
     * 油猴 GM_xhr 跨站 GET 即可拿到，无需 iframe、无 Cloudflare。
     * 未收录的番号记负缓存 getavMiss（7 天），避免每次翻页重复查询。 */

    const MISS_TTL = 24 * 3600 * 1000; // 负缓存 24 小时（新片可能随后收录，原 7 天太久——GetAV 收录后用户长时间看不到精校标题）；GetAV/Jable 两源共用

    /** 跨站 GET，返回 { status, text }；网络层失败 reject */
    function httpGet(url) {
        return new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest !== 'function') {
                reject(new Error('当前脚本管理器不支持 GM_xmlhttpRequest'));
                return;
            }
            GM_xmlhttpRequest({
                method: 'GET',
                url,
                timeout: 30000,
                onload: (r) => resolve({ status: r.status, text: r.responseText }),
                onerror: () => reject(new Error('网络错误')),
                ontimeout: () => reject(new Error('超时')),
            });
        });
    }

    /** 跨站 POST，供 7mmtv 的番号搜索表单使用（影片介绍的兜底数据源） */
    function httpPost(url, body) {
        return new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest !== 'function') {
                reject(new Error('当前脚本管理器不支持 GM_xmlhttpRequest'));
                return;
            }
            GM_xmlhttpRequest({
                method: 'POST',
                url,
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                data: body,
                timeout: 30000,
                onload: (r) => resolve({ status: r.status, text: r.responseText }),
                onerror: () => reject(new Error('网络错误')),
                ontimeout: () => reject(new Error('超时')),
            });
        });
    }

    /** 从 GetAV 视频页 HTML 解析中文标题；404 / 未收录返回 null */
    function parseGetavTitle(html, slug) {
        if (!html) return null;
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const h1 = doc.querySelector('h1');
        if (!h1) return null; // SPA 壳或兜底首页
        const t = h1.textContent.trim();
        if (!t || t === '404' || /页面未找到/.test(t)) return null;
        // 异常页面防污染：GetAV 详情页 h1 必含番号本体；不含说明拿到的是
        // 跳转/提示/劫持页（如某些网络下被劫持到标题为 miss.ws 的页面），
        // 绝不能入库，否则标题会被替换成垃圾文本
        if (slug && t.toLowerCase().indexOf(slug) === -1) return null;
        // 单人作品：GetAV 演员头像用粉色圈标女演员、蓝色圈标男演员。
        // 只有一位女演员且标题尚未写出她的名字时，把女演员名补在标题末尾；
        // 多人作品不补，避免把一串演员名塞进标题。
        const actresses = [];
        const seenStars = new Set();
        doc.querySelectorAll('a[href*="/zh/stars/"]').forEach((a) => {
            if (!a.querySelector('.ring-pink-400')) return;
            const id = (String(a.getAttribute('href') || '').match(/\/zh\/stars\/(\d+)/i) || [])[1];
            if (id && seenStars.has(id)) return; // 影片页可能重复输出同一演员链接
            if (id) seenStars.add(id);
            const name = String(a.textContent || '').replace(/\s+/g, ' ').trim();
            if (name && !actresses.includes(name)) actresses.push(name);
        });
        if (actresses.length === 1 && !t.includes(actresses[0])) return t + ' ' + actresses[0];
        return t;
    }

    /**
     * 按番号查 GetAV 中文标题。命中返回标题文本；未收录返回 null 并写负缓存；
     * 网络失败 / 异常页面返回 null 但【不写】负缓存（下次重试）。
     */
    async function fetchGetavTitle(slug) {
        const hit = cache[slug];
        if (hit && hit.getavMiss && Date.now() - hit.getavMiss < MISS_TTL) {
            // 旧缓存可能在负缓存期内，标记为已检查过新格式，避免每次翻页重复重查
            if (hit.getavTitleVersion !== GETAV_TITLE_VERSION) {
                hit.getavTitleVersion = GETAV_TITLE_VERSION;
                saveCache(cache);
            }
            return null;
        }
        try {
            const r = await httpGet('https://getav.net/zh/videos/' + encodeURIComponent(slug));
            if (r.status < 200 || r.status >= 300) {
                // 404 = 确认未收录，写负缓存；5xx 等异常不写，下次重试
                if (r.status === 404) {
                    const miss = Object.assign(cache[slug] || {}, {
                        getavMiss: Date.now(),
                        getavTitleVersion: GETAV_TITLE_VERSION,
                    });
                    cache[slug] = miss;
                    saveCache(cache);
                }
                return null;
            }
            const title = parseGetavTitle(r.text, slug);
            // 200 但解析不出合规标题 = 异常页面（劫持/跳转/软错误），
            // 不是「确认未收录」——绝不写负缓存，否则一次网络波动把番号打入冷宫 7 天
            return title || null;
        } catch (e) {
            log('GetAV 查询失败 ' + slug, e);
            return null;
        }
    }

    /** ---------------- GetAV 系列详情中文名/图片源 ----------------
     * 订阅页的系列卡片链接是 /series/<id>，详情 h1 直出本地化系列名称。
     * 系列详情没有专属 og:image（只是全站通用图），封面改取详情首部作品缩略图。
     * 在 GetAV 站内优先用同源 fetch：携带当前登录态，也避免 GM_xhr 丢失 Cookie/会话。
     */
    const GETAV_SERIES_IMAGE_MISS_TTL = 24 * 3600 * 1000;

    function getavSeriesCacheKey(id) {
        return '@getav-series:' + String(id || '').toLowerCase();
    }

    function getavSeriesLocale() {
        const match = location.pathname.match(/^\/([a-z]{2}(?:-[a-z]{2})?)(?:\/|$)/i);
        return match ? match[1].toLowerCase() : 'zh';
    }

    /** 全站分享图、品牌图和头像都不是系列封面，包括旧版本已写入缓存的值。 */
    function isGetavSeriesImageUsable(image) {
        const src = String(image || '').trim();
        return !!src && !/opengraph-image|logo|favicon|avatar/i.test(src);
    }

    function parseGetavSeriesMeta(html, fallbackName) {
        if (!html) return null;
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const heading = doc.querySelector('h1');
        const headingName = heading ? heading.textContent.replace(/\s+/g, ' ').trim() : '';
        const fallback = String(fallbackName || '').replace(/\s+/g, ' ').trim();
        const name = headingName && HAN_RE.test(headingName) ? headingName
            : (fallback && HAN_RE.test(fallback) ? fallback : '');
        if (!name) return null;

        let image = '';
        const og = doc.querySelector('meta[property="og:image"][content],meta[name="twitter:image"][content]');
        if (og) {
            const candidate = og.getAttribute('content') || '';
            // GetAV 系列页的默认 og:image 是通用 opengraph-image.png，不能当作封面。
            if (isGetavSeriesImageUsable(candidate)) image = candidate;
        }
        if (!image) {
            const images = [...doc.querySelectorAll('img[src],img[data-src],img[data-original]')].map((img) =>
                img.getAttribute('data-src') || img.getAttribute('data-original') || img.getAttribute('src') || ''
            ).filter(isGetavSeriesImageUsable);
            // 只取详情里的真实作品封面；不能拿页面第一张品牌图或通用图凑数。
            image = images.find((src) => /\/images\/cover\//i.test(src)) || '';
        }
        try {
            image = image ? new URL(image, location.origin).href : '';
        } catch { image = ''; }
        if (!isGetavSeriesImageUsable(image)) image = '';

        // 详情统计区直接提供全系列数量（例如“41 部作品”），不是当前分页的卡片数。
        const stats = [...doc.querySelectorAll('.site-warm-stat-pill')].map((el) => el.textContent || '');
        const countText = stats.find((text) => /部作品|部影片|\bvideos?\b|\bworks?\b/i.test(text)) ||
            (doc.body ? doc.body.textContent || '' : '');
        const countMatch = countText.match(/([\d,]+)\s*(?:部作品|部影片|\bvideos?\b|\bworks?\b)/i);
        const parsedCount = countMatch ? Number(countMatch[1].replace(/,/g, '')) : NaN;
        const count = Number.isInteger(parsedCount) && parsedCount >= 0 ? parsedCount : null;
        return { name, image, count };
    }

    async function getavSeriesHttpGet(url) {
        // 已实测同源 fetch 能取得完整 SSR HTML；优先复用页面会话，失败再走 GM_xhr。
        try {
            const response = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
            return { status: response.status, text: await response.text() };
        } catch (e) {
            log('GetAV 系列同源请求失败，改用 GM_xhr ' + url, e);
            return httpGet(url);
        }
    }

    async function fetchGetavSeriesMeta(id, fallbackName) {
        const key = getavSeriesCacheKey(id);
        const hit = cache[key];
        const hasCount = hit && Number.isInteger(hit.count) && hit.count >= 0;
        const countMissFresh = hit && hit.countChecked && hit.countCheckedAt &&
            Date.now() - hit.countCheckedAt < GETAV_SERIES_IMAGE_MISS_TTL;
        const cachedImage = hit && isGetavSeriesImageUsable(hit.image) ? hit.image : '';
        if (hit && hit.zh && cachedImage && (hasCount || countMissFresh)) return hit;
        try {
            const base = location.origin + '/' + getavSeriesLocale();
            const urls = [base + '/series/' + encodeURIComponent(id), base + '/series?id=' + encodeURIComponent(id)];
            for (const url of urls) {
                const r = await getavSeriesHttpGet(url);
                if (r.status < 200 || r.status >= 300) continue;
                const meta = parseGetavSeriesMeta(r.text, fallbackName || (hit && hit.zh));
                if (!meta) continue;
                const now = Date.now();
                cache[key] = {
                    zh: meta.name,
                    image: meta.image,
                    imageChecked: true,
                    imageCheckedAt: now,
                    count: meta.count,
                    countChecked: true,
                    countCheckedAt: now,
                    zhSrc: 'getav-series',
                    updatedAt: now,
                };
                return cache[key];
            }
            return null;
        } catch (e) {
            log('GetAV 系列详情查询失败 ' + id, e);
            return null;
        }
    }

    /** 手机端备用：在 GetAV 顶层页面由脚本自身读取标题并写入共享缓存。 */
    function openGetavVerifyPage() {
        const card = collectCards().find((c) => c && c.slug && /\d/.test(c.slug));
        const slug = card ? card.slug : slugFromHref(location.href);
        if (!slug || !/\d/.test(slug)) {
            msg('当前页面没有识别到有效番号，请进入具体影片详情页或列表页后再试');
            return;
        }
        const url = 'https://getav.net/zh/videos/' + encodeURIComponent(slug);
        let tab = null;
        if (typeof GM_openInTab === 'function') {
            try { tab = GM_openInTab(url, { active: true, insert: true, setParent: true }); } catch (e) { log('GM_openInTab 失败', e); }
        }
        if (!tab) tab = window.open(url, '_blank');
        if (tab) msg('已打开 GetAV 验证页；页面显示中文标题后返回，再点「重查未收录」');
        else {
            msg('新标签页被拦截，正在当前页打开 GetAV；完成后用浏览器返回原页面');
            location.href = url;
        }
    }

    /* ---------------- Jable 官方中文标题源（优先级第四） ----------------
     * Jable 视频页（/videos/<番号小写>/）服务端直出官方繁中标题（h4），
     * 未收录返回干净的 HTTP 404。与 GetAV 同规则：标题必须含番号本体，
     * 负缓存只认 404，异常页面不写。
     * 注意：Jable 整站挂 Cloudflare，GM_xhr 拿不到 cf_clearance（桌面
     * Tampermonkey 与移动脚本管理器实测均被 403 挑战页拦截）。检测到
     * CF 拦截后【本会话内停用 Jable 层】——否则 403 不写负缓存，每页都会
     * 对每个未命中番号重复发注定失败的请求。不写持久标记：CF 按 IP/网络
     * 环境触发，换网络后可能恢复，下次会话自动重试。 */

    let jableBlocked = false;   // 会话级停用标记；同时镜像到 <html> dataset 便于诊断/测试读取
    let jableBlockReason = '';  // 停用原因（CF 拦截 / 连续网络失败），诊断面板展示
    let jableNetFails = 0;      // 连续失败计数：移动端 GM_xhr 常在网络层直接失败（收不到 403 响应），
    const JABLE_MAX_NET_FAILS = 3; // 连续 3 次失败同样判定为本环境不可用，避免每页重复发无效请求

    function markJableBlocked(reason) {
        if (jableBlocked) return;
        jableBlocked = true;
        jableBlockReason = reason;
        document.documentElement.dataset.mveJableBlocked = reason;
        log('Jable 查询不可用（' + reason + '），本会话停用 Jable 层（中文标题降级为大模型兜底）');
    }

    /** 判断响应是否为 Cloudflare 人机验证挑战页 */
    function isCfChallenge(r) {
        return r.status === 403 && /just a moment|cf-chl|cloudflare/i.test(r.text || '');
    }

    /** 从 Jable 视频页 HTML 解析官方中文标题；404 / 未收录返回 null */
    function parseJableTitle(html, slug) {
        if (!html) return null;
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const h4 = doc.querySelector('h4');
        if (!h4) return null;
        const t = h4.textContent.trim();
        if (!t) return null;
        // 同 GetAV 防污染：标题必须含番号本体
        if (slug && t.toLowerCase().indexOf(slug) === -1) return null;
        return t;
    }

    /**
     * 按番号查 Jable 官方中文标题。命中返回标题文本；未收录返回 null 并写负缓存；
     * 网络失败 / 异常页面返回 null 但【不写】负缓存（下次重试）；
     * CF 拦截或连续网络失败达到阈值，返回 null 并停用本会话的 Jable 层。
     */
    async function fetchJableTitle(slug) {
        if (jableBlocked) return null;
        const hit = cache[slug];
        if (hit && hit.jableMiss && Date.now() - hit.jableMiss < MISS_TTL) return null;
        try {
            const r = await httpGet('https://jable.tv/videos/' + encodeURIComponent(slug) + '/');
            if (r.status < 200 || r.status >= 300) {
                if (isCfChallenge(r)) {
                    markJableBlocked('Cloudflare 人机验证拦截');
                } else if (r.status === 404) {
                    // 404 = 网络链路正常（服务器明确应答），重置失败计数
                    jableNetFails = 0;
                    cache[slug] = Object.assign(cache[slug] || {}, { jableMiss: Date.now() });
                } else if (++jableNetFails >= JABLE_MAX_NET_FAILS) {
                    // 5xx 等持续异常也计入熔断，避免对故障中的服务器反复请求
                    markJableBlocked('连续 ' + jableNetFails + ' 次请求失败（HTTP ' + r.status + '）');
                }
                return null;
            }
            jableNetFails = 0; // 2xx：链路正常，重置计数
            return parseJableTitle(r.text, slug) || null;
        } catch (e) {
            // 网络层失败（部分移动脚本管理器的 GM_xhr 到 CF 站点直接走不到响应）
            jableNetFails++;
            if (jableNetFails >= JABLE_MAX_NET_FAILS) {
                markJableBlocked('连续 ' + jableNetFails + ' 次网络失败');
            } else {
                log('Jable 查询失败 ' + slug, e);
            }
            return null;
        }
    }

    /* ---------------- Manko 中文资料源（第三中文源） ----------------
     * manko.fun 页面把检索 API 代理到公开的后端域名，返回轻量字节编码的 JSON。
     * 这里先检索番号拿到内部 _id，再读取详情；不依赖 Cloudflare 页面 DOM，且只把
     * 详情中的 zh 标题/简介写入缓存。网络异常不写负缓存，404/空结果才记 mankoMiss。 */
    const MANKO_MISS_TTL = MISS_TTL;
    const MANKO_API_HOSTS = ['healertanker.com', 'alpharomeo.shop'];
    const MANKO_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&()*+,./:;<=>?@[]^_`{|}~"';

    function decodeMankoPayload(encoded) {
        const bytes = [];
        let acc = 0, bits = 0, pending = -1;
        for (const ch of String(encoded || '')) {
            const value = MANKO_ALPHABET.indexOf(ch);
            if (value < 0) continue;
            if (pending < 0) {
                pending = value;
            } else {
                acc |= (pending + 91 * value) << bits;
                bits += (8191 & (pending + 91 * value)) > 88 ? 13 : 14;
                do {
                    bytes.push(255 & acc);
                    acc >>= 8;
                    bits -= 8;
                } while (bits > 7);
                pending = -1;
            }
        }
        if (pending > -1) bytes.push(255 & (acc | pending << bits));
        return new TextDecoder().decode(new Uint8Array(bytes));
    }

    async function fetchMankoApi(path) {
        let lastError = null;
        for (const host of MANKO_API_HOSTS) {
            try {
                const r = await httpGet('https://' + host + '/' + path);
                if (r.status < 200 || r.status >= 300) {
                    lastError = new Error('HTTP ' + r.status);
                    continue;
                }
                const outer = JSON.parse(r.text || '{}');
                return JSON.parse(decodeMankoPayload(outer.data));
            } catch (e) {
                lastError = e;
            }
        }
        throw lastError || new Error('Manko 请求失败');
    }

    function pickMankoChineseTitle(detail, slug) {
        const names = Array.isArray(detail && detail.title_display_name) ? detail.title_display_name : [];
        const zhName = names.find((x) => /^zh(?:-|$)/i.test(String(x && x.language || '')) && x.title);
        const zhOverview = Array.isArray(detail && detail.discription)
            ? detail.discription.find((x) => /^zh(?:-|$)/i.test(String(x && x.language || '')) && x.overview)
            : null;
        const title = String((zhName && zhName.title) || (zhOverview && zhOverview.overview) || '').trim();
        if (!title || title.length > 240 || /just a moment|cloudflare|页面未找到/i.test(title)) return null;
        // 详情 API 已按 _id 关联番号；仅拒绝明显的错误占位，不强制中文简介包含番号。
        if (slug && title.toLowerCase() === slug.toLowerCase()) return null;
        return title;
    }

    async function fetchMankoTitle(slug) {
        const hit = cache[slug];
        if (hit && hit.mankoMiss && Date.now() - hit.mankoMiss < MANKO_MISS_TTL) return null;
        try {
            const list = await fetchMankoApi('swx/movie/search?keyword=' + encodeURIComponent(slug) + '&size=24&page=1');
            const rows = Array.isArray(list) ? list : (Array.isArray(list && list.data) ? list.data : []);
            const row = rows.find((x) => String(x && (x.title || x.title_display_name && x.title_display_name[0] && x.title_display_name[0].title) || '').toLowerCase() === slug.toLowerCase()) || rows[0];
            if (!row || !row._id) {
                cache[slug] = Object.assign(cache[slug] || {}, { mankoMiss: Date.now() });
                return null;
            }
            const detail = await fetchMankoApi('swx/movie/detail/' + encodeURIComponent(row._id));
            const title = pickMankoChineseTitle(detail, slug);
            if (!title) cache[slug] = Object.assign(cache[slug] || {}, { mankoMiss: Date.now() });
            return title;
        } catch (e) {
            log('Manko 查询失败 ' + slug, e);
            return null;
        }
    }

    /**
     * 批量解析：命中的按来源优先级写缓存并即时回写页面。
     * GetAV 免费直连用 4 并发；Manko 每部两次请求，仍用 2 并发降低压力。
     * 返回未命中的番号数组，交给下一层。
     */
    async function resolveVia(slugs, fetchTitle, src, concurrency = 2) {
        const missed = [];
        for (let i = 0; i < slugs.length; i += concurrency) {
            await Promise.all(slugs.slice(i, i + concurrency).map(async (s) => {
                const title = await fetchTitle(s);
                if (title && setZh(s, title, src)) {
                    saveCache(cache);
                    applyCached(collectCards());
                }
                if (!title) missed.push(s);
            }));
        }
        return missed;
    }
    const resolveViaGetav = (slugs) => resolveVia(slugs, fetchGetavTitle, 'getav', 4);
    const resolveViaManko = (slugs) => resolveVia(slugs, fetchMankoTitle, 'manko', 2);

    // 一次性格式升级（旧缓存补演员名）不与当前页标题链抢请求：主流程结束后
    // 再低并发、慢启动地在后台完成，边到边写，页面不再等这批请求才显示。
    const getavUpgradeScheduled = new Set();
    function splitGetavQueries(slugs) {
        const urgent = [];
        const upgradeOnly = [];
        needGetavQuery(slugs).forEach((s) => {
            const hit = cache[s];
            if (hit && hit.zh && hit.getavTitleVersion !== GETAV_TITLE_VERSION) upgradeOnly.push(s);
            else urgent.push(s);
        });
        return { urgent, upgradeOnly };
    }
    function scheduleGetavUpgrade(slugs) {
        const pending = slugs.filter((s) => !getavUpgradeScheduled.has(s));
        if (!pending.length) return;
        pending.forEach((s) => getavUpgradeScheduled.add(s));
        setTimeout(() => backgroundUpgradeGetav(pending), 600);
    }
    async function backgroundUpgradeGetav(slugs) {
        const href = location.href;
        for (let i = 0; i < slugs.length; i += 2) {
            if (location.href !== href || running) {
                // 用户已经翻页或又点了翻译：保留未完成的标记，下次再补
                setTimeout(() => backgroundUpgradeGetav(slugs.slice(i)), 1200);
                return;
            }
            await Promise.all(slugs.slice(i, i + 2).map(async (s) => {
                try {
                    const title = await fetchGetavTitle(s);
                    if (!title) return;
                    if (setZh(s, title, 'getav')) {
                        saveCache(cache);
                        if (location.href === href) applyCached(collectCards());
                    }
                } catch (e) {
                    log('后台升级 GetAV 标题失败 ' + s, e);
                }
            }));
            await new Promise((resolve) => setTimeout(resolve, 150));
        }
    }

    /* ---------------- 免费标题源查询候选（含「来源升级」） ----------------
     * GetAV 的收录是增长的：昨天 404 的番号今天可能有了精校中字。
     * 两类番号需要查 GetAV：
     * 1) 尚无中文标题的——常规查询；
     * 2) 只有旧 llm 译文的——「升级查询」：译文超过 UPGRADE_AFTER 且
     *    近期没查过 GetAV，就重查一次，命中则以精校替换机翻
     *    （setZh 优先级 getav > llm 自动完成替换）。
     * 频率天然有界：404 会写 24h 负缓存，升级候选按 3 天节奏复查。 */
    const UPGRADE_AFTER = 3 * 24 * 3600 * 1000;

    function needMankoQuery(slugs) {
        const now = Date.now();
        return slugs.filter((s) => {
            const hit = cache[s];
            if (hit && (hit.zhSrc === 'getav' || hit.zhSrc === 'manko')) return false;
            if (hit && hit.mankoMiss && now - hit.mankoMiss < MISS_TTL) return false;
            return true;
        });
    }

    function needGetavQuery(slugs) {
        const now = Date.now();
        return slugs.filter((s) => {
            const hit = cache[s];
            if (!hit || !hit.zh) return true;                                  // 无中文：常规查询
            // GetAV 标题格式升级（单人影片补女演员名）：旧缓存无论来自哪个源，
            // 都一次性重查；Manko/LLM/Jable 的旧标题原本不会触发 GetAV 查询，
            // 导致这部分影片永远拿不到补名后的 GetAV 精校标题。
            if (hit.getavTitleVersion !== GETAV_TITLE_VERSION) return true;
            if (hit.zhSrc === 'getav') return false;                           // 已是新格式精校中文
            if (hit.zhSrc !== 'llm') return false;                             // 已是 Manko/精校/官方中文
            if (hit.zhAt && now - hit.zhAt < UPGRADE_AFTER) return false;      // 译文还新鲜
            if (hit.getavMiss && now - hit.getavMiss < UPGRADE_AFTER) return false; // 近期确认未收录
            return true;                                                       // 旧机翻：尝试升级
        });
    }

    /* ---------------- Kimi 大模型翻译 ---------------- */

    function chatCompletion(messages, useJsonFormat, useThinking) {
        const url = config.baseUrl.replace(/\/+$/, '') + '/chat/completions';
        const body = {
            model: config.model,
            messages,
            // 不传 temperature：kimi 新一代模型只允许固定值，传了会报 400
        };
        if (useJsonFormat) body.response_format = { type: 'json_object' };
        // k2.6 默认开启思考模式（推理很慢），翻译任务禁用思考提速；
        // 不支持该参数的模型会在 400 重试时去掉
        if (useThinking !== false) body.thinking = { type: 'disabled' };
        const payload = JSON.stringify(body);
        const headers = {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + config.apiKey,
        };
        const apiError = (status, text) => {
            const err = new Error('API ' + status + ': ' + String(text || '').slice(0, 200));
            err.status = status;
            err.fatal = true; // 服务器明确响应（401/404 等），换通道无意义
            return err;
        };
        // 通道一：GM_xmlhttpRequest（在扩展上下文发请求，不受页面 CSP 限制）
        function gmRequest() {
            return new Promise((resolve, reject) => {
                if (typeof GM_xmlhttpRequest !== 'function') {
                    reject(new Error('当前脚本管理器不支持 GM_xmlhttpRequest'));
                    return;
                }
                GM_xmlhttpRequest({
                    method: 'POST',
                    url,
                    headers,
                    data: payload,
                    timeout: 60000,
                    onload: (r) => {
                        if (r.status >= 200 && r.status < 300) resolve(r.responseText);
                        else reject(apiError(r.status, r.responseText));
                    },
                    onerror: (r) => {
                        const detail = r && (r.error || r.statusText || r.status) ?
                            '（' + (r.error || r.statusText || r.status) + '）' : '';
                        const err = new Error('网络错误' + detail);
                        err.retryable = true;
                        reject(err);
                    },
                    ontimeout: () => {
                        const err = new Error('请求超时');
                        err.retryable = true;
                        reject(err);
                    },
                });
            });
        }
        // 通道二：fetch 兜底（Moonshot 已确认返回 Access-Control-Allow-Origin，
        // 部分手机脚本管理器 GM 请求实现有问题时可用）
        function fetchRequest() {
            return fetch(url, { method: 'POST', headers, body: payload }).then((r) => {
                if (r.ok) return r.text();
                return r.text().then((t) => {
                    throw apiError(r.status, t);
                });
            });
        }
        return gmRequest().catch((e) => {
            if (e && e.fatal) throw e;
            return fetchRequest().catch((e2) => {
                if (e2 && e2.fatal) throw e2;
                // 两个通道都失败：报出更有信息量的一条
                throw new Error('网络错误（GM：' + e.message + '；fetch：' + e2.message + '）');
            });
        });
    }

    /** 拉取账号可用模型列表，按优先级自动挑选一个（应对官方模型阵容调整） */
    async function discoverModel() {
        const url = config.baseUrl.replace(/\/+$/, '') + '/models';
        const headers = { Authorization: 'Bearer ' + config.apiKey };
        let text;
        if (typeof GM_xmlhttpRequest === 'function') {
            text = await new Promise((resolve, reject) => {
                GM_xmlhttpRequest({
                    method: 'GET',
                    url,
                    headers,
                    timeout: 30000,
                    onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(r.responseText) : reject(new Error('models API ' + r.status))),
                    onerror: () => reject(new Error('models 网络错误')),
                    ontimeout: () => reject(new Error('models 超时')),
                });
            });
        } else {
            const r = await fetch(url, { headers });
            if (!r.ok) throw new Error('models API ' + r.status);
            text = await r.text();
        }
        const ids = ((JSON.parse(text).data || []).map((m) => m.id)).filter(Boolean);
        // 先排除明显不能对话的模型（向量/语音/图像/审核等），避免兜底挑错类型
        const chatIds = ids.filter((id) => !/embed|tts|whisper|dall-e|image|ocr|moderation|asr|transcri|cogview|cogvideo/i.test(id));
        // 按当前服务商的偏好表挑选（自定义服务商无偏好，退化为第一个对话模型）
        const provider = PROVIDERS.find((p) => p.id === config.provider);
        const prefs = (provider && provider.modelPrefs) || [];
        for (const re of prefs) {
            const hit = chatIds.find((id) => re.test(id));
            if (hit) return hit;
        }
        return chatIds[0] || ids[0] || null;
    }

    /** 批量翻译日文标题，返回与输入同序的中文数组；response_format 不被支持时自动降级重试 */
    async function translateBatch(jaTitles) {
        const sys =
            '你是日本成人影片标题翻译专家。把用户给出的日文标题数组逐条翻译成自然流畅的简体中文。' +
            '规则：1) 番号（如 MADV-646）原样保留；2) 演员名字翻译成中文（有通行译名用通行译名，否则按日文读音自然音译，如 天月あず→天月梓、及川うみ→及川海）；' +
            '3) 【4K】[4K] 等标记保留；4) 不要逐字直译，要符合中文表达习惯；' +
            '5) 严格返回 JSON：{"translations": ["...", ...]}，顺序和数量与输入完全一致。';
        const user = JSON.stringify(jaTitles);
        const messages = [
            { role: 'system', content: sys },
            { role: 'user', content: user },
        ];
        // 429 限流自动等待重试（按服务器提示的秒数），最多 3 次；
        // 404（模型下线）自动用 /models 发现可用模型并重试一次
        let text;
        let modelSwitched = false;
        for (let attempt = 0; ; attempt++) {
            try {
                try {
                    text = await chatCompletion(messages, true);
                } catch (e) {
                    if (e.status === 400) {
                        // 部分模型/网关不支持 response_format 或 thinking 参数，都去掉重试
                        text = await chatCompletion(messages, false, false);
                    } else {
                        throw e;
                    }
                }
                break;
            } catch (e) {
                if (e.status === 404 && !modelSwitched) {
                    modelSwitched = true;
                    try {
                        const m = await discoverModel();
                        if (m && m !== config.model) {
                            log('模型 ' + config.model + ' 不可用，自动切换为 ' + m);
                            config.model = m;
                            saveConfig(config);
                            continue;
                        }
                    } catch (e2) {
                        log('模型自动发现失败', e2);
                    }
                }
                if (e.status === 429 && attempt < 3) {
                    const m = /after (\d+) second/i.exec(e.message || '');
                    const waitSec = (m ? parseInt(m[1], 10) : 20) + 2;
                    log('触发限流，' + waitSec + ' 秒后重试（第 ' + (attempt + 1) + ' 次）');
                    await new Promise((r) => setTimeout(r, waitSec * 1000));
                    continue;
                }
                throw e;
            }
        }
        const data = JSON.parse(text);
        const content = data.choices[0].message.content;
        let arr;
        try {
            arr = JSON.parse(content).translations;
        } catch {
            const m = content.match(/\[[\s\S]*\]/);
            arr = m ? JSON.parse(m[0]) : null;
        }
        if (!Array.isArray(arr) || arr.length !== jaTitles.length) {
            throw new Error('翻译结果格式异常');
        }
        return arr;
    }

    /* ---------------- 页面应用 ---------------- */

    let running = false;
    let rerunAfter = false; // 运行期间又触发了翻译（如用户刚保存设置），结束后补跑一次

    /* ---------------- Jable：中文标题加「字幕」徽章，非中文大模型翻译 ---------------- */

    // 中日文判定：含平/片假名 ⇒ 日文；只有汉字没有假名 ⇒ 中文（Jable 中文标题为繁体）
    const KANA_RE = /[぀-ヿ]/;
    const HAN_RE = /[一-鿿]/;

    function classifyTitle(t) {
        if (KANA_RE.test(t)) return 'ja';
        if (HAN_RE.test(t)) return 'cn';
        return 'other';
    }

    /**
     * 兜底收集：站点改版或首页用了不同卡片结构时，主选择器可能一张都匹配不到。
     * 用「链接文本里含番号本身」这条强特征定位标题链接（番号是跨站同一性主键），
     * 再用文本长度排除整块容器。只在主选择器为空时调用，不影响正常页面。
     */
    function collectAnchorsBySlug(selector, maxTextLen) {
        const out = [];
        document.querySelectorAll(selector).forEach((a) => {
            const slug = slugFromHref(a.href);
            if (!slug || !/\d/.test(slug)) return;
            const txt = a.textContent.trim();
            if (!txt || txt.length > maxTextLen) return;
            if (!txt.toUpperCase().includes(slug.toUpperCase())) return;
            out.push({ slug, anchor: a, hidden: false });
        });
        return out;
    }

    /** Jable 卡片：h6.title 里的番号链接 + 同卡 .video-img-box 封面容器 */
    function collectJableCards() {
        const out = [];
        document.querySelectorAll('h6.title a[href*="/videos/"]').forEach((anchor) => {
            const slug = slugFromHref(anchor.href);
            if (!slug) return;
            out.push({ slug, anchor, box: anchor.closest('.video-img-box'), hidden: false });
        });
        // 首页/改版兜底：找带番号文本的视频链接，补上封面容器（有则加字幕徽章）
        if (!out.length) {
            collectAnchorsBySlug('a[href*="/videos/"]', 200).forEach((c) => {
                c.box = c.anchor.closest('.video-img-box');
                out.push(c);
            });
        }
        // Jable 详情页主标题是真站确认过的 .header-left > h4，且本身没有链接；
        // 旧收集器只看列表卡片链接，导致普通 /videos/ 与 /s0/videos/ 详情标题
        // 都不会进入缓存回写链。保留同页推荐卡片，同时把当前详情标题置于首位。
        const detailSlug = jableDetailSlug();
        const detailTitle = detailSlug ? document.querySelector('.header-left > h4') : null;
        if (detailTitle) {
            const text = detailTitle.textContent.trim();
            if (text.toLowerCase().includes(detailSlug.toLowerCase())) {
                out.unshift({ slug: detailSlug, anchor: detailTitle, box: null, isDetail: true, hidden: false });
            }
        }
        return out;
    }

    /** 封面左上角加「字幕」标识（插进站内覆盖层所在的 <a>，与时长标同级） */
    function ensureSubBadge(box) {
        if (!box || box.dataset.mveSub === '1') return;
        const a = box.querySelector('.img-box a[href]');
        if (!a) return;
        if (getComputedStyle(a).position === 'static') a.style.position = 'relative';
        const badge = document.createElement('div');
        badge.textContent = '字幕';
        badge.style.cssText =
            'position:absolute;top:6px;left:6px;z-index:5;padding:2px 7px;' +
            'border-radius:4px;background:rgba(210,40,60,.92);color:#fff;' +
            'font-size:12px;font-weight:600;line-height:1.4;pointer-events:none;';
        a.appendChild(badge);
        box.dataset.mveSub = '1';
    }

    /**
     * Jable 无需网络的 DOM 处理（初始化与 MutationObserver 回调共用）：
     * 1) 日文原文记入缓存 ja 字段；
     * 2) 中文原标题（Jable 官方繁中，意味着该片有官方中文字幕）：
     *    封面加「字幕」徽章，且原文记入缓存 zh 字段并打 zhSrc:'jable'
     *    标记——MissAV 同番号在重译模式下直接复用，免调大模型；
     * 3) 缓存命中回写（llm 模式译文 / ja 模式还原原文）。
     * 关键约束：只有脚本没动过 DOM 时（缓存无 zh），DOM 文本才可信；
     * 已有 zh 的卡片 DOM 显示的可能是大模型译文，绝不能据此补徽章/改标记。
     */
    function processJableDom() {
        const cards = collectJableCards();
        let changed = false;
        cards.forEach(({ slug, anchor, box }) => {
            const hit = cache[slug];
            if (hit && hit.ja) {
                // 已知日文原标题的卡片。zh 未填时 DOM 仍是原文（未被翻译），
                // 此时若读到中文原文，说明该片其实有官方中文字幕——补记 zh
                if (!hit.zh) {
                    const orig = anchor.textContent.trim();
                    if (classifyTitle(orig) === 'cn') {
                        ensureSubBadge(box);
                        if (setZh(slug, orig, 'jable')) changed = true;
                    }
                }
                return;
            }
            const orig = anchor.textContent.trim();
            const lang = classifyTitle(orig);
            if (lang === 'cn') {
                ensureSubBadge(box);
                // 只写 zh 不碰 ja——ja 保留站点原文供翻译/语言判定；
                // setZh 按优先级写入，不会覆盖已有的 GetAV 精校中文
                if (setZh(slug, orig, 'jable')) changed = true;
            } else if (lang === 'ja') {
                cache[slug] = Object.assign(hit || {}, { ja: orig });
                changed = true;
            }
        });
        if (changed) saveCache(cache);
        applyCached(cards);
        return cards;
    }

    /** Jable 主流程：原标题就在当前页 DOM，按 GetAV → Manko → 大模型补齐 */
    async function enhanceJableTitles() {
        if (running) {
            rerunAfter = true;
            return;
        }
        const cards = processJableDom();
        if (!cards.length) return;
        const slugs = [...new Set(cards.map((c) => c.slug))];
        // 先算好有没有网络工作要做：全部命中缓存时直接早退——
        // Observer 高频回调（我们自己改 DOM 也会触发）不能让按钮状态空闪
        const { urgent: wantZh, upgradeOnly } = splitGetavQueries(slugs);
        const wantManko = needMankoQuery(slugs);
        const needLlm = () => config.apiKey
            ? slugs.filter((s) => cache[s] && cache[s].ja && !cache[s].zh)
            : [];
        if (!wantManko.length && !wantZh.length && !needLlm().length) return;
        running = true;
        setButtonState('translating');
        try {
            // 第 2 层：GetAV 精校中文（无需 Key）
            if (wantZh.length) await resolveViaGetav(wantZh);
            // 第 3 层：Manko 中文资料（GetAV 未命中时补查）
            const stillNeedManko = wantManko.filter((s) => !cache[s] || !cache[s].zh);
            if (stillNeedManko.length) await resolveViaManko(stillNeedManko);
            // Jable 当前页已经是本源，不能重复请求自己；剩余部分交给大模型
            const todo = needLlm();
            for (let i = 0; i < todo.length; i += 20) {
                const chunk = todo.slice(i, i + 20);
                const zhArr = await translateBatch(chunk.map((s) => cache[s].ja));
                chunk.forEach((s, j) => {
                    setZh(s, zhArr[j], 'llm');
                });
                saveCache(cache);
                applyCached(collectJableCards());
            }
            lastError = null;
            setButtonState('done');
        } catch (e) {
            log(e);
            lastError = describeTitleError(e);
            setButtonState('error', lastError);
            if (panel && panel.style.display !== 'none') msg(lastError);
        } finally {
            running = false;
            if (rerunAfter) {
                rerunAfter = false;
                setTimeout(enhanceTitles, 500);
            }
            if (upgradeOnly.length) scheduleGetavUpgrade(upgradeOnly);
        }
    }

    /** 把翻译/抓取异常映射成用户可读的说明（MissAV 与 Jable 流程共用） */
    function describeTitleError(e) {
        let errText = String((e && e.message) || e);
        if (/404|Not found|not exist/i.test(errText)) {
            errText += '（模型不可用或已下线：已尝试自动切换可用模型，仍失败请在设置中手动修改模型名）';
        } else if (/401|Authentication|auth/i.test(errText)) {
            errText += '（API Key 无效，请检查设置）';
        } else if (/429|rate_limit/i.test(errText)) {
            errText += '（账号请求频率超限：已自动等待重试仍失败，请放慢翻页；如持续触发，可到对应大模型平台充值提升额度）';
        }
        return errText;
    }

    /* ---------------- GetAV 本站：中文标题直接入缓存（最高质量来源） ---------------- */

    /**
     * GetAV 卡片：.group 容器内指向 /videos/<番号> 的链接。
     * 标题链接的特征是文本里带番号本身（信息栏链接是「无码字幕1:57:24」之类，不含番号）。
     */
    function collectGetavCards() {
        const out = [];
        document.querySelectorAll('a[href*="/videos/"]').forEach((anchor) => {
            const slug = slugFromHref(anchor.href);
            if (!slug) return;
            const text = (anchor.getAttribute('title') || anchor.textContent).trim();
            if (!text.toUpperCase().includes(slug.toUpperCase())) return;
            // 2026-11 新版 GetAV（Next.js 改版）：指向视频的 <a> 包着「标题 + 播放量/演员」
            // 整块信息，标题实际在内层 h3。若直接把 textContent 写进 <a>，会把统计信息
            // 一起抹掉、缓存里也会混入播放量等杂质。只在标题元素文本确实含番号时才改目标，
            // 旧版结构（<a> 本身就是标题链接）自动走回退分支。
            const titleEl = anchor.querySelector('h1, h2, h3, h4');
            const target = titleEl && titleEl.textContent.toUpperCase().includes(slug.toUpperCase())
                ? titleEl : anchor;
            out.push({ slug, anchor: target, hidden: false });
        });
        // 详情页 h1（同样带番号）
        const h1 = document.querySelector('h1');
        const pageSlug = slugFromHref(location.href);
        if (h1 && pageSlug && h1.textContent.toUpperCase().includes(pageSlug.toUpperCase())) {
            out.push({ slug: pageSlug, anchor: h1, isDetail: true, hidden: false });
        }
        return out;
    }

    /**
     * GetAV 无需网络的 DOM 处理：中文标题（GetAV 精校，质量最高的来源）
     * 直接入缓存供三站复用；个别日文原标题记入 ja 等大模型兜底。
     * 与 Jable 同理：只有脚本未动过 DOM（缓存无 zh）时才信任 DOM 语言判定。
     */
    function processGetavDom() {
        const cards = collectGetavCards();
        let changed = false;
        cards.forEach(({ slug, anchor }) => {
            const hit = cache[slug];
            if (hit && hit.zh) return; // 已有中文（DOM 可能已被替换过），不重复判定
            const orig = (anchor.getAttribute('title') || anchor.textContent).trim();
            const lang = classifyTitle(orig);
            if (lang === 'cn') {
                if (setZh(slug, orig, 'getav')) changed = true;
            } else if (lang === 'ja' && (!hit || !hit.ja)) {
                cache[slug] = Object.assign(hit || {}, { ja: orig });
                changed = true;
            }
        });
        if (changed) saveCache(cache);
        // GetAV 本站保持站点原标题：只把本站标题入缓存供跨站复用，绝不把缓存回写到本站卡片。
        return cards;
    }

    /** GetAV 主流程：本站中文直接入缓存；日文原标题走「缓存 → Manko → 大模型」（不查自己） */
    async function enhanceGetavTitles() {
        if (running) {
            rerunAfter = true;
            return;
        }
        const cards = processGetavDom();
        if (!cards.length) return;
        const slugs = [...new Set(cards.map((c) => c.slug))];
        // 同样先算工作量再启动：Observer 高频回调不能让按钮状态空闪
        const wantManko = needMankoQuery(slugs);
        const wantZh = slugs.filter((s) => !cache[s] || !cache[s].zh);
        const needLlm = () => config.apiKey
            ? slugs.filter((s) => cache[s] && cache[s].ja && !cache[s].zh)
            : [];
        if (!wantManko.length && !wantZh.length && !needLlm().length) return;
        running = true;
        setButtonState('translating');
        try {
            // GetAV 上的日文原标题：先查 Manko，最后轮到大模型
            if (wantManko.length) await resolveViaManko(wantManko);
            const todo = needLlm();
            for (let i = 0; i < todo.length; i += 20) {
                const chunk = todo.slice(i, i + 20);
                const zhArr = await translateBatch(chunk.map((s) => cache[s].ja));
                chunk.forEach((s, j) => {
                    setZh(s, zhArr[j], 'llm');
                });
                saveCache(cache);
            }
            lastError = null;
            setButtonState('done');
        } catch (e) {
            log(e);
            lastError = describeTitleError(e);
            setButtonState('error', lastError);
            if (panel && panel.style.display !== 'none') msg(lastError);
        } finally {
            running = false;
            if (rerunAfter) {
                rerunAfter = false;
                setTimeout(enhanceTitles, 500);
            }
        }
    }

    /* ---------------- 123AV：标题修正 + 完整显示 ----------------
     * 站点事实（2026-12-16 实测）：Laravel + Alpine.js，语言路径 /en /ja /tw /ko，
     * 视频详情 /<lang>/v/<番号>。列表卡片标题是 a.card__link（内层 h3.card__title），
     * 首页轮播是 a.featured__link（内层 h2.featured__title），详情主标题 h1.watch__title，
     * 相关影片侧栏是 a.vside（内层 span.vside__title，站点用 line-clamp 截两行）。
     * 站点自带多语言机翻：/ja 是日文原标题（大模型兜底用），/tw 是繁中机翻——质量不稳，
     * 绝不作为中文来源入缓存，避免污染 MissAV / Jable / GetAV 共用缓存。
     */
    function normalize123avTitleStyle(el) {
        if (!el || !el.style) return;
        // 字号和行高统一交给响应式 CSS，翻译前后一致；清掉旧版内联值，否则 !important
        // 内联 15px 会盖住手机端 13px / 平板端 16px，也会残留旧译文的 11.25px。
        el.style.removeProperty('font-size');
        el.style.removeProperty('line-height');
        if (el.dataset) delete el.dataset.mveFontScaled;
    }

    function collect123avCards() {
        const out = [];
        if (!is123avCnPage()) return out;
        document.querySelectorAll('a.card__link[href*="/v/"], a.featured__link[href*="/v/"], a.vside[href*="/v/"]').forEach((anchor) => {
            const href = anchor.getAttribute('href') || '';
            let rawSlug = '';
            try {
                rawSlug = (new URL(href, location.origin).pathname.split('/').filter(Boolean).pop() || '').toLowerCase();
            } catch {}
            const slug = slugFromHref(href);
            if (!slug || !/\d/.test(slug)) return;
            // 写内层标题元素而不是 <a>：保留卡片上的 Alpine 绑定结构
            const titleEl = anchor.querySelector('.vside__title, h2, h3') || anchor;
            normalize123avTitleStyle(titleEl);
            out.push({ slug, rawSlug, anchor: titleEl, hidden: false });
        });
        const h1 = document.querySelector('h1.watch__title');
        const pageSlug = slugFromHref(location.href);
        const pageRaw = (location.pathname.split('/').filter(Boolean).pop() || '').toLowerCase();
        if (h1 && pageSlug && pageRaw && h1.textContent.toUpperCase().indexOf(pageSlug.toUpperCase()) !== -1) {
            out.unshift({ slug: pageSlug, rawSlug: pageRaw, anchor: h1, isDetail: true, hidden: false });
        }
        return out;
    }

    /** 无需网络的 DOM 处理：记住带后缀的原始路径；只在日文页记载 ja 原文 */
    function process123avDom() {
        const cards = collect123avCards();
        let changed = false;
        cards.forEach(({ slug, rawSlug, anchor, isDetail }) => {
            const hit = cache[slug] || {};
            // 缓存键统一用标准番号，但抓 /ja 原文时要用站点真实路径（可能带 -Uncensored-Leaked）。
            // 详情页路径优先：同页相关推荐常见同番号的「有碼版」，不能让它覆盖当前详情的原始路径。
            if (rawSlug && (isDetail || !hit.raw_slug) && hit.raw_slug !== rawSlug) {
                hit.raw_slug = rawSlug;
                changed = true;
            }
            cache[slug] = hit;
            if (hit.zh) return; // DOM 可能已被脚本替换，不再据它判定语言
            const orig = anchor.textContent.trim();
            if (KANA_RE.test(orig) && !hit.ja) {
                hit.ja = orig;
                changed = true;
            }
        });
        if (changed) saveCache(cache);
        applyCached(cards);
        return cards;
    }

    /** 从 123AV 日文详情页解析原始标题；番号不吻合的页面（跳转/404）拒绝入库 */
    function parse123avJaTitle(html, slug) {
        if (!html) return null;
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const h1 = doc.querySelector('h1.watch__title');
        if (!h1) return null;
        const t = h1.textContent.trim();
        if (!t || t.toUpperCase().indexOf(slug.toUpperCase()) === -1) return null;
        return t;
    }

    async function fetch123avJaTitle(slug) {
        const raw = (cache[slug] && cache[slug].raw_slug) || slug;
        const url = location.origin + '/ja/v/' + encodeURIComponent(raw);
        try {
            const r = await httpGet(url);
            if (r.status < 200 || r.status >= 300) return null;
            return parse123avJaTitle(r.text, slug);
        } catch (e) {
            log('123AV 日文页查询失败 ' + slug, e);
            return null;
        }
    }

    /** 123AV 主流程：免费中文链照常；缺中文且填了 Key 才抓 /ja 原文交给大模型 */
    async function enhance123avTitles() {
        if (!is123avCnPage()) return;
        if (running) {
            rerunAfter = true;
            return;
        }
        const cards = process123avDom();
        if (!cards.length) return;
        const slugs = [...new Set(cards.map((c) => c.slug))];
        const { urgent: wantZh, upgradeOnly } = splitGetavQueries(slugs);
        const wantManko = needMankoQuery(slugs);
        const pending = slugs.filter((s) => !cache[s] || !cache[s].zh);
        if (!wantZh.length && !wantManko.length && (!config.apiKey || !pending.length)) return;
        running = true;
        setButtonState('translating');
        try {
            if (wantZh.length) await resolveViaGetav(wantZh);
            const stillNeedManko = wantManko.filter((s) => !cache[s] || !cache[s].zh);
            if (stillNeedManko.length) await resolveViaManko(stillNeedManko);
            if (config.apiKey) {
                // 一页最多 20 部：日文页是逐部请求，避免首页几十张卡一口气打满站点
                const jaRemain = slugs.filter((s) => !cache[s] || (!cache[s].ja && !cache[s].zh)).slice(0, 20);
                for (let i = 0; i < jaRemain.length; i += 2) {
                    await Promise.all(jaRemain.slice(i, i + 2).map(async (s) => {
                        const ja = await fetch123avJaTitle(s);
                        if (ja) {
                            cache[s] = Object.assign(cache[s] || {}, { ja });
                            saveCache(cache);
                        }
                    }));
                }
                const todo = slugs.filter((s) => cache[s] && cache[s].ja && !cache[s].zh);
                for (let i = 0; i < todo.length; i += 20) {
                    const chunk = todo.slice(i, i + 20);
                    const zhArr = await translateBatch(chunk.map((s) => cache[s].ja));
                    chunk.forEach((s, j) => { setZh(s, zhArr[j], 'llm'); });
                    saveCache(cache);
                    applyCached(collectCards());
                }
            }
            lastError = null;
            setButtonState('done');
        } catch (e) {
            log(e);
            lastError = describeTitleError(e);
            setButtonState('error', lastError);
            if (panel && panel.style.display !== 'none') msg(lastError);
        } finally {
            running = false;
            if (rerunAfter) {
                rerunAfter = false;
                setTimeout(enhanceTitles, 500);
            }
            if (upgradeOnly.length) scheduleGetavUpgrade(upgradeOnly);
        }
    }

    function collectCards() {
        if (SITE === 'jable') return collectJableCards();
        if (SITE === 'getav') return collectGetavCards();
        if (SITE === '123av') return collect123avCards();
        const out = [];
        document.querySelectorAll('.thumbnail').forEach((thumb) => {
            // 标题链接优先在卡片内部找：首页（推荐/新着等网格）把 .my-2 标题放在
            // .thumbnail 里、而 .thumbnail 直接挂在 grid 下，若先查 parentElement，
            // 每张卡都会拿到整个网格里第一张卡的标题链接——所有卡片指向同一个番号，
            // 结果只有第一张卡的标题被替换（「首页标题不生效」的根因）。
            // 列表页标题若在卡片外层（每个卡片有独立包裹 div），内部查不到时再回退父级。
            const anchor = thumb.querySelector('.my-2 a[href], a.mv-full-title[href]') ||
                thumb.parentElement.querySelector('.my-2 a[href], a.mv-full-title[href]');
            if (!anchor) return;
            const slug = slugFromHref(anchor.href);
            if (!slug) return;
            const card = thumb.parentElement;
            const hidden = card && getComputedStyle(card).display === 'none';
            out.push({ slug, anchor, hidden });
        });
        // 首页/改版兜底：整页没有任何 .thumbnail 时，按「链接文本含番号」识别标题链接
        if (!out.length) out.push(...collectAnchorsBySlug('a[href]', 160));
        // 详情页主标题 h1（路径末段含数字视为番号页，排除 release 等列表页）
        const h1 = document.querySelector('h1');
        const pageSlug = slugFromHref(location.href);
        if (h1 && pageSlug && /\d/.test(pageSlug)) {
            out.push({ slug: pageSlug, anchor: h1, isDetail: true, hidden: false });
        }
        return out;
    }

    /** 缓存命中即回写中文译文；没有中文来源的番号保持原标题 */
    function applyCached(cards) {
        let applied = 0;
        cards.forEach(({ slug, anchor, hidden }) => {
            if (hidden) return; // 去重隐藏的卡片不写
            const hit = cache[slug];
            // 只写中文：没有中文来源的番号保持原标题（不再有「日文原标题」模式）
            const want = hit && hit.zh;
            if (want && anchor.textContent.trim() !== want) {
                // 123AV 卡片标题由采集期的响应式 CSS 控制；所有译文均不再改字号。
                setTextSafe(anchor, want, SITE !== '123av');
                applied++;
            }
        });
        if (SITE === 'jable') scheduleJableTitleHeights();
        return applied;
    }

    /** 主流程：先取中文（GetAV / Manko），未收录的再抓日文交给大模型兜底 */
    async function enhanceTitles() {
        if (!config.titlesEnabled) return;
        if (SITE === 'jable') return enhanceJableTitles();
        if (SITE === 'getav') return enhanceGetavTitles();
        if (SITE === '123av') return enhance123avTitles();
        if (running) {
            rerunAfter = true;
            return;
        }
        const cards = collectCards().filter((c) => !c.hidden);
        if (!cards.length) return;

        applyCached(cards);
        const allSlugs = [...new Set(cards.map((c) => c.slug))];
        const needJa = allSlugs.filter((s) => !cache[s] || !cache[s].ja);
        // 中文标题链：GetAV 精校中文免费、无需 Key，缺中文的番号就是有工作可做
        // （含「来源升级」：超过 3 天的 llm 旧译文会重查 GetAV，命中以精校替换机翻）
        const { urgent: needZh, upgradeOnly } = splitGetavQueries(allSlugs);
        const needManko = needMankoQuery(allSlugs);
        // 日文抓取（iframe + CF 验证，成本高）只服务大模型翻译：没填 Key 抓到也没人翻，
        // 直接跳过，只跑免费中文源
        const jaWanted = !!config.apiKey;
        if ((!needJa.length || !jaWanted) && !needManko.length && !needZh.length) return;

        running = true;
        setButtonState('translating');
        // 把当前可翻的（已有日文、缺中文）送去大模型；返回是否还有剩余
        const translateTodo = async () => {
            if (!config.apiKey) return;
            const todo = [...new Set(collectCards().filter((c) => !c.hidden).map((c) => c.slug))]
                .filter((s) => cache[s] && cache[s].ja && !cache[s].zh);
            for (let i = 0; i < todo.length; i += 20) {
                const chunk = todo.slice(i, i + 20);
                const jaArr = chunk.map((s) => cache[s].ja);
                const zhArr = await translateBatch(jaArr);
                chunk.forEach((s, j) => {
                    setZh(s, zhArr[j], 'llm'); // 大模型译文优先级最低，不会覆盖 getav/jable 来源
                });
                saveCache(cache);
                applyCached(collectCards());
            }
        };
        try {
            // 第 2 层：GetAV 精校中文源
            if (needZh.length) await resolveViaGetav(needZh);
            // 第 3 层：Manko 中文资料源（GetAV 未命中时补查）
            const stillNeedManko = needManko.filter((s) => !cache[s] || !cache[s].zh);
            if (stillNeedManko.length) await resolveViaManko(stillNeedManko);
            // 免费源命中的番号已有可靠中文，连日文原文都不再需要——
            // 日文抓取和大模型只为免费源都没收录的番号兜底
            const needJa2 = needJa.filter((s) => !cache[s] || !cache[s].zh);
            if (needJa2.length && jaWanted) {
                const isDetail = !!document.querySelector('h1') && !document.querySelector('.thumbnail');
                const jaUrl = isDetail ? jaDetailUrl(needJa2[0]) : jaListUrl();
                // 首次失败多为网络/代理波动或 CF 偶发验证：等 3 秒自动重试一次再放弃
                const jaMap = await fetchJaTitles(jaUrl, isDetail).catch(async (e) => {
                    log('日文页首次抓取失败，3 秒后重试：' + e.message);
                    await new Promise((r) => setTimeout(r, 3000));
                    return fetchJaTitles(jaUrl, isDetail);
                });
                needJa2.forEach((s) => {
                    if (jaMap[s]) cache[s] = Object.assign(cache[s] || {}, { ja: jaMap[s] });
                });
                saveCache(cache);
                applyCached(collectCards());
                // 先翻译列表页已覆盖的部分，用户尽早看到中文
                await translateTodo();
                // 各语言列表收录范围不同，日文列表页可能缺当前页的部分番号；
                // 缺口抓日文详情页补齐（两个并发，结果永久缓存，只补一次）
                if (!isDetail) {
                    const missing = needJa2.filter((s) => !cache[s] || !cache[s].ja).slice(0, 8);
                    for (let i = 0; i < missing.length; i += 2) {
                        await Promise.all(missing.slice(i, i + 2).map(async (s) => {
                            try {
                                const m = await fetchJaTitles(jaDetailUrl(s), true);
                                if (m[s]) {
                                    cache[s] = Object.assign(cache[s] || {}, { ja: m[s] });
                                    saveCache(cache);
                                    applyCached(collectCards());
                                }
                            } catch (e) {
                                log('详情页补抓失败 ' + s, e);
                            }
                        }));
                    }
                    // 补抓到位的新条目再翻一次
                    await translateTodo();
                }
            } else {
                await translateTodo();
            }
            lastError = null;
            setButtonState('done');
        } catch (e) {
            log(e);
            lastError = describeTitleError(e);
            setButtonState('error', lastError);
            if (panel && panel.style.display !== 'none') msg(lastError);
        } finally {
            running = false;
            if (rerunAfter) {
                rerunAfter = false;
                setTimeout(enhanceTitles, 500);
            }
            if (upgradeOnly.length) scheduleGetavUpgrade(upgradeOnly);
        }
    }

    /* ================================================================
     * 模块六 settings-ui：右下角浮动「译」按钮 + 设置面板
     * ================================================================ */

    let btn, btnLabel, panel, statusDot, lastError;

    function setButtonState(state, msgText) {
        if (!btn) return;
        const map = { idle: '译', translating: '译…', done: '译✓', error: '译!' };
        btnLabel.nodeValue = map[state] || '译';
        if (statusDot) {
            statusDot.style.background = { translating: '#f59e0b', done: '#34d399', error: '#ef4444' }[state] || '#6b7280';
            statusDot.title = msgText || '';
        }
    }

    function buildUI() {
        btn = document.createElement('button');
        btnLabel = document.createTextNode('译'); // 用文本节点改字，避免覆盖状态点小圆点
        btn.appendChild(btnLabel);
        btn.style.cssText =
            'position:fixed;right:16px;bottom:76px;z-index:99998;width:40px;height:40px;border-radius:50%;' +
            'border:1px solid #3b7cd7;background:#1f2430;color:#9db8dd;font-size:14px;cursor:pointer;' +
            'box-shadow:0 2px 10px rgba(0,0,0,.5);';
        statusDot = document.createElement('span');
        statusDot.style.cssText =
            'position:absolute;top:-2px;right:-2px;width:10px;height:10px;border-radius:50%;background:#6b7280;';
        btn.appendChild(statusDot);
        btn.addEventListener('click', togglePanel);
        if (!config.showButton) btn.style.display = 'none';
        document.body.appendChild(btn);

        panel = document.createElement('div');
        panel.style.cssText =
            'position:fixed;right:16px;bottom:124px;z-index:99999;width:300px;max-width:calc(100vw - 32px);' +
            // 手机小屏：面板高度封顶并内部滚动（dvh 适配移动浏览器地址栏，vh 兜底）
            'max-height:calc(100vh - 150px);max-height:calc(100dvh - 150px);' +
            'overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;' +
            'padding:14px;border-radius:10px;' +
            'background:#1f2430;border:1px solid #3b7cd7;color:#d7dee9;font-size:13px;display:none;' +
            'box-shadow:0 4px 20px rgba(0,0,0,.6);';
        // 面板分四组折叠（<details>）：默认全部收缩，
        // 用户按需展开，避免手机打开配置页时一口气铺满屏幕
        const secStyle = 'cursor:pointer;padding:7px 0;font-weight:600;color:#cbd5e1;';
        const boxStyle = 'padding:2px 0 4px';
        const inputStyle = 'width:100%;margin-top:2px;padding:5px;border-radius:6px;border:1px solid #4c566a;background:#2e3440;color:#eceff4';
        const ghostBtn = 'padding:6px;border:1px solid #4c566a;border-radius:6px;background:transparent;color:#d7dee9;cursor:pointer;font-size:12px';
        panel.innerHTML =
            '<div style="font-weight:600;margin-bottom:8px">' + ({ jable: 'Jable 标题增强设置', getav: 'GetAV 增强设置', '123av': '123AV 标题增强设置' }[SITE] || 'MissAV 综合增强设置') + '</div>' +
            '<button id="mve-save" style="width:100%;padding:6px;border:none;border-radius:6px;background:#3b7cd7;color:#fff;cursor:pointer">保存并应用</button>' +
            '<div style="margin:6px 0 2px;font-size:11px;color:#8b93a5">中文标题：缓存 → GetAV 精校 → Manko → 大模型兜底（前三级无需 Key；不再抓取 Jable）</div>' +
            '<details style="border-top:1px solid #2e3440;margin-top:4px">' +
            '<summary style="' + secStyle + '">大模型与 Key</summary>' +
            '<div style="' + boxStyle + '">' +
            '<label style="display:block;margin-bottom:2px">大模型服务<br><select id="mve-provider" style="' + inputStyle + '">' +
            PROVIDERS.map((p) => '<option value="' + p.id + '">' + p.name + '</option>').join('') +
            '</select></label>' +
            '<div id="mve-key-hint" style="margin:0 0 6px;font-size:11px;color:#8b93a5"></div>' +
            '<label style="display:block;margin-bottom:6px">API Key<br><input id="mve-key" type="password" placeholder="sk-..." style="' + inputStyle + '"></label>' +
            // 选「自定义」才展开的手填区；预设服务商的地址/模型由 PROVIDERS 提供
            '<div id="mve-custom-fields" style="display:none">' +
            '<label style="display:block;margin-bottom:6px">API 地址<br><input id="mve-base" style="' + inputStyle + '"></label>' +
            '<label style="display:block;margin-bottom:6px">模型<br><input id="mve-model" style="' + inputStyle + '"></label>' +
            '</div>' +
            '</div>' +
            '</details>' +
            '<details style="border-top:1px solid #2e3440">' +
            '<summary style="' + secStyle + '">功能开关</summary>' +
            '<div style="' + boxStyle + '">' +
            '<label style="display:flex;align-items:center;gap:6px;margin:6px 0"><input id="mve-enabled" type="checkbox"> 启用标题修正</label>' +
            '<label style="display:flex;align-items:center;gap:6px;margin:6px 0"><input id="mve-showbtn" type="checkbox"> 显示右下角「译」按钮（隐藏后可用脚本菜单打开本设置）</label>' +
            '<label style="display:flex;align-items:center;gap:6px;margin:6px 0"><input id="mve-dedup" type="checkbox"> 启用翻页去重（刷新生效）</label>' +
            '<label style="display:flex;align-items:center;gap:6px;margin:6px 0"><input id="mve-grid" type="checkbox"> 启用片单网格化（刷新生效）</label>' +
            '<label style="display:flex;align-items:center;gap:6px;margin:6px 0"><input id="mve-preview" type="checkbox"> 预览独占：同时只播放一个预览视频（刷新生效）</label>' +
            '<label style="display:flex;align-items:center;gap:6px;margin:6px 0"><input id="mve-getav-no-autoplay" type="checkbox"> 禁止视频详情自动播放（手动点击仍可播放）</label>' +
            '<label style="display:flex;align-items:center;gap:6px;margin:6px 0"><input id="mve-getav-long-preview" type="checkbox"> GetAV 封面改用 MissAV MP4 预览（失败恢复原预览，刷新生效）</label>' +
            '<label style="display:flex;align-items:center;gap:6px;margin:6px 0"><input id="mve-no-preview-autoplay" type="checkbox"> 禁止列表预览自动播放（123AV，手动点按仍可预览）</label>' +
            '</div>' +
            '</details>' +
            '<details style="border-top:1px solid #2e3440">' +
            '<summary style="' + secStyle + '">数据（缓存 / 备份）</summary>' +
            '<div style="' + boxStyle + '">' +
            '<div style="display:flex;gap:8px;margin-top:6px">' +
            '<button id="mve-export" style="flex:1;' + ghostBtn + '">导出配置+缓存</button>' +
            '<button id="mve-import" style="flex:1;' + ghostBtn + '">导入</button>' +
            '<input id="mve-import-file" type="file" accept=".json,application/json" style="display:none">' +
            '</div>' +
            '<div style="display:flex;gap:8px;margin-top:8px">' +
            '<button id="mve-clear" style="flex:1;' + ghostBtn + '">清缓存</button>' +
            '</div>' +
            '<div style="margin-top:6px;font-size:11px;color:#8b93a5">导出文件含明文 API Key，注意保管；可存入 iCloud 云盘跨浏览器导入</div>' +
            '</div>' +
            '</details>' +
            '<details style="border-top:1px solid #2e3440">' +
            '<summary style="' + secStyle + '">诊断与重查</summary>' +
            '<div style="' + boxStyle + '">' +
            '<div style="display:flex;gap:8px;margin-top:6px">' +
            '<button id="mve-retry" style="flex:1;' + ghostBtn + '">重查未收录</button>' +
            '<button id="mve-diag" style="flex:1;' + ghostBtn + '">诊断</button>' +
            '</div>' +
            '<button id="mve-getav-verify" style="width:100%;margin-top:8px;' + ghostBtn + '">打开 GetAV 验证页</button>' +
            '<div style="display:flex;gap:8px;margin-top:8px">' +
            '<input id="mve-actor-slug" placeholder="演员 slug 如 honjo-bell（留空=当前页）" style="flex:1;min-width:0;padding:6px 8px;border-radius:6px;border:1px solid #3a4256;background:#1a1f2b;color:#d7dfef;font-size:12px">' +
            '<button id="mve-actor-check" style="' + ghostBtn + '">演员译名自检</button>' +
            '</div>' +
            '<div style="margin-top:4px;font-size:11px;color:#8b93a5">自检会真实请求 123AV 日文页与 GetAV，逐项显示 HTTP 状态，判断 Alook 上 GetAV 跨站查询是否走通</div>' +
            '<pre id="mve-actor-diag-out" style="display:none;margin-top:6px;padding:8px;border-radius:6px;background:#12151d;color:#9db8dd;font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:320px;overflow:auto"></pre>' +
            '<pre id="mve-diag-out" style="display:none;margin-top:6px;padding:8px;border-radius:6px;background:#12151d;color:#9db8dd;font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:180px;overflow:auto"></pre>' +
            '</div>' +
            '</details>' +
            '<div id="mve-msg" style="margin-top:8px;font-size:12px;color:#9db8dd;min-height:14px"></div>';
        document.body.appendChild(panel);

        if (SITE !== 'missav') {
            // 这三个功能是 MissAV 专属，其他站点隐藏无关开关（保留配置值，回显/保存不受影响）
            ['#mve-dedup', '#mve-grid', '#mve-preview'].forEach((sel) => {
                const label = panel.querySelector(sel).closest('label');
                if (label) label.style.display = 'none';
            });
        }
        if (SITE !== 'getav') {
            ['#mve-getav-no-autoplay', '#mve-getav-long-preview'].forEach((sel) => {
                const label = panel.querySelector(sel).closest('label');
                if (label) label.style.display = 'none';
            });
        } else {
            const verify = panel.querySelector('#mve-getav-verify');
            if (verify) verify.style.display = 'none';
        }
        if (SITE !== '123av') {
            const label = panel.querySelector('#mve-no-preview-autoplay').closest('label');
            if (label) label.style.display = 'none';
        }

        // 切换服务商：更新 Key 申请提示；选「自定义」才展开地址/模型手填区
        panel.querySelector('#mve-provider').addEventListener('change', updateProviderUI);
        panel.querySelector('#mve-save').addEventListener('click', () => {
            const preset = PROVIDERS.find((p) => p.id === panel.querySelector('#mve-provider').value) || PROVIDERS[0];
            let baseUrl, model;
            if (preset.id === 'custom') {
                baseUrl = panel.querySelector('#mve-base').value.trim() || DEFAULTS.baseUrl;
                model = panel.querySelector('#mve-model').value.trim() || DEFAULTS.model;
            } else {
                baseUrl = preset.baseUrl;
                // 同一服务商保留当前模型（可能被 404 自动发现机制切换到更新型号）；
                // 换了服务商才采用新预设的默认模型
                model = (config.provider === preset.id && config.model) ? config.model : preset.model;
            }
            config = {
                provider: preset.id,
                baseUrl,
                apiKey: panel.querySelector('#mve-key').value.trim(),
                model,
                titlesEnabled: panel.querySelector('#mve-enabled').checked,
                dedupEnabled: panel.querySelector('#mve-dedup').checked,
                gridEnabled: panel.querySelector('#mve-grid').checked,
                previewExclusive: panel.querySelector('#mve-preview').checked,
                getavNoAutoplay: panel.querySelector('#mve-getav-no-autoplay').checked,
                getavLongPreview: panel.querySelector('#mve-getav-long-preview').checked,
                noPreviewAutoplay: panel.querySelector('#mve-no-preview-autoplay').checked,
                showButton: panel.querySelector('#mve-showbtn').checked,
            };
            btn.style.display = config.showButton ? '' : 'none';
            saveConfig(config);
            applyGetavNoAutoplay();
            lastError = null;
            msg('已保存' + (!config.apiKey ? '（未填 Key：GetAV 精校 / Jable 中文照常使用，未收录的保持原标题）' : ''));
            togglePanel();
            enhanceTitles();
        });
        panel.querySelector('#mve-clear').addEventListener('click', () => {
            cache = {};
            saveCache(cache);
            // 演员译名缓存也一并清除：此前只清标题缓存，错译会被永久锁定无法重翻。
            nameCache = {};
            saveNameCache();
            msg('缓存已清空（含演员译名），请刷新页面重新翻译');
        });
        panel.querySelector('#mve-export').addEventListener('click', exportBackup);
        const importFile = panel.querySelector('#mve-import-file');
        panel.querySelector('#mve-import').addEventListener('click', () => importFile.click());
        importFile.addEventListener('change', () => {
            if (importFile.files && importFile.files[0]) importBackup(importFile.files[0]);
            importFile.value = ''; // 允许重复导入同一个文件
        });
        panel.querySelector('#mve-diag').addEventListener('click', runDiagnostics);
        panel.querySelector('#mve-actor-check').addEventListener('click', runActorNameDiagnostics);
        panel.querySelector('#mve-getav-verify').addEventListener('click', openGetavVerifyPage);
        // 「重查未收录」：清掉 GetAV/Jable/Manko 的负缓存标记并立即重跑标题链。
        // 适用场景：明知某站刚收录了新片（负缓存 24h 内），不想等自动过期
        panel.querySelector('#mve-retry').addEventListener('click', () => {
            let n = 0;
            Object.keys(cache).forEach((k) => {
                const c = cache[k];
                if (!c) return;
                if (c.getavMiss) { delete c.getavMiss; n++; }
                if (c.jableMiss) { delete c.jableMiss; n++; }
                if (c.mankoMiss) { delete c.mankoMiss; n++; }
            });
            saveCache(cache);
            msg('已清除 ' + n + ' 条「未收录」标记，正在重新查询…');
            togglePanel();
            enhanceTitles();
        });
    }

    /* ---------------- 环境诊断（面板一键自检，结果可复制反馈） ---------------- */

    async function runDiagnostics() {
        const out = panel.querySelector('#mve-diag-out');
        out.style.display = 'block';
        const lines = [];
        const add = (k, v) => { lines.push(k + '：' + v); out.textContent = lines.join('\n'); };
        const diagnosticSlug = (() => {
            try {
                const card = collectCards().find((c) => c && c.slug && /\d/.test(c.slug));
                return (card && card.slug) || 'jur-857';
            } catch {
                return 'jur-857';
            }
        })();
        const ver = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '?';
        add('脚本版本', ver + '（站点：' + SITE + '）');
        add('GM_xhr', typeof GM_xmlhttpRequest === 'function' ? '✓ 存在' : '✗ 不存在（GetAV 跨站查询无法工作）');
        add('GM 存储', hasGM ? '✓ 存在' : '✗ 不存在（用 localStorage 兜底，缓存不跨站共享）');
        if (SITE === 'getav') {
            add('React 水合', !hydrationInfo.checked ? '等待中（门控尚未放行）'
                : (hydrationInfo.hydrated ? '✓ 已检测到 React 接管' : '✗ 未检测到 React') +
                  '，放行原因 ' + hydrationInfo.why + '，等待 ' + hydrationInfo.waitedMs + 'ms');
            add('文本改写', 'nodeValue ' + textWrites.node + ' 次 / 整块替换 ' + textWrites.block + ' 次' +
                (textWrites.samples.length ? '（' + textWrites.samples.join('，') + '）' : ''));
        }
        // 当前页卡片识别情况：排查「首页/某类页面标题不替换」时一眼看出是没识别到卡片，
        // 还是识别到了但两个中文源都没收录
        try {
            const cardsNow = collectCards();
            const uniq = [...new Set(cardsNow.map((c) => c.slug))];
            const src = { getav: 0, jable: 0, manko: 0, llm: 0 };
            uniq.forEach((s) => {
                const h = cache[s];
                if (h && h.zh) src[h.zhSrc && src[h.zhSrc] !== undefined ? h.zhSrc : 'llm']++;
            });
            add('页面卡片', cardsNow.length + ' 个标题链接 / ' + uniq.length + ' 个番号');
            add('缓存中文', 'getav ' + src.getav + ' / manko ' + src.manko + ' / jable ' + src.jable + ' / llm ' + src.llm);
        } catch (e) {
            add('页面卡片', '识别失败：' + (e && e.message));
        }
        const keys = Object.keys(cache);
        const zhN = keys.filter((k) => cache[k] && cache[k].zh).length;
        const missN = keys.filter((k) => cache[k] && cache[k].getavMiss).length;
        const mankoMissN = keys.filter((k) => cache[k] && cache[k].mankoMiss).length;
        add('缓存', keys.length + ' 条（含中文 ' + zhN + '，GetAV 负缓存 ' + missN + '，Manko 负缓存 ' + mankoMissN + '）');
        if (SITE !== 'getav' && typeof GM_xmlhttpRequest === 'function') {
            add('GetAV 查询', '测试中…');
            try {
                const r = await httpGet('https://getav.net/zh/videos/jur-857');
                const t = parseGetavTitle(r.text, 'jur-857');
                lines[lines.length - 1] = 'GetAV 查询：HTTP ' + r.status +
                    (t ? '，✓ 标题：' + t.slice(0, 40)
                       : '，但解析不到合规标题（异常页面，前 100 字：' + r.text.slice(0, 100).replace(/\s+/g, ' ') + '）');
            } catch (e) {
                lines[lines.length - 1] = 'GetAV 查询：✗ 失败——' + e.message +
                    '（可点「打开 GetAV 验证页」，由手机顶层页面读取标题）';
            }
            out.textContent = lines.join('\n');
        }
        if (typeof GM_xmlhttpRequest === 'function') {
            add('Manko 查询', '测试中（番号 ' + diagnosticSlug + '）…');
            try {
                const list = await fetchMankoApi('swx/movie/search?keyword=' + encodeURIComponent(diagnosticSlug) + '&size=24&page=1');
                const rows = Array.isArray(list) ? list : (Array.isArray(list && list.data) ? list.data : []);
                const row = rows.find((x) => String(x && x.title || '').toLowerCase() === diagnosticSlug.toLowerCase()) || rows[0];
                if (!row || !row._id) {
                    lines[lines.length - 1] = 'Manko 查询：搜索 HTTP 200，但未找到匹配番号';
                } else {
                    const detail = await fetchMankoApi('swx/movie/detail/' + encodeURIComponent(row._id));
                    const title = pickMankoChineseTitle(detail, diagnosticSlug);
                    lines[lines.length - 1] = 'Manko 查询：搜索/详情 HTTP 200' +
                        (title ? '，✓ 中文资料：' + title.slice(0, 60) : '，但详情没有合规中文标题/简介');
                }
            } catch (e) {
                lines[lines.length - 1] = 'Manko 查询：✗ 失败——' + e.message + '（可能是网络、后端域名或 @connect 授权限制）';
            }
            out.textContent = lines.join('\n');
        }
        if (SITE !== 'jable' && typeof GM_xmlhttpRequest === 'function') {
            add('Jable 查询', '测试中…');
            try {
                const r = await httpGet('https://jable.tv/videos/jur-857/');
                if (isCfChallenge(r)) {
                    markJableBlocked('Cloudflare 人机验证拦截');
                    lines[lines.length - 1] = 'Jable 查询：✗ HTTP 403——Cloudflare 人机验证拦截（本环境的 GM_xhr 过不了 CF，属环境限制非脚本故障；Jable 层本会话已自动停用，中文标题由其他来源兜底）';
                } else {
                    const t = parseJableTitle(r.text, 'jur-857');
                    lines[lines.length - 1] = 'Jable 查询：HTTP ' + r.status +
                        (t ? '，✓ 标题：' + t.slice(0, 40)
                           : '，但解析不到合规标题（异常页面，前 100 字：' + r.text.slice(0, 100).replace(/\s+/g, ' ') + '）');
                }
            } catch (e) {
                // 网络层失败（移动端常见）：单次不熔断，但提示这同样属于环境限制
                lines[lines.length - 1] = 'Jable 查询：✗ 失败——' + e.message +
                    '（本环境的 GM_xhr 无法连通 jable.tv，多为 Cloudflare 对脚本管理器请求的限制，属环境限制非脚本故障；连续失败 ' + JABLE_MAX_NET_FAILS + ' 次后 Jable 层会自动停用）';
            }
            out.textContent = lines.join('\n');
            add('Jable 层状态', jableBlocked ? '本会话已停用（' + jableBlockReason + '）' : '正常');
        }
        add('提示', '以上结果可截图发给作者排查');
    }

    /* ---------------- 123AV 演员译名 GetAV 链路自检（Alook 等环境排障） ----------------
     * 逐项真实请求并展示 HTTP 状态 / 耗时 / 解析结果，判断 GetAV 跨站查询是否走通。
     * 只调用纯查询函数，不读写 nameCache，不污染用户已有译名缓存。 */
    async function runActorNameDiagnostics() {
        const out = panel.querySelector('#mve-actor-diag-out');
        if (!out) return;
        out.style.display = 'block';
        const lines = [];
        const add = (s) => { lines.push(s); out.textContent = lines.join('\n'); };
        const timed = async (fn) => {
            const t0 = Date.now();
            try { return { ok: true, v: await fn(), ms: Date.now() - t0 }; }
            catch (e) { return { ok: false, err: e, ms: Date.now() - t0 }; }
        };
        const fmt = (r) => r.ok
            ? ('HTTP ' + (r.v && r.v.status) + ' · ' + r.ms + 'ms')
            : ('✗ ' + ((r.err && r.err.message) || r.err || '失败') + ' · ' + r.ms + 'ms');
        const errText = (e) => (e && e.message) || String(e || '');

        // 目标 slug：输入框优先；留空则从当前页自动探测（演员专页 / 详情 chip）。
        // 123AV 的 slug 是连字符格式（honjo-bell），但手输显示名常带空格（Honjo Bell）
        // 或下划线；直接拼进 URL 会变成 /honjo%20bell → 404，导致自检误判为「整条链不通」。
        // 统一规范化：小写、空白/下划线转连字符，兼容手输显示名。
        const normalizeSlug = (s) => String(s || '').trim().toLowerCase()
            .replace(/[\s_]+/g, '-').replace(/^-+|-+$/g, '');
        const rawInput = (panel.querySelector('#mve-actor-slug').value || '').trim();
        let slug = normalizeSlug(rawInput);
        if (!slug) {
            try {
                if (document.querySelector('h1.ahero__name')) {
                    slug = normalizeSlug(location.pathname.split('/').filter(Boolean).pop());
                }
            } catch (e) { /* ignore */ }
        }
        if (!slug) {
            try {
                const chip = document.querySelector('.watch__info-row dd.chips a.chip[href]');
                const href = chip ? (chip.getAttribute('href') || '') : '';
                if (chip && /\/(?:actresses?|actors?|stars?)\//i.test(href)) {
                    slug = normalizeSlug(href.split('/').filter(Boolean).pop());
                }
            } catch (e) { /* ignore */ }
        }
        if (!slug) slug = 'nao-suzu-mitake'; // 默认样本：格式特殊、免费源未收录

        const ver = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '?';
        add('=== 123AV 演员译名 GetAV 链路自检 ===');
        add('脚本版本：' + ver + '（站点：' + SITE + '）');
        add('目标演员 slug：' + slug);
        if (rawInput && normalizeSlug(rawInput) !== rawInput.toLowerCase()) {
            add('  提示：已把输入的「' + rawInput + '」规范化为连字符 slug（123AV 用 honjo-bell 这类格式）');
        }
        add('GM_xmlhttpRequest：' + (typeof GM_xmlhttpRequest === 'function' ? '✓ 存在' : '✗ 不存在 → GetAV 跨站查询无法工作'));
        add('');

        // [1] 123AV 日文页（真实链路 URL），取日文原名
        const jaUrl = 'https://123av.com/ja/actresses/' + encodeURIComponent(slug);
        let ja = '';
        add('[1] 123AV 日文页（真实链路，硬编码 123av.com）');
        const jaReal = await timed(() => httpGet123avPage(jaUrl));
        add('    ' + fmt(jaReal));
        if (jaReal.ok && jaReal.v.status >= 200 && jaReal.v.status < 300) {
            ja = parse123avJaName(jaReal.v.text);
            add('    日文原名：' + (ja || '(解析不到 h1.ahero__name)'));
        }
        if (typeof GM_xmlhttpRequest === 'function') {
            const jaGm = await timed(() => httpGet(jaUrl));
            add('    GM 通道单测：' + fmt(jaGm) +
                (jaGm.ok ? '，日文名 ' + (parse123avJaName(jaGm.v.text) || '(解析不到)') : ''));
        }
        add('');

        // [2] JavDB 映射表按日文名命中（免费优先源，不需 GetAV）
        add('[2] JavDB 映射表（jp 精确匹配）');
        if (ja) {
            const jr = await timed(() => lookupJavdbNameFromMapping(ja));
            add('    ' + (jr.ok ? (jr.v ? '命中：' + jr.v : '未命中（走 GetAV 链）') + ' · ' + jr.ms + 'ms'
                              : '✗ ' + errText(jr.err) + ' · ' + jr.ms + 'ms'));
        } else {
            add('    (无日文原名，跳过)');
        }
        add('');

        const getavResults = [];

        // [3] GetAV 日文搜索 /ja/search → star id
        add('[3] GetAV 日文搜索 /ja/search → star id');
        if (ja) {
            const variants = jaNameVariants(ja);
            for (const v of variants) {
                const url = 'https://getav.net/ja/search?q=' + encodeURIComponent(v);
                const r = await timed(() => httpGet(url));
                let id = '';
                if (r.ok && r.v.status >= 200 && r.v.status < 300) id = parseGetavJaStarId(r.v.text, variants);
                getavResults.push({ url: url, r: r });
                add('    ' + v + '：' + fmt(r) + (r.ok && r.v.status >= 200 && r.v.status < 300
                    ? '，star id ' + (id || '(未命中)') : ''));
                if (id) {
                    const zurl = 'https://getav.net/zh/stars/' + id;
                    const zr = await timed(() => httpGet(zurl));
                    getavResults.push({ url: zurl, r: zr });
                    let zh = '';
                    if (zr.ok && zr.v.status >= 200 && zr.v.status < 300) zh = parseGetavZhStarName(zr.v.text);
                    add('[4] GetAV 中文演员页 /zh/stars/' + id + '：' + fmt(zr) + (zh ? '，中文名 ' + zh : ''));
                    break;
                }
            }
        } else {
            add('    (无日文原名，跳过)');
        }
        add('');

        // [5] GetAV 罗马音兜底 /zh/search
        add('[5] GetAV 罗马音兜底 /zh/search');
        const romaji = nameSearchTerm(slug);
        const rurl = 'https://getav.net/zh/search?q=' + encodeURIComponent(romaji);
        const rr = await timed(() => httpGet(rurl));
        getavResults.push({ url: rurl, r: rr });
        let romajiZh = '';
        if (rr.ok && rr.v.status >= 200 && rr.v.status < 300) romajiZh = parseGetavName(rr.v.text);
        add('    ' + romaji + '：' + fmt(rr) + (romajiZh ? '，中文名 ' + romajiZh : (rr.ok ? '，(未命中)' : '')));
        add('');

        // [6] 完整链最终结果（复刻用户实际看到的译名）
        add('[6] 完整链 fetchFollowedName 最终译名');
        const fr = await timed(() => fetchFollowedName(slug));
        add('    ' + (fr.ok ? (fr.v || '(未收录，保持原名)') : '✗ 抛错：' + errText(fr.err)) + ' · ' + fr.ms + 'ms');
        add('');

        // 结论：404 表示请求已到达 GetAV 只是未收录，算"走通"；网络错误/超时/5xx 才算未走通
        const reached = getavResults.filter((x) => x.r.ok && x.r.v && x.r.v.status >= 200 && x.r.v.status < 500);
        const netFail = getavResults.filter((x) => !x.r.ok);
        add('=== 结论 ===');
        if (!getavResults.length) {
            add('✗ 未发起任何 GetAV 请求');
        } else if (reached.length) {
            add('✓ GetAV 跨站查询走通：' + reached.length + '/' + getavResults.length +
                ' 个请求到达 GetAV（含 404 未收录）。若译名仍不对，属解析/收录问题，不是跨站通道问题。');
        } else if (netFail.length === getavResults.length) {
            add('✗ GetAV 跨站查询未走通：所有请求都在网络层失败（GM_xmlhttpRequest 无法连通 getav.net）。');
            add('  Alook 常见原因：脚本管理器未授予跨域权限 / @connect 未生效 / 网络被拦截。');
            add('  可点「打开 GetAV 验证页」对比顶层页面能否访问。');
        } else {
            const statuses = getavResults.map((x) => (x.r.ok ? x.r.v.status : errText(x.r.err))).join(', ');
            add('⚠ GetAV 有响应但异常：' + statuses + '（403/429 多为限流或拦截，请稍后重试）。');
        }
        add('');
        add('以上结果可截图发给作者排查');
    }

    /* ---------------- 导出 / 导入（跨浏览器迁移，文件可存 iCloud 云盘） ---------------- */

    function exportBackup() {
        const data = {
            app: 'missav-enhancer',
            version: (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || 'unknown',
            exportedAt: new Date().toISOString(),
            config,
            cache,
        };
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'missav-enhancer-backup-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000); // 延迟回收，避免 Safari 下载失败
        msg('已导出：配置 + ' + Object.keys(cache).length + ' 条缓存（含 API Key，注意保管）');
    }

    function importBackup(file) {
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const data = JSON.parse(reader.result);
                if (!data || typeof data !== 'object' || (!data.config && !data.cache)) {
                    throw new Error('不是有效的备份文件');
                }
                if (data.config && typeof data.config === 'object') {
                    // Object.assign 补齐新增字段默认值，旧版本备份也能安全导入
                    config = Object.assign({}, DEFAULTS, data.config);
                    delete config.mode; // 旧备份里的「日文原标题」字段已废弃
                    saveConfig(config);
                }
                let cacheCount = 0;
                if (data.cache && typeof data.cache === 'object') {
                    cache = data.cache;
                    saveCache(cache);
                    cacheCount = Object.keys(cache).length;
                }
                msg('导入成功：配置 + ' + cacheCount + ' 条缓存，已生效');
                if (SITE !== 'getav') applyCached(collectCards()); // GetAV 本站标题永远保持站点原文
                enhanceTitles();
            } catch (e) {
                msg('导入失败：' + e.message);
            }
        };
        reader.onerror = () => msg('导入失败：文件读取错误');
        reader.readAsText(file);
    }

    function msg(t) {
        const el = panel && panel.querySelector('#mve-msg');
        if (el) el.textContent = t;
    }

    // 模块级函数（buildUI 绑定事件、togglePanel 回显都调用）：
    // 按当前选中的服务商更新 Key 申请提示，并切换自定义手填区显隐
    function updateProviderUI() {
        if (!panel) return;
        const p = PROVIDERS.find((x) => x.id === panel.querySelector('#mve-provider').value) || PROVIDERS[0];
        panel.querySelector('#mve-custom-fields').style.display = p.id === 'custom' ? '' : 'none';
        panel.querySelector('#mve-key-hint').textContent = p.id === 'custom'
            ? '自定义服务需手填 OpenAI 兼容接口地址与模型名'
            : '到 ' + p.keyHint + ' 申请 Key，粘贴到下方即可（地址和模型已自动填好）';
    }

    function togglePanel() {
        if (!panel) return;
        const show = panel.style.display === 'none';
        panel.style.display = show ? 'block' : 'none';
        if (show) {
            panel.querySelector('#mve-provider').value = config.provider || 'kimi';
            panel.querySelector('#mve-base').value = config.baseUrl;
            panel.querySelector('#mve-key').value = config.apiKey;
            panel.querySelector('#mve-model').value = config.model;
            updateProviderUI();
            panel.querySelector('#mve-enabled').checked = config.titlesEnabled;
            panel.querySelector('#mve-dedup').checked = config.dedupEnabled;
            panel.querySelector('#mve-grid').checked = config.gridEnabled;
            panel.querySelector('#mve-preview').checked = config.previewExclusive;
            panel.querySelector('#mve-getav-no-autoplay').checked = config.getavNoAutoplay;
            panel.querySelector('#mve-getav-long-preview').checked = config.getavLongPreview;
            panel.querySelector('#mve-no-preview-autoplay').checked = config.noPreviewAutoplay;
            panel.querySelector('#mve-showbtn').checked = config.showButton;
            if (lastError) msg('上次出错：' + lastError);
            else msg(!config.apiKey ? '未填 API Key：只用 GetAV / Jable 免费中文源，未收录的保持原标题' : '');
        }
    }

    /* ================================================================
     * 模块七 getav-ui：GetAV 界面增强（原 getav-full-titles 脚本并入）
     * 三个功能：解除标题截断、title 属性补全、订阅页三列网格卡片。
     * 与主流程共用 document-idle 启动，
     * 首次渲染可能有极短暂的截断闪现，Observer 会立即修正。
     * ================================================================ */

    /**
     * 当前是否 GetAV 订阅页。用函数而非常量：GetAV 是 Next.js 客户端路由，
     * 站内跳转不会重新加载脚本——常量会在脚本加载时定死，之后从别的页面
     * 点进订阅页就永远不生效（用户实测「首次进入没反应、刷新后才好」即此）。
     */
    function isGetavSubscriptionsPage() {
        return SITE === 'getav' && /\/profile\/subscriptions/.test(location.pathname);
    }

    /* 订阅标签保存在 URL 中：详情返回、整页重载、直接分享链接都能恢复。
     * 用 replaceState 而不是 pushState，切换标签不会给浏览器返回键增加历史层级。 */
    const GETAV_SUBSCRIPTION_TAB_LABELS = {
        actors: '演员',
        makers: '制作商',
        labels: '发行商',
        genres: '类型',
        series: '系列',
        directors: '导演',
        codes: '番号',
    };

    function getavSubscriptionTabKey(button) {
        const text = String(button && button.textContent || '').replace(/\s+/g, '');
        return Object.keys(GETAV_SUBSCRIPTION_TAB_LABELS).find((key) =>
            text.startsWith(GETAV_SUBSCRIPTION_TAB_LABELS[key])
        ) || '';
    }

    function collectGetavSubscriptionTabButtons() {
        if (!isGetavSubscriptionsPage()) return [];
        return [...document.querySelectorAll('button,[role="tab"]')].filter((button) =>
            !!getavSubscriptionTabKey(button)
        );
    }

    function isGetavSubscriptionTabActive(button) {
        return button.getAttribute('aria-selected') === 'true' ||
            button.getAttribute('aria-pressed') === 'true' ||
            button.getAttribute('data-state') === 'active' ||
            String(button.className || '').includes('bg-white/[0.08]');
    }

    function saveGetavSubscriptionTab(key) {
        if (!isGetavSubscriptionsPage() || !GETAV_SUBSCRIPTION_TAB_LABELS[key]) return;
        const url = new URL(location.href);
        if (key === 'actors') url.searchParams.delete('tab');
        else url.searchParams.set('tab', key);
        if (url.href !== location.href) history.replaceState(history.state, '', url.href);
    }

    function restoreGetavSubscriptionTab() {
        if (!isGetavSubscriptionsPage()) return false;
        const buttons = collectGetavSubscriptionTabButtons();
        if (!buttons.length) return false;
        const requested = new URL(location.href).searchParams.get('tab') || 'actors';
        const key = GETAV_SUBSCRIPTION_TAB_LABELS[requested] ? requested : 'actors';
        const active = buttons.find(isGetavSubscriptionTabActive);
        if (active && getavSubscriptionTabKey(active) === key) return true;
        const target = buttons.find((button) => getavSubscriptionTabKey(button) === key);
        if (!target) return false;
        target.click();
        return true;
    }

    function initGetavSubscriptionTabTracking() {
        document.addEventListener('click', (event) => {
            if (!isGetavSubscriptionsPage()) return;
            const target = event.target && event.target.closest ? event.target.closest('button,[role="tab"]') : null;
            const key = getavSubscriptionTabKey(target);
            if (!key) return;
            // 捕获阶段先保存，随后无论 React 是否重渲染，返回位置都已记录。
            saveGetavSubscriptionTab(key);
            if (key === 'series') {
                setTimeout(() => {
                    makeGetavThreeColumns();
                    enhanceGetavSubscriptionNames();
                }, 350);
            }
        }, true);
        const restore = () => setTimeout(() => {
            if (!restoreGetavSubscriptionTab()) return;
            makeGetavThreeColumns();
            enhanceGetavSubscriptionNames();
        }, 150);
        window.addEventListener('popstate', restore);
        window.addEventListener('pageshow', restore);
        restore();
    }

    function collectGetavSubscriptionCards() {
        if (!isGetavSubscriptionsPage()) return [];
        const out = [];
        const seen = new Set();
        document.querySelectorAll('a[href], [data-href], [data-url]').forEach((anchor) => {
            let id = '';
            try {
                const rawHref = anchor.href || anchor.getAttribute('data-href') || anchor.getAttribute('data-url') || '';
                const url = new URL(rawHref, location.origin);
                const path = url.pathname;
                const match = path.match(/\/series\/([^/]+)\/?$/i);
                id = match ? decodeURIComponent(match[1]).toLowerCase() : '';
                if (!id && /\/series\/?$/i.test(path)) {
                    id = String(url.searchParams.get('id') || url.searchParams.get('series') || url.searchParams.get('seriesId') || '').toLowerCase();
                }
            } catch { /* 忽略异常链接 */ }
            if (!id) return;
            const card = anchor.closest('div.flex.flex-col,article,li') || anchor.parentElement;
            const name = anchor.querySelector('p.truncate,p,[class*="name" i]') ||
                (card && card.querySelector('p.truncate,p,[class*="name" i],h3,h4')) || anchor;
            if (seen.has(id)) return;
            seen.add(id);
            out.push({ id, anchor, name, hidden: card ? getComputedStyle(card).display === 'none' : false });
        });
        return out;
    }

    let getavSeriesRunning = false;
    let getavSeriesRerun = false;

    function applyGetavSeriesImage(card, image) {
        if (!card || !card.anchor || !isGetavSeriesImageUsable(image)) return false;
        const anchor = card.anchor;
        let img = anchor.querySelector('img[data-mve-getav-series-image]');
        if (!img) {
            img = document.createElement('img');
            img.dataset.mveGetavSeriesImage = '1';
            img.className = 'mve-getav-series-image';
            img.loading = 'lazy';
            anchor.insertBefore(img, anchor.firstChild);
        }
        img.alt = card.name ? card.name.textContent.trim() : '系列封面';
        if (img.getAttribute('src') !== image) img.setAttribute('src', image);
        // 系列原卡片只有 film 图标占位；有封面后隐藏占位，避免上下两个圆圈。
        const placeholder = anchor.querySelector(':scope > div.rounded-full');
        if (placeholder) placeholder.style.setProperty('display', 'none', 'important');
        return true;
    }

    function applyGetavSeriesCount(card, count) {
        if (!card || !card.anchor || !Number.isInteger(count) || count < 0) return false;
        const anchor = card.anchor;
        // 原卡片第二行只有“系列”占位，直接复用来展示数量，不增加卡片高度。
        let node = anchor.querySelector('[data-mve-getav-series-count]') || anchor.querySelector('p.truncate + p');
        if (!node) {
            node = document.createElement('p');
            node.className = 'mve-getav-series-count';
            const parent = card.name && card.name.parentElement ? card.name.parentElement : anchor;
            parent.appendChild(node);
        }
        node.dataset.mveGetavSeriesCount = '1';
        node.textContent = String(count) + ' 部影片';
        return true;
    }

    async function enhanceGetavSubscriptionNames() {
        if (!config.titlesEnabled || !isGetavSubscriptionsPage()) return;
        if (getavSeriesRunning) {
            getavSeriesRerun = true;
            return;
        }
        const cards = collectGetavSubscriptionCards().filter((card) => !card.hidden);
        if (!cards.length) return;
        const pending = [];
        const now = Date.now();
        cards.forEach((card) => {
            const key = getavSeriesCacheKey(card.id);
            const hit = cache[key];
            if (hit && hit.zh) {
                if (card.name.textContent.trim() !== hit.zh) setTextSafe(card.name, hit.zh, true);
                if (isGetavSeriesImageUsable(hit.image)) applyGetavSeriesImage(card, hit.image);
                if (Number.isInteger(hit.count)) applyGetavSeriesCount(card, hit.count);
            }

            // 列表本身已是中文时先缓存标题，但不能因此跳过详情封面补抓。
            const current = card.name.textContent.trim();
            if (!hit || !hit.zh) {
                if (classifyTitle(current) === 'cn') {
                    cache[key] = Object.assign({}, hit || {}, {
                        zh: current,
                        imageChecked: false,
                        zhSrc: 'getav-series-dom',
                        updatedAt: now,
                    });
                }
            }

            const cached = cache[key];
            const hasImage = cached && isGetavSeriesImageUsable(cached.image);
            // 只有真正“查过且无图”才走负缓存；旧版误存的 Logo/通用图必须立即补查。
            const imageMissFresh = cached && !cached.image && cached.imageChecked && cached.imageCheckedAt &&
                now - cached.imageCheckedAt < GETAV_SERIES_IMAGE_MISS_TTL;
            const hasCount = cached && Number.isInteger(cached.count) && cached.count >= 0;
            const countMissFresh = cached && cached.countChecked && cached.countCheckedAt &&
                now - cached.countCheckedAt < GETAV_SERIES_IMAGE_MISS_TTL;
            if (cached && cached.zh && (hasImage || imageMissFresh) && (hasCount || countMissFresh)) return;
            // 旧缓存没有数量，补查一次；无图或无数量结果只缓存 24 小时。
            pending.push(card);
        });
        if (!pending.length) {
            saveCache(cache);
            return;
        }
        getavSeriesRunning = true;
        try {
            for (let i = 0; i < pending.length; i += 3) {
                await Promise.all(pending.slice(i, i + 3).map(async (card) => {
                    try {
                        const key = getavSeriesCacheKey(card.id);
                        const hit = cache[key];
                        const meta = await fetchGetavSeriesMeta(card.id, hit && hit.zh);
                        if (meta && document.contains(card.name)) {
                            if (card.name.textContent.trim() !== meta.zh) setTextSafe(card.name, meta.zh, true);
                            applyGetavSeriesImage(card, meta.image);
                            if (Number.isInteger(meta.count)) applyGetavSeriesCount(card, meta.count);
                        }
                    } catch (e) {
                        // 单张卡片的 DOM 已被 React 替换等情况，不应中断整批系列。
                        log('GetAV 系列卡片回写失败 ' + card.id, e);
                    }
                }));
                saveCache(cache);
            }
        } finally {
            getavSeriesRunning = false;
            if (getavSeriesRerun) {
                getavSeriesRerun = false;
                setTimeout(enhanceGetavSubscriptionNames, 300);
            }
        }
    }

    /** querySelectorAll 的补充：动态加载时新增节点本身可能也匹配选择器，需把 root 自身纳入 */
    function queryAllWithSelf(root, selector) {
        const list = [...(root || document).querySelectorAll(selector)];
        if (root && root.nodeType === 1 && typeof root.matches === 'function' && root.matches(selector)) {
            list.unshift(root);
        }
        return list;
    }

    function injectGetavStyles() {
        let css = `
        a[title], h1, h2, h3, h4, .title, .video-title, [class*="title"],
        [class*="Title"], [class*="name"], [class*="Name"] {
            white-space: normal !important;
            overflow: visible !important;
            text-overflow: unset !important;
            text-overflow: clip !important;
            -webkit-line-clamp: unset !important;
            -webkit-box-orient: unset !important;
            display: block !important;
            word-break: break-word !important;
            word-wrap: break-word !important;
            max-height: none !important;
            height: auto !important;
        }
        [class*="card"], [class*="item"], [class*="video"], [class*="post"],
        article, li, .entry {
            overflow: visible !important;
        }
        `;
        // 订阅页样式常驻注入（只在 #getav-sub-grid 存在时生效）：
        // SPA 跳转到订阅页不会再走一遍 init，按路径条件注入会漏掉样式
        css += `
        /* 触屏设备没有 hover，普通收藏列表的编辑按钮需要常显。 */
        @media (hover: none), (pointer: coarse) {
            li.relative.group > button.absolute.opacity-0 {
                opacity: 1 !important;
            }
        }

        /* ============ 手机端左侧抽屉：菜单项自适应多列 ============
         * 当前 GetAV 侧栏是 start-0 且没有 data-state；保留旧 left-0/open 与 Vaul 兼容。
         * 分组至少有 4 个直接链接（或 4 个含链接的 li）才改网格，避免误伤账户区。
         * 纯 CSS 随抽屉状态自动生效，不搬动 React 管理的节点，也不绑定点击事件。 */
        @media (max-width: 767px) {
            :is(
                [role="dialog"].fixed.inset-y-0.start-0,
                [role="dialog"].fixed.inset-y-0.left-0[data-state="open"],
                aside.fixed.inset-y-0.left-0[data-state="open"],
                [data-vaul-drawer-direction="left"][data-state="open"]
            ) :is(nav, div.flex.flex-col, ul):has(> a[href]:nth-child(4)),
            :is(
                [role="dialog"].fixed.inset-y-0.start-0,
                [role="dialog"].fixed.inset-y-0.left-0[data-state="open"],
                aside.fixed.inset-y-0.left-0[data-state="open"],
                [data-vaul-drawer-direction="left"][data-state="open"]
            ) ul:has(> li:nth-child(4) > a[href]) {
                display: grid !important;
                grid-template-columns: repeat(auto-fit, minmax(108px, 1fr)) !important;
                gap: 6px !important;
                width: 100% !important;
            }
            :is(
                [role="dialog"].fixed.inset-y-0.start-0,
                [role="dialog"].fixed.inset-y-0.left-0[data-state="open"],
                aside.fixed.inset-y-0.left-0[data-state="open"],
                [data-vaul-drawer-direction="left"][data-state="open"]
            ) :is(nav, div.flex.flex-col, ul):has(> a[href]:nth-child(4)) > a[href],
            :is(
                [role="dialog"].fixed.inset-y-0.start-0,
                [role="dialog"].fixed.inset-y-0.left-0[data-state="open"],
                aside.fixed.inset-y-0.left-0[data-state="open"],
                [data-vaul-drawer-direction="left"][data-state="open"]
            ) ul:has(> li:nth-child(4) > a[href]) > li {
                min-width: 0 !important;
                width: 100% !important;
                min-height: 40px !important;
                margin: 0 !important;
            }
            :is(
                [role="dialog"].fixed.inset-y-0.start-0,
                [role="dialog"].fixed.inset-y-0.left-0[data-state="open"],
                aside.fixed.inset-y-0.left-0[data-state="open"],
                [data-vaul-drawer-direction="left"][data-state="open"]
            ) :is(nav, div.flex.flex-col):has(> a[href]:nth-child(4)) > a[href],
            :is(
                [role="dialog"].fixed.inset-y-0.start-0,
                [role="dialog"].fixed.inset-y-0.left-0[data-state="open"],
                aside.fixed.inset-y-0.left-0[data-state="open"],
                [data-vaul-drawer-direction="left"][data-state="open"]
            ) ul:has(> li:nth-child(4) > a[href]) > li > a[href] {
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                gap: 6px !important;
                box-sizing: border-box !important;
                width: 100% !important;
                min-width: 0 !important;
                min-height: 40px !important;
                height: 100% !important;
                margin: 0 !important;
                padding: 8px !important;
                text-align: center !important;
                white-space: normal !important;
                line-height: 1.3 !important;
            }
            /* 资料库 / 游戏中心不在多列分组内，会被上方通用 a[title] 的
             * display:block 覆盖原站 flex，导致 SVG 与文字上下排列。
             * 单独恢复为账户按钮同款横向布局，不改变其他菜单项。 */
            :is(
                [role="dialog"].fixed.inset-y-0.start-0,
                [role="dialog"].fixed.inset-y-0.left-0[data-state="open"],
                aside.fixed.inset-y-0.left-0[data-state="open"],
                [data-vaul-drawer-direction="left"][data-state="open"]
            ) :is(a[href$="/library"], a[href$="/games"]) {
                display: flex !important;
                flex-direction: row !important;
                flex-wrap: nowrap !important;
                align-items: center !important;
                justify-content: flex-start !important;
                gap: 12px !important;
                width: 100% !important;
                min-height: 40px !important;
                height: auto !important;
                padding: 8px 12px !important;
                text-align: start !important;
                white-space: nowrap !important;
            }
        }

        /* ============ 订阅页：网格 ============ */
        #getav-sub-grid {
            display: grid !important;
            grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
            gap: 20px !important;
            border: none !important;
            width: 100% !important;
            padding: 8px 0 16px !important;
        }
        /* 窄屏（手机等宽度不够时）两列 */
        @media (max-width: 700px) {
            #getav-sub-grid {
                grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                gap: 14px !important;
            }
            #getav-sub-grid > div { padding: 14px !important; }
            #getav-sub-grid > div > a.flex .rounded-full {
                width: 60px !important;
                height: 60px !important;
            }
            #getav-sub-grid p.truncate { font-size: 13px !important; }
        }

        /* ============ 卡片本体 ============ */
        #getav-sub-grid > div {
            position: relative;
            display: flex !important;
            flex-direction: column !important;
            align-items: stretch !important;
            gap: 12px !important;
            padding: 18px !important;
            background: linear-gradient(165deg, rgba(255,255,255,0.045) 0%, rgba(255,255,255,0.015) 60%, rgba(255,255,255,0.03) 100%) !important;
            border: 1px solid rgba(255,255,255,0.08) !important;
            border-radius: 16px !important;
            transition: transform .22s cubic-bezier(.34,1.4,.5,1),
                        border-color .22s ease,
                        box-shadow .22s ease,
                        background .22s ease;
        }
        #getav-sub-grid > div:hover {
            transform: translateY(-4px);
            border-color: rgba(244,63,94,0.4) !important;
            background: linear-gradient(165deg, rgba(255,255,255,0.07) 0%, rgba(255,255,255,0.025) 60%, rgba(244,63,94,0.04) 100%) !important;
            box-shadow: 0 12px 32px rgba(0,0,0,0.45),
                        0 0 0 1px rgba(244,63,94,0.10),
                        0 4px 16px rgba(244,63,94,0.08) !important;
        }

        /* ============ 头像：顶部居中 + 悬浮光环 ============ */
        #getav-sub-grid > div > a.flex .rounded-full {
            width: 72px !important;
            height: 72px !important;
            margin: 2px auto 0 !important;
            transition: box-shadow .22s ease, border-color .22s ease !important;
        }
        #getav-sub-grid > div:hover > a.flex .rounded-full {
            border-color: rgba(244,63,94,0.55) !important;
            box-shadow: 0 0 0 3px rgba(244,63,94,0.16),
                        0 0 14px rgba(244,63,94,0.28) !important;
        }

        /* ============ 链接区：竖排居中（头像在上，名字在下） ============ */
        #getav-sub-grid > div > a.flex {
            display: flex !important;
            flex-direction: column !important;
            align-items: center !important;
            justify-content: flex-start !important;
            width: 100% !important;
            gap: 10px !important;
            text-align: center !important;
            text-decoration: none !important;
        }
        /* 系列封面：保持原始比例完整显示，只缩小、不裁剪。 */
        .mve-getav-series-image,
        #getav-sub-grid > div > a.flex img[data-mve-getav-series-image] {
            display: block !important;
            width: 100% !important;
            height: auto !important;
            max-height: 240px !important;
            margin: 0 auto !important;
            border-radius: 10px !important;
            object-fit: contain !important;
            object-position: center !important;
            border: 1px solid rgba(255,255,255,.10) !important;
            background: rgba(0,0,0,.22) !important;
        }
        /* 名字容器：显式撑满整行（不再依赖 flex 伸展，根治竖排问题） */
        #getav-sub-grid > div > a.flex > div.min-w-0 {
            width: 100% !important;
            min-width: 0 !important;
            text-align: center !important;
        }
        /* 中文名：最多两行，居中 */
        #getav-sub-grid p.truncate {
            font-size: 14px !important;
            font-weight: 600 !important;
            letter-spacing: 0.01em !important;
            line-height: 1.35 !important;
            color: #fff !important;
            white-space: normal !important;
            overflow: visible !important;
            text-overflow: unset !important;
            text-align: center !important;
        }
        /* 日文原名：小字居中 */
        #getav-sub-grid p.truncate + p {
            font-size: 11px !important;
            letter-spacing: 0.04em !important;
            color: rgba(255,255,255,0.40) !important;
            margin-top: 3px !important;
            text-align: center !important;
            white-space: normal !important;
            overflow: visible !important;
        }
        /* 卡片悬浮时名字高亮 */
        #getav-sub-grid > div:hover p.truncate {
            text-shadow: 0 0 12px rgba(244,63,94,0.35) !important;
        }

        /* ============ 取消订阅按钮 ============ */
        #getav-sub-grid > div > button {
            width: 100% !important;
            display: inline-flex !important;
            flex-direction: row !important;
            flex-wrap: nowrap !important;
            white-space: nowrap !important;
            align-items: center !important;
            justify-content: center !important;
            flex-shrink: 0 !important;
            margin-top: auto !important;
            padding: 9px 0 !important;
            font-size: 13px !important;
            letter-spacing: 0.1em !important;
            border-radius: 9999px !important;
            border: 1px solid rgba(255,255,255,0.10) !important;
            background: rgba(255,255,255,0.04) !important;
            color: rgba(255,255,255,0.62) !important;
            transition: all .2s ease !important;
        }
        #getav-sub-grid > div > button:hover {
            border-color: rgba(244,63,94,0.5) !important;
            background: rgba(244,63,94,0.12) !important;
            color: #fda4af !important;
            box-shadow: 0 2px 14px rgba(244,63,94,0.25) !important;
            transform: translateY(-1px) !important;
        }
        #getav-sub-grid > div > button:active {
            transform: scale(0.97) !important;
        }
        #getav-sub-grid > div > button svg {
            flex-shrink: 0 !important;
            margin-right: 6px !important;
            transition: transform .2s ease !important;
        }
        #getav-sub-grid > div > button:hover svg {
            transform: scale(1.12) rotate(-6deg) !important;
        }

        /* ============ 详情页演员卡片：简介 / 影片介绍 ============ */
        .mve-getav-actor-tablist {
            display: flex !important;
            width: 100% !important;
            margin: 0 0 16px !important;
            border-bottom: 1px solid rgba(255,255,255,.10) !important;
        }
        .mve-getav-actor-tab {
            position: relative !important;
            display: inline-flex !important;
            flex: 1 1 50% !important;
            align-items: center !important;
            justify-content: center !important;
            min-width: 0 !important;
            padding: 10px 8px !important;
            border: 0 !important;
            border-radius: 8px 8px 0 0 !important;
            background: transparent !important;
            color: rgba(255,255,255,.56) !important;
            font: inherit !important;
            font-size: 14px !important;
            font-weight: 600 !important;
            line-height: 1.4 !important;
            cursor: pointer !important;
            transition: color .18s ease, background .18s ease !important;
        }
        .mve-getav-actor-tab:hover {
            color: #fda4af !important;
            background: rgba(244,63,94,.06) !important;
        }
        .mve-getav-actor-tab[aria-selected="true"] {
            color: #fb7185 !important;
            background: rgba(244,63,94,.10) !important;
        }
        .mve-getav-actor-tab[aria-selected="true"]::after {
            content: "";
            position: absolute;
            right: 12px;
            bottom: -1px;
            left: 12px;
            height: 2px;
            border-radius: 2px 2px 0 0;
            background: #fb7185;
        }
        .mve-getav-actor-tab:focus-visible {
            outline: 2px solid rgba(251,113,133,.78) !important;
            outline-offset: -2px !important;
        }
        .mve-getav-actor-film-panel {
            min-height: 36px;
            padding: 0 2px 4px;
            color: rgba(255,255,255,.72);
            line-height: 1.7;
        }
        .mve-getav-actor-error { color: #fda4af; margin-bottom: 10px; }
        .mve-getav-actor-retry {
            padding: 7px 13px !important;
            border: 1px solid rgba(251,113,133,.65) !important;
            border-radius: 6px !important;
            background: rgba(244,63,94,.08) !important;
            color: #fda4af !important;
            cursor: pointer !important;
        }
        `;
        const style = document.createElement('style');
        style.id = 'getav-full-title-style';
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
    }

    /** 订阅页网格卡片（内联样式与 CSS 双保险——站点大量使用内联样式，纯 CSS 打不赢优先级） */
    function styleGetavCards() {
        document.querySelectorAll('#getav-sub-grid > div').forEach((card) => {
            const anchor = card.querySelector(':scope > a.flex');
            const btn = card.querySelector(':scope > button');

            if (anchor) {
                anchor.style.setProperty('display', 'flex', 'important');
                anchor.style.setProperty('flex-direction', 'column', 'important');
                anchor.style.setProperty('align-items', 'center', 'important');
                anchor.style.setProperty('justify-content', 'flex-start', 'important');
                anchor.style.setProperty('width', '100%', 'important');
                anchor.style.setProperty('gap', '10px', 'important');
                anchor.style.setProperty('text-align', 'center', 'important');

                const textDiv = anchor.querySelector(':scope > div.min-w-0');
                if (textDiv) {
                    textDiv.style.setProperty('width', '100%', 'important');
                    textDiv.style.setProperty('min-width', '0', 'important');
                    textDiv.style.setProperty('text-align', 'center', 'important');
                    textDiv.style.setProperty('flex', 'none', 'important');
                }
                const ps = anchor.querySelectorAll('p');
                ps.forEach((p) => {
                    p.style.setProperty('white-space', 'normal', 'important');
                    p.style.setProperty('overflow', 'visible', 'important');
                    p.style.setProperty('text-overflow', 'unset', 'important');
                    p.style.setProperty('text-align', 'center', 'important');
                    p.style.setProperty('max-width', '100%', 'important');
                });
                // 日文名和中文名完全相同时，隐藏日文名（避免重复，如“友田彩也香”）
                if (ps.length >= 2 && ps[0].textContent.trim() === ps[1].textContent.trim()) {
                    ps[1].style.setProperty('display', 'none', 'important');
                }
            }

            if (btn) {
                btn.style.setProperty('width', '100%', 'important');
                btn.style.setProperty('display', 'inline-flex', 'important');
                btn.style.setProperty('flex-direction', 'row', 'important');
                btn.style.setProperty('flex-wrap', 'nowrap', 'important');
                btn.style.setProperty('white-space', 'nowrap', 'important');
                btn.style.setProperty('align-items', 'center', 'important');
                btn.style.setProperty('justify-content', 'center', 'important');
                btn.style.setProperty('margin-top', 'auto', 'important');
                btn.style.setProperty('box-sizing', 'border-box', 'important');
                const svg = btn.querySelector('svg');
                if (svg) svg.style.setProperty('flex-shrink', '0', 'important');
            }
        });
    }

    function makeGetavThreeColumns() {
        if (!isGetavSubscriptionsPage()) return;
        const containers = document.querySelectorAll('div.divide-y');
        for (const c of containers) {
            if (c.id === 'getav-sub-grid') continue;
            const rows = Array.from(c.children).filter(
                (el) => el.matches && el.matches('div.flex.flex-col')
            );
            if (rows.length >= 3) {
                c.id = 'getav-sub-grid';
            }
        }
        styleGetavCards();
    }

    /** 展开仍被截断的元素 */
    function expandGetavTruncated(root) {
        const els = queryAllWithSelf(root, 'a, span, div, p, h1, h2, h3, h4, li');
        for (const el of els) {
            if (el.children.length > 3) continue;
            if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) {
                const cs = getComputedStyle(el);
                if (cs.whiteSpace === 'nowrap' || cs.textOverflow === 'ellipsis' ||
                    cs.overflow === 'hidden' || cs.webkitLineClamp !== 'none') {
                    el.style.setProperty('white-space', 'normal', 'important');
                    el.style.setProperty('overflow', 'visible', 'important');
                    el.style.setProperty('text-overflow', 'clip', 'important');
                    el.style.setProperty('-webkit-line-clamp', 'unset', 'important');
                    el.style.setProperty('display', 'block', 'important');
                    el.style.setProperty('max-height', 'none', 'important');
                    el.style.setProperty('height', 'auto', 'important');
                }
            }
        }
    }

    /** 用 title 属性补全文字 */
    function fillGetavFromTitle(root) {
        const els = queryAllWithSelf(root, 'a[title]');
        for (const el of els) {
            const t = el.getAttribute('title');
            if (t && (el.textContent.includes('…') || el.textContent.includes('...') ||
                el.textContent.trim().length < t.trim().length / 2)) {
                setTextSafe(el, t);
            }
        }
    }

    /** GetAV 界面增强入口（自带独立 Observer：增量扫描新增节点） */
    function initGetavUi() {
        injectGetavStyles();
        initGetavListRecovery();
        initGetavSubscriptionTabTracking();
        let timer = null;
        let pendingRoots = []; // 收集新增节点：只扫变化子树，避免每次变动都全文档强制同步布局
        const schedule = () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                const roots = pendingRoots.length ? pendingRoots.splice(0) : [document];
                // 新增节点过多（整页重渲染）时退化为一次全文档扫描，反而更省
                const targets = roots.length > 20 ? [document] : roots;
                for (const root of targets) {
                    fillGetavFromTitle(root);
                    expandGetavTruncated(root);
                }
                // Next.js 客户端进入订阅页不触发 pageshow，这里也按 URL 恢复标签。
                restoreGetavSubscriptionTab();
                makeGetavThreeColumns();
                ensureGetavActorTabs();
                captureGetavListSnapshot();
                enhanceGetavSubscriptionNames();
            }, 300);
        };
        fillGetavFromTitle(document);
        expandGetavTruncated(document);
        makeGetavThreeColumns();
        initFilmIntroStyles();
        ensureGetavActorTabs();
        captureGetavListSnapshot();
        enhanceGetavSubscriptionNames();
        new MutationObserver((muts) => {
            let hasAdded = false;
            for (const m of muts) {
                if (!m.addedNodes.length) continue;
                hasAdded = true;
                for (const n of m.addedNodes) {
                    if (n.nodeType === Node.ELEMENT_NODE) pendingRoots.push(n);
                }
            }
            if (hasAdded) schedule();
        }).observe(document.body, { childList: true, subtree: true });
        window.addEventListener('load', schedule);
    }

    /* ---------------- GetAV：返回列表页的页码/内容错位修复 ---------------- */

    const getavListRecoveryState = { installed: false, reloadScheduled: false, pendingCheck: false, attempts: 0, timer: null };

    function getavListRouteInfo() {
        if (SITE !== 'getav') return null;
        const path = location.pathname.replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/)/i, '') || '/';
        // 影片播放页不是列表；演员、系列、片商等详情本身仍是分页作品列表。
        if (/^\/videos\/[^/]+\/?$/i.test(path)) return null;
        const params = new URLSearchParams(location.search);
        const knownList = path === '/' || /^\/(?:new-releases|latest|hot|library|search|stars|series|makers|labels|genres|directors|codes|tags|categories)(?:\/[^/]+)?\/?$/i.test(path);
        const profileList = /^\/profile\/(?:favorites|history|likes|subscriptions)\/?$/i.test(path);
        // 所有显式带 page 的非播放页都按列表处理；常见首页即使没有 page 也先保存快照。
        if (!knownList && !profileList && !params.has('page')) return null;
        const sort = params.get('sort') || '';
        const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);
        const keyParams = new URLSearchParams(location.search);
        keyParams.set('page', String(page));
        keyParams.sort();
        // 保留搜索词和筛选条件，避免不同查询共用同一页码的快照。
        return { path: path.toLowerCase(), sort, page, key: location.origin + path.toLowerCase() + '?' + keyParams.toString() };
    }

    /** 实体首页只比较同类实体；实体详情和影片列表优先比较番号。 */
    function getavVisibleListSignature() {
        const mainAnchors = [...document.querySelectorAll('main a[href]')];
        const anchors = mainAnchors.length ? mainAnchors : [...document.querySelectorAll('a[href]')];
        const videos = [];
        const entities = [];
        anchors.forEach((anchor) => {
            try {
                const rawPath = new URL(anchor.href, location.origin).pathname;
                const path = rawPath.replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/)/i, '');
                const match = path.match(/^\/(videos|series|stars|makers|labels|genres|directors|codes|tags|categories)\/([^/]+)\/?$/i);
                if (!match) return;
                const kind = match[1].toLowerCase();
                const slug = decodeURIComponent(match[2]).toLowerCase();
                if (!slug) return;
                // 保持影片签名格式与旧版一致，升级后不会制造一次多余刷新。
                const identity = kind === 'videos' ? slug : kind + ':' + slug;
                const target = kind === 'videos' ? videos : entities;
                if (!target.includes(identity)) target.push(identity);
            } catch { /* 忽略异常链接 */ }
        });
        const currentPath = String(location.pathname || '/').replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/)/i, '');
        const entityRoot = currentPath.match(/^\/(series|stars|makers|labels|genres|directors|codes|tags|categories)\/?$/i);
        // 系列卡片也可能包含代表作影片链接，实体首页不能误用这些链接作指纹。
        const primary = entityRoot ? entities.filter((id) => id.startsWith(entityRoot[1].toLowerCase() + ':'))
            : (videos.length ? videos : entities);
        return primary.slice(0, 8).join('|');
    }

    function readGetavListSnapshot(key) {
        try {
            const raw = sessionStorage.getItem('mve-getav-list:' + key);
            const snapshot = raw ? JSON.parse(raw) : null;
            if (!snapshot || Date.now() - Number(snapshot.at || 0) > 30 * 60 * 1000) return null;
            return snapshot;
        } catch {
            return null;
        }
    }

    function captureGetavListSnapshot() {
        const info = getavListRouteInfo();
        if (!info || getavListRecoveryState.pendingCheck) return false;
        const signature = getavVisibleListSignature();
        if (!signature) return false;
        try {
            sessionStorage.setItem('mve-getav-list:' + info.key, JSON.stringify({
                page: info.page, sort: info.sort, signature, at: Date.now(),
            }));
        } catch { /* 隐私模式/禁用存储时降级为无状态修复 */ }
        return true;
    }

    function recoverGetavListAfterBack() {
        const info = getavListRouteInfo();
        if (getavListRecoveryState.reloadScheduled) return false;
        if (!info) {
            getavListRecoveryState.pendingCheck = false;
            return false;
        }
        const signature = getavVisibleListSignature();
        if (!signature) {
            // 客户端路由可能尚未渲染列表，短暂等待；期间禁止 Observer 覆盖原快照。
            if (getavListRecoveryState.pendingCheck && getavListRecoveryState.attempts < 4) {
                getavListRecoveryState.attempts++;
                getavListRecoveryState.timer = setTimeout(recoverGetavListAfterBack, 350);
            } else {
                getavListRecoveryState.pendingCheck = false;
            }
            return false;
        }
        getavListRecoveryState.pendingCheck = false;
        getavListRecoveryState.attempts = 0;
        const previous = readGetavListSnapshot(info.key);
        if (previous && previous.page === info.page && previous.sort === info.sort && previous.signature !== signature) {
            getavListRecoveryState.reloadScheduled = true;
            log('GetAV 返回列表页检测到页码与内容错位，重新加载：', info.key);
            setTimeout(() => location.reload(), 80);
            return true;
        }
        captureGetavListSnapshot();
        return false;
    }

    function scheduleGetavListRecovery() {
        if (getavListRecoveryState.reloadScheduled) return;
        clearTimeout(getavListRecoveryState.timer);
        getavListRecoveryState.pendingCheck = true;
        getavListRecoveryState.attempts = 0;
        // Next.js 先改 URL、随后异步替换列表；延迟到列表 DOM 稳定后再校验。
        getavListRecoveryState.timer = setTimeout(recoverGetavListAfterBack, 650);
    }

    function initGetavListRecovery() {
        if (getavListRecoveryState.installed) return;
        getavListRecoveryState.installed = true;
        // 首次进入先校验已有 sessionStorage 快照；正常首屏没有快照，不会刷新。
        recoverGetavListAfterBack();
        window.addEventListener('popstate', scheduleGetavListRecovery);
        window.addEventListener('pageshow', (event) => {
            if (event.persisted) scheduleGetavListRecovery();
        });
    }

    /* ---------------- GetAV：演员卡片内的简介 / 影片介绍 Tab ---------------- */

    const getavActorTabsState = {
        slug: '', card: null, originalChildren: [], originalDisplays: new Map(),
        observer: null, loading: false, loaded: false, requestSeq: 0,
    };

    function getavDetailSlug() {
        if (SITE !== 'getav') return '';
        const match = location.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?videos\/([^/]+)\/?$/i);
        if (!match) return '';
        try {
            const slug = decodeURIComponent(match[1]).toLowerCase();
            return /\d/.test(slug) ? slug : '';
        } catch {
            return '';
        }
    }

    function isGetavActorProfileLink(anchor) {
        try {
            return /\/(?:stars?|actresses?|actors?|models?|performers?)\//i.test(
                new URL(anchor.href, location.origin).pathname
            );
        } catch {
            return false;
        }
    }

    /**
     * 演员区没有可依赖的固定 id。优先以多语言“演员”标签和资料链接交叉定位；
     * 若页面只剩卡片语义，则仅接受唯一的 section/article/card，歧义时宁可不挂载。
     */
    function findGetavActorCard() {
        const links = [...document.querySelectorAll('a[href]')].filter(isGetavActorProfileLink);
        if (!links.length) return null;
        const actorLabel = /^(?:演员|演員|女优|女優|男優|明星|Cast|Stars?|Actresses?|Actors?|Performers?)\s*[:：]?$/i;
        const labelled = new Set();
        for (const link of links) {
            let node = link.parentElement;
            for (let depth = 0; node && depth < 7; depth++, node = node.parentElement) {
                if (node.matches && node.matches('main,body,html')) break;
                const labels = node.querySelectorAll ? node.querySelectorAll('h2,h3,h4,h5,h6,strong,b,span,p') : [];
                if ([...labels].some((el) => actorLabel.test(el.textContent.trim()))) {
                    labelled.add(node);
                    break;
                }
            }
        }
        if (labelled.size === 1) return [...labelled][0];
        if (labelled.size > 1) return null;

        const semantic = new Set();
        links.forEach((link) => {
            const card = link.closest && link.closest('section,article,[class*="card" i],[class*="panel" i]');
            if (card && !card.matches('main,body,html')) semantic.add(card);
        });
        return semantic.size === 1 ? [...semantic][0] : null;
    }

    function restoreGetavActorContent() {
        getavActorTabsState.originalChildren.forEach((node) => {
            const saved = getavActorTabsState.originalDisplays.get(node);
            if (!node || !node.style || !saved) return;
            if (saved.value) node.style.setProperty('display', saved.value, saved.priority);
            else node.style.removeProperty('display');
        });
    }

    function resetGetavActorTabsState() {
        restoreGetavActorContent();
        if (getavActorTabsState.observer) getavActorTabsState.observer.disconnect();
        if (getavActorTabsState.card) {
            const tabList = getavActorTabsState.card.querySelector('#mve-getav-actor-tabs');
            const panel = getavActorTabsState.card.querySelector('#mve-getav-actor-film-panel');
            if (tabList) tabList.remove();
            if (panel) panel.remove();
        }
        getavActorTabsState.requestSeq++;
        getavActorTabsState.slug = '';
        getavActorTabsState.card = null;
        getavActorTabsState.originalChildren = [];
        getavActorTabsState.originalDisplays = new Map();
        getavActorTabsState.observer = null;
        getavActorTabsState.loading = false;
        getavActorTabsState.loaded = false;
    }

    function renderGetavActorFilmError(panel, error, retry) {
        panel.textContent = '';
        const message = document.createElement('div');
        message.className = 'mve-getav-actor-error';
        message.textContent = '影片介绍读取失败：' + ((error && error.message) || error);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'mve-getav-actor-retry';
        button.textContent = '重新加载';
        button.addEventListener('click', retry);
        panel.append(message, button);
    }

    function setGetavActorTab(name) {
        const card = getavActorTabsState.card;
        if (!card) return;
        const showFilm = name === 'film';
        getavActorTabsState.originalChildren.forEach((node) => {
            if (!node || !node.style) return;
            if (showFilm) node.style.setProperty('display', 'none', 'important');
            else {
                const saved = getavActorTabsState.originalDisplays.get(node);
                if (saved && saved.value) node.style.setProperty('display', saved.value, saved.priority);
                else node.style.removeProperty('display');
            }
        });
        const profileTab = card.querySelector('[data-mve-getav-tab="profile"]');
        const filmTab = card.querySelector('[data-mve-getav-tab="film"]');
        const panel = card.querySelector('#mve-getav-actor-film-panel');
        if (profileTab) profileTab.setAttribute('aria-selected', String(!showFilm));
        if (filmTab) filmTab.setAttribute('aria-selected', String(showFilm));
        if (panel) {
            panel.hidden = !showFilm;
            panel.style.setProperty('display', showFilm ? 'block' : 'none', 'important');
        }
        if (showFilm && panel && !getavActorTabsState.loaded && !getavActorTabsState.loading) {
            loadGetavActorFilmIntro(panel, getavActorTabsState.slug);
        }
    }

    async function loadGetavActorFilmIntro(panel, slug) {
        if (!panel || getavActorTabsState.loading || getavActorTabsState.loaded) return;
        const requestSeq = ++getavActorTabsState.requestSeq;
        getavActorTabsState.loading = true;
        if (getavActorTabsState.observer) getavActorTabsState.observer.disconnect();
        panel.textContent = '正在读取影片介绍…';
        try {
            const data = await loadFilmIntro(slug);
            if (requestSeq !== getavActorTabsState.requestSeq || slug !== getavActorTabsState.slug) return;
            renderFilmIntro(panel, data);
            getavActorTabsState.loaded = true;
        } catch (error) {
            if (requestSeq !== getavActorTabsState.requestSeq || slug !== getavActorTabsState.slug) return;
            renderGetavActorFilmError(panel, error, () => loadGetavActorFilmIntro(panel, slug));
        } finally {
            if (requestSeq === getavActorTabsState.requestSeq) getavActorTabsState.loading = false;
        }
    }

    function startGetavActorFilmPreload(card, panel, slug) {
        if (typeof IntersectionObserver !== 'function') {
            loadGetavActorFilmIntro(panel, slug);
            return;
        }
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) loadGetavActorFilmIntro(panel, slug);
        }, { rootMargin: '300px 0px' });
        observer.observe(card);
        getavActorTabsState.observer = observer;
    }

    function ensureGetavActorTabs() {
        const slug = getavDetailSlug();
        if (!slug) {
            if (getavActorTabsState.card) resetGetavActorTabsState();
            return false;
        }
        const card = findGetavActorCard();
        if (!card) return false;
        const existing = card.querySelector('#mve-getav-actor-tabs');
        if (getavActorTabsState.slug === slug && getavActorTabsState.card === card && existing) return true;
        if (getavActorTabsState.card) resetGetavActorTabsState();
        if (existing) existing.remove();
        const stalePanel = card.querySelector('#mve-getav-actor-film-panel');
        if (stalePanel) stalePanel.remove();

        const originalChildren = [...card.children];
        const originalDisplays = new Map(originalChildren.map((node) => [node, {
            value: node.style.getPropertyValue('display'),
            priority: node.style.getPropertyPriority('display'),
        }]));
        const tabList = document.createElement('div');
        tabList.id = 'mve-getav-actor-tabs';
        tabList.className = 'mve-getav-actor-tablist';
        tabList.setAttribute('role', 'tablist');
        tabList.setAttribute('aria-label', '演员资料');
        const profileTab = document.createElement('button');
        profileTab.type = 'button';
        profileTab.className = 'mve-getav-actor-tab';
        profileTab.textContent = '简介';
        profileTab.dataset.mveGetavTab = 'profile';
        profileTab.setAttribute('role', 'tab');
        profileTab.setAttribute('aria-selected', 'true');
        profileTab.setAttribute('aria-controls', 'mve-getav-actor-profile');
        const filmTab = document.createElement('button');
        filmTab.type = 'button';
        filmTab.className = 'mve-getav-actor-tab';
        filmTab.textContent = '影片介绍';
        filmTab.dataset.mveGetavTab = 'film';
        filmTab.setAttribute('role', 'tab');
        filmTab.setAttribute('aria-selected', 'false');
        filmTab.setAttribute('aria-controls', 'mve-getav-actor-film-panel');
        tabList.append(profileTab, filmTab);

        const panel = document.createElement('div');
        panel.id = 'mve-getav-actor-film-panel';
        panel.className = 'mve-getav-actor-film-panel';
        panel.setAttribute('role', 'tabpanel');
        panel.hidden = true;
        panel.style.setProperty('display', 'none', 'important');
        panel.textContent = '演员卡片接近视口时自动加载影片介绍…';
        card.insertBefore(tabList, card.firstChild);
        card.appendChild(panel);

        getavActorTabsState.slug = slug;
        getavActorTabsState.card = card;
        getavActorTabsState.originalChildren = originalChildren;
        getavActorTabsState.originalDisplays = originalDisplays;
        getavActorTabsState.loading = false;
        getavActorTabsState.loaded = false;
        profileTab.addEventListener('click', () => setGetavActorTab('profile'));
        filmTab.addEventListener('click', () => setGetavActorTab('film'));
        startGetavActorFilmPreload(card, panel, slug);
        return true;
    }

    /* ================================================================
     * 模块八 film-intro：MissAV 详情页「影片介绍」Tab
     * 两个数据源，三站（MissAV / Jable / GetAV）共用同一套取数逻辑：
     *   1) 主源 netflav.com（Next.js 直出 __NEXT_DATA__）：
     *      GET /search?type=all&keyword=<番号> 按 code 精确匹配取 videoId，
     *      再 GET /video?id=<videoId> 取 description 与 previewImages；
     *   2) 兜底 7mmtv.sx：netflav 未收录（FC2 / 老番号）时按番号 POST 搜索，
     *      中文详情优先、英文回退，从 .video-introduction-images-text 与
     *      #fullvideo_showallcg 取文字和图片。
     * 命中哪个用哪个，来源写在面板底部；点击 Tab（MissAV）或滚动临近（Jable / GetAV）前不发请求。
     * 图片只限制宽度为容器宽度，保持原始比例，不裁剪、不拉伸。
     * ================================================================ */

    const filmIntroState = { installed: false, active: false, loading: false, cache: {} };

    function missavDetailSlug() {
        const slug = slugFromHref(location.href);
        return slug && /\d/.test(slug) && document.querySelector('h1') ? slug : '';
    }

    /**
     * 识别 MissAV 原生「详情」Tab。无语言前缀的页面可能显示日文「詳細」，
     * 其他语言路由也会继续变化；优先读取 Alpine 的 video_details 状态绑定，
     * 只有页面未暴露绑定时才退回多语言文字，避免功能依赖 /cn/ 路由。
     */
    function isFilmDetailsTab(el) {
        if (!el || !el.getAttribute) return false;
        const binding = ['@click', 'x-on:click', 'data-tab', 'data-target', 'data-bs-target', 'href', 'aria-controls']
            .map((name) => el.getAttribute(name) || '')
            .join(' ');
        if (/video[_-]details/i.test(binding)) return true;
        const text = el.textContent.trim().replace(/\s+/g, ' ');
        return /^(?:详情(?:页|信息)?|詳情|詳細|Details?|세부 정보|Chi tiết|รายละเอียด|Détails|Dettagli|Detalles|Detalhes|Подробности)$/i.test(text);
    }

    const NETFLAV_ORIGIN = 'https://netflav.com';

    /** 番号归一化：忽略大小写与分隔符差异，作为跨站匹配同一部片的主键 */
    function normalizeFilmCode(value) {
        return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    }

    /** netflav 是 Next.js 应用：整页状态以 __NEXT_DATA__ 直出，无需执行页面 JS 即可解析 */
    function parseNetflavState(html) {
        const match = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/i
            .exec(String(html || ''));
        if (!match) return null;
        try {
            return JSON.parse(match[1]);
        } catch {
            return null;
        }
    }

    function netflavStatePath(state, keys) {
        let node = state;
        for (const key of keys) {
            if (!node || typeof node !== 'object') return null;
            node = node[key];
        }
        return node === undefined ? null : node;
    }

    /**
     * 详情页只出标题，介绍正文要再进 /video 页，所以搜索只用「番号 → videoId」这一步。
     * netflav 搜索是模糊匹配，必须按 code/uCode 归一化后精确比对，宁可返回空也不认错片。
     */
    async function searchNetflavVideoId(keyword) {
        const url = NETFLAV_ORIGIN + '/search?type=all&keyword=' + encodeURIComponent(keyword);
        const res = await httpGet(url);
        if (res.status < 200 || res.status >= 300) throw new Error('netflav 搜索 HTTP ' + res.status);
        const docs = netflavStatePath(parseNetflavState(res.text), ['props', 'initialState', 'search', 'docs']);
        if (!Array.isArray(docs)) return '';
        const key = normalizeFilmCode(keyword);
        if (!key) return '';
        const hit = docs.find((doc) => {
            const code = normalizeFilmCode(doc && doc.code);
            const uCode = normalizeFilmCode(doc && doc.uCode);
            // 同一部片在库里可能存成「番号」「番号-C（中文字幕）」「番号-U（无码）」等多条记录
            return code === key || uCode === key || uCode === key + 'c' || uCode === key + 'u';
        });
        return hit ? String(hit.videoId || '') : '';
    }

    function parseNetflavIntro(html, slug) {
        const source = String(html || '');
        const data = netflavStatePath(parseNetflavState(source), ['props', 'initialState', 'video', 'data']) || {};
        const key = normalizeFilmCode(slug);
        if (key && data.code && normalizeFilmCode(data.code) !== key) return null;
        let text = String(data.description || '').trim();
        const images = [];
        const addImage = (url) => {
            try {
                const u = new URL(String(url || ''), NETFLAV_ORIGIN);
                if (u.protocol === 'https:' && !images.includes(u.href)) images.push(u.href);
            } catch { /* 忽略无效图片地址 */ }
        };
        (Array.isArray(data.previewImages) ? data.previewImages : []).forEach(addImage);
        // __NEXT_DATA__ 缺失或结构变动时退回 DOM：详情页把简介放在 .videocoverheader_description
        if (!text) {
            const doc = new DOMParser().parseFromString(source, 'text/html');
            const codeNode = doc.querySelector('.videocoverheader_code');
            const codeText = codeNode ? codeNode.textContent : '';
            if (key && !data.code && codeText && normalizeFilmCode(codeText) !== key) return null;
            const textNode = doc.querySelector('.videocoverheader_description');
            if (textNode) text = textNode.textContent.trim();
        }
        if (!text && !images.length) return null;
        return { text, images };
    }

    async function fetchNetflavIntro(slug) {
        // 版本后缀（-chinese-subtitle 等）不属于番号，查询前统一剥掉
        const code = baseCodeFromSlug(slug) || slug;
        const compact = normalizeFilmCode(code);
        const videoId = await searchNetflavVideoId(code);
        // 搜索对「ABC-123」和「ABC123」两种写法结果不同（前者命中、后者可能 0 条），换个写法再试一次
        const matched = videoId || (compact && compact !== code ? await searchNetflavVideoId(compact) : '');
        if (!matched) return null;
        const detailUrl = NETFLAV_ORIGIN + '/video?id=' + encodeURIComponent(matched);
        const detail = await httpGet(detailUrl);
        if (detail.status < 200 || detail.status >= 300) throw new Error('netflav 详情 HTTP ' + detail.status);
        const parsed = parseNetflavIntro(detail.text, code);
        return parsed ? Object.assign(parsed, { url: detailUrl, source: 'netflav' }) : null;
    }

    /* ---------------- 兜底源 7mmtv：netflav 未收录时使用 ----------------
     * 7mmtv 的详情页有中文/英文两套页面：先 POST 搜索中文详情，找不到或无介绍
     * 时回退英文；文字和图片都从详情 HTML 解析。netflav 缺 FC2 / 老番号较多，
     * 这里补齐覆盖率（部分番号只有图片没有文字，此时只展示图片）。
     */

    const SEVENMMTV_ORIGIN = 'https://7mmtv.sx';

    function parse7mmtvIntro(html, slug) {
        const doc = new DOMParser().parseFromString(html || '', 'text/html');
        const heading = doc.querySelector('.fullvideo-title, h1');
        const headingText = heading ? heading.textContent.trim() : '';
        if (slug && headingText && headingText.toLowerCase().indexOf(slug.toLowerCase()) === -1) return null;
        const textNode = doc.querySelector('.video-introduction-images-text');
        const text = textNode ? textNode.textContent.trim() : '';
        const images = [];
        const addImage = (url) => {
            try {
                const u = new URL(String(url || ''), SEVENMMTV_ORIGIN);
                if (u.protocol === 'https:' && !images.includes(u.href)) images.push(u.href);
            } catch { /* 忽略无效图片地址 */ }
        };
        doc.querySelectorAll('#fullvideo_showallcg img').forEach((img) => {
            addImage(img.getAttribute('data-src') || img.getAttribute('src'));
        });
        doc.querySelectorAll('script').forEach((script) => {
            const source = script.textContent || '';
            const re = /fullvideo_showallcg_arr\[\d+\]\s*=\s*['"]([^'"]+)['"]/g;
            let match;
            while ((match = re.exec(source))) addImage(match[1]);
        });
        if (!text && !images.length) return null;
        return { text, images };
    }

    async function fetch7mmtvIntro(slug, lang) {
        const prefix = lang === 'zh' ? 'zh' : 'en';
        const searchUrl = SEVENMMTV_ORIGIN + '/' + prefix + '/searchform_search/all/index.html';
        const body = 'op=search&search_keyword=' + encodeURIComponent(slug) + '&search_type=searchall';
        const search = await httpPost(searchUrl, body);
        if (search.status < 200 || search.status >= 300) throw new Error(prefix + ' 搜索 HTTP ' + search.status);
        const searchDoc = new DOMParser().parseFromString(search.text || '', 'text/html');
        const needle = slug.toLowerCase();
        let detailUrl = '';
        for (const anchor of searchDoc.querySelectorAll('a[href]')) {
            try {
                const u = new URL(anchor.href, SEVENMMTV_ORIGIN);
                const last = decodeURIComponent(u.pathname.split('/').pop() || '').replace(/\.html$/i, '');
                // 详情链接形如 /zh/chinese_content/55828/SONE-604.html，末段即番号
                if (last.toLowerCase() === needle && /_content\//i.test(u.pathname)) {
                    detailUrl = u.href;
                    break;
                }
            } catch { /* 忽略异常链接 */ }
        }
        if (!detailUrl) return null;
        const detail = await httpGet(detailUrl);
        if (detail.status < 200 || detail.status >= 300) throw new Error(prefix + ' 详情 HTTP ' + detail.status);
        const parsed = parse7mmtvIntro(detail.text, slug);
        return parsed ? Object.assign(parsed, { lang: prefix, url: detailUrl, source: '7mmtv' }) : null;
    }

    async function fetch7mmtvFilmIntro(slug) {
        let zhError = null;
        try {
            const zh = await fetch7mmtvIntro(slug, 'zh');
            if (zh) return zh;
        } catch (error) { zhError = error; }
        try {
            const en = await fetch7mmtvIntro(slug, 'en');
            if (en) return en;
        } catch (error) {
            throw new Error('中文/英文详情均请求失败：' + errorText(error));
        }
        if (zhError) throw new Error('中文详情无影片介绍，英文详情也未找到对应影片');
        return null;
    }

    function errorText(error) {
        return (error && error.message) || String(error || '未知错误');
    }

    /**
     * 先 netflav、未收录再走 7mmtv。两源都失败才抛错（界面显示重试），
     * 只有「两源都明确没有这部片」才返回 null（界面显示未找到）。
     */
    async function fetchFilmIntro(slug) {
        let netflavError = null;
        try {
            const hit = await fetchNetflavIntro(slug);
            if (hit) return hit;
        } catch (error) {
            netflavError = error;
        }
        try {
            const hit = await fetch7mmtvFilmIntro(slug);
            if (hit) return hit;
        } catch (error) {
            throw new Error('netflav ' + (netflavError ? '请求失败（' + errorText(netflavError) + '）' : '未收录') +
                '，7mmtv 请求失败（' + errorText(error) + '）');
        }
        if (netflavError) {
            throw new Error('netflav 请求失败（' + errorText(netflavError) + '），7mmtv 未收录该番号');
        }
        return null;
    }

    async function loadFilmIntro(slug) {
        if (filmIntroState.cache[slug]) return filmIntroState.cache[slug];
        const data = await fetchFilmIntro(slug);
        if (!data) return null;
        return (filmIntroState.cache[slug] = data);
    }

    function renderFilmIntro(panel, data) {
        panel.textContent = '';
        if (!data) {
            panel.textContent = 'netflav 与 7mmtv 均未找到对应的影片介绍。';
            return;
        }
        if (data.text) {
            const text = document.createElement('div');
            text.className = 'mve-film-intro-text';
            text.textContent = data.text;
            panel.appendChild(text);
        }
        // 占位图/空内容时才提示；有文字或还有可用图片就不打扰
        const insertNote = (message) => {
            if (panel.querySelector('.mve-film-intro-note')) return;
            const note = document.createElement('div');
            note.className = 'mve-film-intro-note';
            note.textContent = message;
            panel.insertBefore(note, panel.querySelector('.mve-film-intro-source') || null);
        };
        const refreshNote = () => {
            if (data.text || panel.querySelector('.mve-film-intro-images')) return;
            insertNote(data.images.length
                ? '该来源的影片介绍图片已失效，暂时无法显示。'
                : '该来源没有提供影片介绍文字。');
        };
        if (data.images.length) {
            const gallery = document.createElement('div');
            gallery.className = 'mve-film-intro-images';
            // 7mmtv 上不少老番号的 DMM 原图已下架，会 302 到 90×122 的 now_printing 占位图；
            // 直接按原比例拉满内容区会变成一整块空白，所以加载后按像素尺寸把占位图剔除
            const dropIfPlaceholder = (img) => {
                if (!img.naturalWidth || img.naturalWidth >= 200) return;
                img.remove();
                if (!gallery.querySelector('img')) gallery.remove();
            };
            data.images.forEach((url) => {
                const img = document.createElement('img');
                img.src = url;
                img.alt = '影片介绍图片';
                img.loading = 'lazy';
                img.addEventListener('load', () => {
                    dropIfPlaceholder(img);
                    refreshNote();
                });
                if (img.complete) dropIfPlaceholder(img);
                gallery.appendChild(img);
            });
            panel.appendChild(gallery);
        }
        refreshNote();
        if (data.url) {
            const source = document.createElement('a');
            source.href = data.url;
            source.target = '_blank';
            source.rel = 'noopener noreferrer';
            source.className = 'mve-film-intro-source';
            source.textContent = data.source === '7mmtv'
                ? '来源：7mmtv.sx（' + (data.lang === 'zh' ? '中文' : '英文') + '详情）'
                : '来源：netflav.com（影片详情）';
            panel.appendChild(source);
        }
    }

    function activateFilmIntroTab(tab, panel, tabList, contentRoot, detailPanel, detailRoot, detailState) {
        filmIntroState.active = true;
        try {
            const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : null;
            const pageDocument = pageWindow && pageWindow.document ? pageWindow.document : document;
            const pageAlpine = pageWindow ? pageWindow.Alpine :
                (typeof Alpine !== 'undefined' ? Alpine : null);
            const liveRoot = [...pageDocument.querySelectorAll('[x-data]')].find((el) =>
                (el.getAttribute('x-data') || '').indexOf('currentTab') !== -1
            ) || detailRoot;
            if (pageWindow && typeof pageWindow.eval === 'function') {
                pageWindow.eval('(function(){var r=[].slice.call(document.querySelectorAll("[x-data]")).find(function(el){return (el.getAttribute("x-data")||"").indexOf("currentTab")!==-1;});if(r&&window.Alpine&&window.Alpine.closestDataStack){window.Alpine.closestDataStack(r)[0].currentTab="film_intro";}})()');
            } else if (liveRoot && pageAlpine && typeof pageAlpine.evaluate === 'function') {
                pageAlpine.evaluate(liveRoot, 'currentTab = "film_intro"');
            } else if (detailState) {
                detailState.currentTab = 'film_intro';
            }
        } catch { if (detailState) detailState.currentTab = 'film_intro'; }
        tabList.querySelectorAll('a,button,[role="tab"]').forEach((el) => {
            if (el !== tab) {
                el.setAttribute('aria-selected', 'false');
                el.classList.remove('active');
            }
        });
        tab.setAttribute('aria-selected', 'true');
        tab.classList.add('active');
        const syncVisual = (active) => {
            const detailsTab = [...tabList.querySelectorAll('a,button,[role="tab"]')].find((el) =>
                el !== tab && isFilmDetailsTab(el)
            );
            if (detailsTab) {
                detailsTab.classList.toggle('border-red-400', !active);
                detailsTab.classList.toggle('text-red-400', !active);
                detailsTab.classList.toggle('border-transparent', active);
                detailsTab.classList.toggle('text-gray-500', active);
            }
            tab.classList.toggle('border-red-400', active);
            tab.classList.toggle('text-red-400', active);
            tab.classList.toggle('border-transparent', !active);
            tab.classList.toggle('text-gray-500', !active);
            panel.hidden = !active;
            panel.style.setProperty('display', active ? 'block' : 'none', 'important');
            if (detailPanel) {
                detailPanel.hidden = active;
                detailPanel.style.setProperty('display', active ? 'none' : '', 'important');
            }
        };
        syncVisual(true);
        // Alpine 可能在点击后回写样式；用户已切走时必须停止这些延迟校正。
        [0, 50, 200, 500, 1000].forEach((ms) => setTimeout(() => {
            if (filmIntroState.active) syncVisual(true);
        }, ms));
        contentRoot.querySelectorAll('.tab-pane, [role="tabpanel"]').forEach((pane) => {
            if (pane !== panel) pane.classList.remove('active', 'show');
            if (pane !== panel) pane.hidden = true;
        });
        if (detailPanel && detailPanel !== panel) {
            detailPanel.hidden = true;
            detailPanel.classList.remove('active', 'show');
        }
        panel.hidden = false;
        panel.classList.add('active', 'show');
        if (filmIntroState.loading) return;
        const slug = missavDetailSlug();
        if (!slug || filmIntroState.cache[slug]) {
            if (slug) renderFilmIntro(panel, filmIntroState.cache[slug]);
            return;
        }
        filmIntroState.loading = true;
        panel.textContent = '正在读取影片介绍…';
        loadFilmIntro(slug).then((data) => renderFilmIntro(panel, data)).catch((e) => {
            panel.textContent = '影片介绍读取失败：' + ((e && e.message) || e);
        }).finally(() => { filmIntroState.loading = false; });
    }

    function ensureFilmIntroTab() {
        if (filmIntroState.installed || !missavDetailSlug()) return filmIntroState.installed;
        const candidates = [...document.querySelectorAll('a,button,[role="tab"]')].filter(isFilmDetailsTab);
        const original = candidates[0];
        if (!original) return false;
        const tabList = original.closest('[role="tablist"],ul,.nav-tabs,.tabs') || original.parentElement;
        const targetRef = original.getAttribute('data-bs-target') || original.getAttribute('data-target') ||
            (original.getAttribute('href') || '').split('?')[0];
        let detailPanel = null;
        if (targetRef && targetRef.charAt(0) === '#') {
            try { detailPanel = document.querySelector(targetRef); } catch { /* 忽略无效选择器 */ }
        }
        if (!detailPanel) detailPanel = document.querySelector('[x-show*="video_details"]');
        const detailRoot = [...document.querySelectorAll('[x-data]')].find((el) =>
            (el.getAttribute('x-data') || '').indexOf('currentTab') !== -1
        );
        let detailState = null;
        try {
            const pageAlpine = typeof unsafeWindow !== 'undefined' ? unsafeWindow.Alpine :
                (typeof Alpine !== 'undefined' ? Alpine : null);
            if (detailRoot && pageAlpine && pageAlpine.closestDataStack) {
                detailState = (pageAlpine.closestDataStack(detailRoot) || [])[0] || null;
            }
        } catch { /* Alpine 尚未完全初始化时仍可用 DOM 兜底 */ }
        // MissAV 的详情页没有 .tab-content；介绍面板必须挂在原详情面板旁，
        // 否则退到 body 末尾，点击后只能在页脚之后看到内容。
        const contentRoot = (detailPanel && detailPanel.parentElement) || document.querySelector('.tab-content') ||
            original.closest('section,main,article') || document.body;
        const panel = document.createElement('div');
        panel.id = 'mve-film-intro-panel';
        panel.className = 'tab-pane mve-film-intro-panel';
        panel.hidden = true;
        const item = original.closest('li');
        const tab = (item ? item.cloneNode(true) : original.cloneNode(true));
        tab.querySelectorAll ? tab.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id')) : null;
        tab.classList.remove('active', 'show');
        const tabControl = tab.matches && tab.matches('a,button,[role="tab"]') ? tab : tab.querySelector('a,button,[role="tab"]');
        if (!tabControl) return false;
        tabControl.classList.remove('active', 'show');
        ['data-toggle', 'data-bs-toggle', 'data-target', 'data-bs-target', 'aria-controls'].forEach((name) => tabControl.removeAttribute(name));
        ['@click', 'x-on:click', ':class', 'x-bind:class', 'aria-current'].forEach((name) => tabControl.removeAttribute(name));
        tabControl.classList.remove('border-red-400', 'text-red-400');
        tabControl.classList.add('border-transparent', 'text-gray-500', 'hover:text-nord4', 'hover:border-gray-400');
        tabControl.textContent = '影片介绍';
        tabControl.classList.add('mve-film-intro-tab');
        tabControl.setAttribute('href', '#mve-film-intro-panel');
        tabControl.setAttribute('role', 'tab');
        tabControl.setAttribute('aria-selected', 'false');
        tabControl.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            activateFilmIntroTab(tabControl, panel, tabList, contentRoot, detailPanel, detailRoot, detailState);
        });
        tabList.appendChild(tab);
        if (detailPanel && detailPanel.parentElement === contentRoot) {
            detailPanel.insertAdjacentElement('afterend', panel);
        } else {
            contentRoot.appendChild(panel);
        }
        tabList.addEventListener('click', (event) => {
            const clickedTab = event.target.closest('a,button,[role="tab"]');
            if (!clickedTab || clickedTab === tab || clickedTab.closest('.mve-film-intro-tab')) return;
            const isDetailsTab = isFilmDetailsTab(clickedTab);
            filmIntroState.active = false;
            panel.hidden = true;
            panel.style.setProperty('display', 'none', 'important');
            tab.setAttribute('aria-selected', 'false');
            tab.classList.remove('border-red-400', 'text-red-400', 'active');
            tab.classList.add('border-transparent', 'text-gray-500');
            clickedTab.setAttribute('aria-selected', 'true');
            if (isDetailsTab) {
                if (detailPanel) detailPanel.hidden = false;
                if (detailPanel) detailPanel.style.setProperty('display', '', 'important');
                clickedTab.classList.add('border-red-400', 'text-red-400');
                clickedTab.classList.remove('border-transparent', 'text-gray-500');
            }
        });
        filmIntroState.installed = true;
        return true;
    }

    function initFilmIntroTab() {
        initFilmIntroStyles();
        if (ensureFilmIntroTab()) return;
        const observer = new MutationObserver(() => {
            if (ensureFilmIntroTab()) observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => observer.disconnect(), 12000);
    }

    function initFilmIntroStyles() {
        injectStyleOnce('mve-film-intro-style',
            '.mve-film-intro-panel{padding:12px 0;line-height:1.7;color:#b8babc;}' +
            '.mve-film-intro-text{white-space:pre-wrap;margin-bottom:16px;}' +
            '.mve-film-intro-images img{display:block;width:100%;height:auto;object-fit:contain;margin:0 auto 12px;}' +
            '.mve-film-intro-note{margin-bottom:16px;font-size:13px;opacity:.72;}' +
            '.mve-film-intro-source{display:block;margin-top:16px;font-size:12px;opacity:.75;}');
    }

    /* ---------------- Jable：标签与反馈框之间的影片介绍卡片 ---------------- */

    const jableFilmIntroState = { installed: false, loading: false, observer: null };

    function jableDetailSlug() {
        if (SITE !== 'jable') return '';
        // Jable 会把部分影片分流到 /s0/videos/...、/s1/videos/... 等路径。
        const match = location.pathname.match(/^\/(?:s\d+\/)?videos\/([^/]+)\/?$/i);
        if (!match) return '';
        try {
            const slug = decodeURIComponent(match[1]).toLowerCase();
            return /\d/.test(slug) ? slug : '';
        } catch {
            return '';
        }
    }

    /**
     * Jable 的标签区没有稳定的 id。优先找「標籤 / 标签 / Tags」标题所在的
     * 小容器；找不到标题时，退回到包含最多 /tags/ 链接的直接父容器。
     */
    function findJableTagsSection() {
        const tagLinks = [...document.querySelectorAll('a[href]')].filter((a) => {
            try { return /\/tags\//i.test(new URL(a.href, location.origin).pathname); }
            catch { return false; }
        });
        if (!tagLinks.length) return null;

        const labels = [...document.querySelectorAll('h2,h3,h4,h5,h6,strong,b,span')];
        const label = labels.find((el) => /^(?:標籤|标签|Tags?)\s*[:：]?$/i.test(el.textContent.trim()));
        if (label) {
            let section = label.parentElement;
            for (let depth = 0; section && depth < 4; depth++, section = section.parentElement) {
                if (tagLinks.some((link) => section.contains(link))) return section;
                if (section.matches('main,article,body')) break;
            }
        }

        const groups = new Map();
        tagLinks.forEach((link) => {
            const parent = link.parentElement;
            if (parent) groups.set(parent, (groups.get(parent) || 0) + 1);
        });
        let best = null;
        let bestCount = 0;
        groups.forEach((count, parent) => {
            if (count > bestCount) { best = parent; bestCount = count; }
        });
        return best;
    }

    function findJableFeedbackBox() {
        return document.querySelector(
            '#comments,#comment,#disqus_thread,.comments,.comment-section,.comment-area,.feedback,' +
            'iframe[src*="disqus"],iframe[src*="comment"],iframe[title*="comment" i]'
        );
    }

    /** 把卡片放到标签之后；评论框已存在时，确保卡片处于其前面的同级分支。 */
    function placeJableFilmIntroCard(card, tagsSection) {
        const feedback = findJableFeedbackBox();
        if (feedback && (tagsSection.compareDocumentPosition(feedback) & Node.DOCUMENT_POSITION_FOLLOWING)) {
            let feedbackBranch = feedback;
            while (feedbackBranch.parentElement && !feedbackBranch.parentElement.contains(tagsSection)) {
                feedbackBranch = feedbackBranch.parentElement;
            }
            const common = feedbackBranch.parentElement;
            // 若最低公共容器已经是 body/html，说明命中了页面其他位置的泛用
            // feedback 元素；此时宁可紧跟标签插入，避免卡片被抬到页脚前。
            if (common && common.contains(tagsSection) && !common.matches('body,html')) {
                common.insertBefore(card, feedbackBranch);
                return true;
            }
        }
        tagsSection.insertAdjacentElement('afterend', card);
        return true;
    }

    function renderJableFilmIntroError(body, error, retry) {
        body.textContent = '';
        const message = document.createElement('div');
        message.className = 'mve-jable-film-intro-error';
        message.textContent = '影片介绍读取失败：' + ((error && error.message) || error);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'mve-jable-film-intro-retry';
        button.textContent = '重新加载';
        button.addEventListener('click', retry);
        body.append(message, button);
    }

    function startJableFilmIntroLazyLoad(card, body, slug) {
        let intersectionObserver = null;
        const load = async () => {
            if (jableFilmIntroState.loading) return;
            jableFilmIntroState.loading = true;
            if (intersectionObserver) intersectionObserver.disconnect();
            body.textContent = '正在读取影片介绍…';
            try {
                const data = await loadFilmIntro(slug);
                renderFilmIntro(body, data);
            } catch (error) {
                renderJableFilmIntroError(body, error, load);
            } finally {
                jableFilmIntroState.loading = false;
            }
        };
        if (typeof IntersectionObserver !== 'function') {
            load();
            return;
        }
        intersectionObserver = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) load();
        }, { rootMargin: '300px 0px' });
        intersectionObserver.observe(card);
    }

    function ensureJableFilmIntroCard() {
        if (jableFilmIntroState.installed) return true;
        if (document.getElementById('mve-jable-film-intro')) {
            jableFilmIntroState.installed = true;
            return true;
        }
        const slug = jableDetailSlug();
        if (!slug) return false;
        const tagsSection = findJableTagsSection();
        if (!tagsSection) return false;

        const card = document.createElement('section');
        card.id = 'mve-jable-film-intro';
        card.className = 'mve-jable-film-intro';
        const title = document.createElement('h5');
        title.className = 'mve-jable-film-intro-title';
        title.textContent = '影片介绍';
        const body = document.createElement('div');
        body.className = 'mve-jable-film-intro-body';
        body.textContent = '滚动到此处时自动加载影片介绍…';
        card.append(title, body);
        placeJableFilmIntroCard(card, tagsSection);
        startJableFilmIntroLazyLoad(card, body, slug);
        jableFilmIntroState.installed = true;
        return true;
    }

    function initJableFilmIntro() {
        if (!jableDetailSlug()) return;
        initFilmIntroStyles();
        injectStyleOnce('mve-jable-film-intro-style',
            '.mve-jable-film-intro{margin:24px 0;padding:16px;border:1px solid rgba(255,255,255,.12);' +
            'border-radius:8px;background:rgba(18,18,18,.72);color:#d6d6d6;line-height:1.7;}' +
            '.mve-jable-film-intro-title{margin:0 0 14px;color:#f2f2f2;font-size:18px;font-weight:600;}' +
            '.mve-jable-film-intro-body{min-height:28px;}' +
            '.mve-jable-film-intro-error{color:#f0a0a0;margin-bottom:10px;}' +
            '.mve-jable-film-intro-retry{padding:6px 12px;border:1px solid #e05252;border-radius:4px;' +
            'background:transparent;color:#f08080;cursor:pointer;}');
        if (ensureJableFilmIntroCard()) return;
        const observer = new MutationObserver(() => {
            if (ensureJableFilmIntroCard()) observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        jableFilmIntroState.observer = observer;
        setTimeout(() => observer.disconnect(), 15000);
    }

    /* ================================================================
     * 模块九 ui-titles：列表页标题完整显示（Jable / MissAV）
     * Jable 卡片标题 h6.title、MissAV 卡片标题 .my-2.truncate 都用
     * 单行省略截断，长标题只能看到一半。放开换行即可全量展示：
     * 两站列表容器分别是 flex-wrap / grid，同一排各列默认 stretch
     * 自动等高——「标题全显示 + 每行高度一致」由布局天然保证。
     * （桌面若装有 MissAV Plus，其「完整标题」设置已做同样的事，
     *  本样式与其方向一致，叠加无副作用；手机端没有 Plus 时生效）
     * ================================================================ */

    /** 注入一次性样式（幂等：已注入过直接返回） */
    function injectStyleOnce(id, css) {
        if (document.getElementById(id)) return;
        const style = document.createElement('style');
        style.id = id;
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
    }

    /**
     * 首页「最新更新」是 Owl 轮播，每个轮播项竖排两张卡；标题放开换行后，
     * 第一张卡标题多占的行数会把同列第二张卡往下推，导致各列第二排图片错位。
     * 只统一每个轮播项第一张卡的标题高度；第二张卡标题和普通 flex 列表
     * 不需要补偿，强制 min-height 反而会让短标题下方出现多余空白。
     */
    let jableHeightTimer = 0;
    function scheduleJableTitleHeights() {
        clearTimeout(jableHeightTimer);
        jableHeightTimer = setTimeout(normalizeJableTitleHeights, 120);
    }

    function normalizeJableTitleHeights() {
        const titles = [...document.querySelectorAll('h6.title')].filter(
            (t) => t.closest('.video-img-box')
        );
        // 同时清除旧版本写在普通列表和轮播第二张卡上的值，避免升级后残留空白。
        titles.forEach((t) => t.style.removeProperty('min-height'));
        const groups = new Map();
        titles.forEach((t) => {
            if (!t.getClientRects().length) return;
            const box = t.closest('.video-img-box');
            const item = t.closest('.owl-item');
            const stage = t.closest('.owl-stage');
            if (!item || !stage) return;
            const cards = [...item.querySelectorAll('.video-img-box')];
            // 只有竖排多卡轮播的第一张卡会影响下一张封面的纵向位置。
            if (cards.length < 2 || cards[0] !== box) return;
            if (!groups.has(stage)) groups.set(stage, []);
            groups.get(stage).push(t);
        });
        if (!groups.size) return;
        void document.body.offsetHeight; // 强制同步布局，确保量到自然换行高度
        groups.forEach((list) => {
            const max = Math.max(...list.map((t) => Math.ceil(t.getBoundingClientRect().height)));
            if (!isFinite(max) || max <= 0) return;
            list.forEach((t) => t.style.setProperty('min-height', max + 'px', 'important'));
        });
    }

    function initJableUi() {
        injectStyleOnce('mve-jable-full-title',
            'h6.title{white-space:normal !important;overflow:visible !important;' +
            'text-overflow:clip !important;overflow-wrap:break-word;}');
        scheduleJableTitleHeights();
        initJableFilmIntro();
    }

    /* ================================================================
     * 模块十 123AV 详情增强：影片介绍 Tab + 演员中文名
     * 影片介绍与 MissAV 同款：取数复用模块八（netflav → 7mmtv），
     * 只在详情页的「详情」区块旁插入一枚 Tab，点击才发请求。
     * 演员名按「缓存 → GetAV 免费反查 → 大模型（填了 Key）」翻译，
     * 制作商、类别与标签保持站点原文。
     * ================================================================ */

    const film123avState = { installed: false, active: false, loading: false, observer: null };

    /** 详情页番号：/<语言>/v/<slug>，与标题链共用 baseCodeFromSlug 剥离版本后缀 */
    function film123avSlug() {
        if (!is123avCnPage()) return '';
        const match = location.pathname.match(/^\/[a-z-]+\/v\/([^/]+)\/?$/i);
        const slug = match ? baseCodeFromSlug(decodeURIComponent(match[1]).toLowerCase()) : '';
        return slug && /\d/.test(slug) ? slug : '';
    }

    function initFilm123avStyles() {
        initFilmIntroStyles(); // 正文/图片/来源样式与 MissAV 共用
        injectStyleOnce('mve-123av-film-tab',
            '.mve-123av-tabbar{display:flex;gap:6px;margin:0 0 12px;border-bottom:1px solid rgba(255,255,255,.12);}' +
            '.mve-123av-tabbar button{' +
            'appearance:none;background:transparent;border:0;border-bottom:2px solid transparent;' +
            'padding:6px 12px;font-size:14px;font-weight:600;cursor:pointer;' +
            'color:rgba(244,244,246,.6);transition:color .15s,border-color .15s;}' +
            '.mve-123av-tabbar button:hover{color:#fff;}' +
            '.mve-123av-tabbar button[aria-selected="true"]{color:#f87171;border-bottom-color:#f87171;}' +
            '.mve-123av-film-panel{padding:12px 0;}');
    }

    function activateFilm123avTab(active) {
        film123avState.active = active;
        const bar = document.querySelector('.mve-123av-tabbar');
        const panel = document.getElementById('mve-123av-film-panel');
        const info = document.querySelector('.watch__info');
        const desc = document.querySelector('.watch__desc');
        if (!bar || !panel || (!info && !desc)) return;
        bar.querySelectorAll('button').forEach((b) => {
            b.setAttribute('aria-selected', String(active ? b.dataset.mveTab === 'film' : b.dataset.mveTab === 'detail'));
        });
        panel.hidden = !active;
        panel.style.setProperty('display', active ? 'block' : 'none', 'important');
        // 简介正文与信息列表都属于「详情」Tab，切到介绍时必须一起隐藏
        [desc, info].filter(Boolean).forEach((node) => {
            node.hidden = active;
            node.style.setProperty('display', active ? 'none' : '', 'important');
        });
        if (!active) return;
        const slug = film123avSlug();
        if (!slug) return;
        // 已缓存直接渲染，避免重复点击重复请求
        if (filmIntroState.cache[slug]) {
            renderFilmIntro(panel, filmIntroState.cache[slug]);
            return;
        }
        if (film123avState.loading) return;
        film123avState.loading = true;
        panel.textContent = '正在读取影片介绍…';
        loadFilmIntro(slug).then((data) => renderFilmIntro(panel, data)).catch((e) => {
            panel.textContent = '影片介绍读取失败：' + errorText(e);
        }).finally(() => { film123avState.loading = false; });
    }

    function ensureFilm123avTab() {
        // 首页/详情重渲染可能替换整个 body，旧 installed 标记不能代表当前 DOM 仍有 Tab。
        if (film123avState.installed && document.querySelector('.mve-123av-tabbar')) return true;
        film123avState.installed = false;
        if (!film123avSlug()) return false;
        const info = document.querySelector('.watch__info');
        const head = document.querySelector('h2.watch__bhead');
        const block = info && info.closest('.watch__block');
        if (!info || !head || !block || document.querySelector('.mve-123av-tabbar')) return false;

        const bar = document.createElement('div');
        bar.className = 'mve-123av-tabbar';
        bar.setAttribute('role', 'tablist');
        const detailTab = document.createElement('button');
        detailTab.type = 'button';
        detailTab.dataset.mveTab = 'detail';
        detailTab.setAttribute('role', 'tab');
        detailTab.setAttribute('aria-selected', 'true');
        detailTab.textContent = head.textContent.trim() || '详情';
        const filmTab = document.createElement('button');
        filmTab.type = 'button';
        filmTab.dataset.mveTab = 'film';
        filmTab.setAttribute('role', 'tab');
        filmTab.setAttribute('aria-selected', 'false');
        filmTab.textContent = '影片介绍';
        detailTab.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); activateFilm123avTab(false); });
        filmTab.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); activateFilm123avTab(true); });
        bar.appendChild(detailTab);
        bar.appendChild(filmTab);

        const panel = document.createElement('div');
        panel.id = 'mve-123av-film-panel';
        panel.className = 'mve-film-intro-panel mve-123av-film-panel';
        panel.hidden = true;
        panel.style.setProperty('display', 'none', 'important');

        head.replaceWith(bar);
        info.insertAdjacentElement('afterend', panel);
        film123avState.active = false;
        film123avState.installed = true;
        return true;
    }

    function initFilm123avTab() {
        if (!film123avSlug()) return;
        initFilm123avStyles();
        if (ensureFilm123avTab()) return;
        const observer = new MutationObserver(() => {
            if (ensureFilm123avTab()) observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => observer.disconnect(), 15000);
    }

    /* ---------------- 123AV 演员中文名（制作商保持原文） ----------------
     * 详情页优先从 GetAV 同番号影片页取得演员顺序，再逐位核对演员页性别与中文名；
     * 只有女演员数量与当前详情 chip 数量一致才按顺序映射，避免男优混入造成错配。
     * 其他演员页面及详情兜底仍走「123AV 日文原名 → GetAV 精确匹配 id → 中文名」。
     * 反查失败且填了 Key 时才交给大模型；无 Key / 无命中均保留原名。
     */
    const NAME_CACHE_KEY = 'nameCache';
    const NAME_MISS_TTL = 7 * 24 * 3600 * 1000;
    // v3：修复「艺名(本名)」混合格式日文页译错（如 nao-suzu-mitake），旧版缓存须重验。
    const NAME_HIT_VERSION = 3;
    /** 少数日文页只有「艺名(本名)」混合串、免费源查不到时的人工确认译名，按 slug 精确兜底。 */
    const NAME_OVERRIDES = { 'nao-suzu-mitake': '美竹铃' };
    // 旧版可能把网络异常误记为未命中；升级策略，让 dev.15 及更早失败记录自动重试。
    const NAME_MISS_VERSION = 6;
    let nameCache = {};
    try {
        const nameRaw = hasGM ? GM_getValue(NAME_CACHE_KEY, null) : localStorage.getItem('mve-namecache');
        nameCache = nameRaw ? JSON.parse(nameRaw) : {};
    } catch { nameCache = {}; }

    function saveNameCache() {
        try {
            const raw = JSON.stringify(nameCache);
            if (hasGM) GM_setValue(NAME_CACHE_KEY, raw);
            else localStorage.setItem('mve-namecache', raw);
        } catch (e) { log('译名缓存保存失败', e); }
    }

    /** 罗马音 slug → 搜索词：hikaru-miyanishi → "hikaru miyanishi" */
    function nameSearchTerm(slug) {
        return String(slug || '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    }

    /** 从 GetAV 搜索结果 HTML 里按出现次数取最可能的演员中文名（必须是汉字）。 */
    function parseGetavName(html) {
        if (!html) return null;
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const counts = new Map();
        doc.querySelectorAll('a[href]').forEach((a) => {
            if (!/\/zh\/stars\//i.test(a.getAttribute('href') || '')) return;
            const text = (a.textContent || '').trim().replace(/\s+/g, ' ');
            if (!text || text.length > 40 || !HAN_RE.test(text)) return;
            counts.set(text, (counts.get(text) || 0) + 1);
        });
        const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
        return ranked.length ? ranked[0][0] : null;
    }

    async function fetchGetavName(slug) {
        const term = nameSearchTerm(slug);
        if (!term) return null;
        const url = 'https://getav.net/zh/search?q=' + encodeURIComponent(term);
        const res = await httpGet(url);
        if (res.status === 404) return null;
        // 只有 404 或正常页面的无匹配才是确定未命中；403/429/5xx 与网络异常必须留给重试。
        if (res.status < 200 || res.status >= 300) throw new Error('GetAV 搜索 HTTP ' + res.status);
        return parseGetavName(res.text);
    }

    /** 123AV 自己的日文页优先走原生同源 fetch：Alook 的 GM 同源请求可能失败，GetAV 跨站仍走 GM。 */
    async function httpGet123avPage(url) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        let timer = null;
        try {
            const options = { credentials: 'include' };
            if (controller) options.signal = controller.signal;
            // 原生 fetch 挂起会占住有限并发池；超时后回退 GM，不让后续演员无限排队。
            const timeout = new Promise((resolve, reject) => {
                timer = setTimeout(() => {
                    if (controller) controller.abort();
                    reject(new Error('123AV 原生同源读取超时'));
                }, 12000);
            });
            const res = await Promise.race([fetch(url, options), timeout]);
            return { status: res.status, text: await res.text() };
        } catch (e) {
            log('123AV 原生同源读取失败，回退 GM ' + url, e);
            return httpGet(url);
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /** 填了 Key 才走：把未命中的演员原名批量译成简体中文。 */
    async function translateNamesBatch(names) {
        if (!names.length || !config.apiKey) return [];
        const messages = [
            {
                role: 'system',
                content: '你是日本成人影片资料翻译专家。把用户给出的演员名数组逐条翻译成简体中文。' +
                    '规则：1) 有通行中文译名用通行译名（如 Hikaru Miyanishi→宫西光、Machi Ikuno→幾野真知）；' +
                    '2) 没有通行译名时按日文读音自然音译，罗马音须还原为对应汉字；' +
                    '3) 严格返回 JSON：{"translations": ["...", ...]}，顺序和数量与输入完全一致。',
            },
            { role: 'user', content: JSON.stringify(names) },
        ];
        let text;
        try {
            text = await chatCompletion(messages, true);
        } catch (e) {
            if (e.status === 400) text = await chatCompletion(messages, false, false);
            else throw e;
        }
        const data = JSON.parse(text);
        const content = data.choices[0].message.content;
        let arr;
        try {
            arr = JSON.parse(content).translations;
        } catch {
            const m = content.match(/\[[\s\S]*\]/);
            arr = m ? JSON.parse(m[0]) : null;
        }
        if (!Array.isArray(arr) || arr.length !== names.length) throw new Error('译名结果格式异常');
        return arr;
    }

    // 同一影片的重复补跑共享请求；不同影片使用不同键，旧详情卡住时新详情可独立查询。
    const detailNamesInFlight = new Map();
    function fetchGetavDetailActressesShared(slugs) {
        const key = (film123avSlug() || '') + '|' + [...new Set(slugs.filter(Boolean))].join(',');
        const existing = detailNamesInFlight.get(key);
        if (existing) return existing;
        const request = fetchGetavDetailActresses(slugs);
        detailNamesInFlight.set(key, request);
        const clear = () => {
            if (detailNamesInFlight.get(key) === request) detailNamesInFlight.delete(key);
        };
        request.then(clear, clear);
        return request;
    }

    async function enhance123avNames() {
        if (!is123avCnPage() || !document.querySelector('h1.watch__title')) return;
        // 只处理演员 chip；制作商、类别与标签始终保持站点原文。
        const chips = [...document.querySelectorAll('.watch__info-row dd.chips a.chip[href]')].filter((chip) => {
            const href = chip.getAttribute('href') || '';
            return /\/(?:actresses?|actors?|stars?)\//i.test(href);
        });
        if (!chips.length) return;

        // 每次调用独立处理当前快照，不再用全局锁挡住跨页导航后的缓存读取和新查询。
        const resolveChips = async (currentChips) => {
            const todo = [];
            currentChips.forEach((chip) => {
                if (chip.isConnected === false) return;
                const href = chip.getAttribute('href') || '';
                const slug = (href.split('/').filter(Boolean).pop() || '').toLowerCase();
                // 首次记录原名，后续重跑不能把译文当原名覆盖 title。
                const original = chip.dataset.mveOriginal || (chip.textContent || '').trim();
                if (original) chip.dataset.mveOriginal = original;
                if (!slug || !original) return;
                const key = 'actor:' + slug;
                const hit = nameCache[key];
                if (hit && hit.zh && hit.hitVersion === NAME_HIT_VERSION) {
                    chip.textContent = hit.zh;
                    restoreTranslatedFont(chip);
                    chip.title = original;
                    return;
                }
                if (hit && hit.miss && hit.missVersion === NAME_MISS_VERSION && Date.now() - hit.miss < NAME_MISS_TTL) return;
                todo.push({ chip, slug, original, key });
            });
            if (!todo.length) return;
            try {
                const llmTodo = [];
                const retryTodo = [];
                // 同一次详情批处理只取一回 GetAV 影片页；数量或顺序无法可靠对应时逐项回退精确链。
                const detailNames = await fetchGetavDetailActressesShared(todo.map((t) => t.slug));
                // 每个名字查到就立即写回；单项失败不影响同页其他演员。
                await Promise.all(todo.map(async (t) => {
                    let zh = null;
                    try {
                        zh = detailNames.get(t.slug) || await fetchFollowedNameShared(t.slug);
                    } catch (e) {
                        log('123AV 详情单个演员查询失败，稍后重试 ' + t.slug, e);
                        retryTodo.push(t);
                        return;
                    }
                    if (zh && zh !== t.original) {
                        if (t.chip.isConnected !== false) {
                            t.chip.textContent = zh;
                            restoreTranslatedFont(t.chip);
                            t.chip.title = t.original;
                        }
                        nameCache[t.key] = { zh, hitVersion: NAME_HIT_VERSION };
                        saveNameCache();
                    } else if (t.chip.isConnected !== false) {
                        llmTodo.push(t);
                    }
                }));
                let missTodo = llmTodo;
                if (llmTodo.length && config.apiKey) {
                    try {
                        const zhArr = await translateNamesBatch(llmTodo.map((t) => nameSearchTerm(t.slug)));
                        let llmChanged = false;
                        llmTodo.forEach((t, i) => {
                            const zh = (zhArr[i] || '').trim();
                            if (!zh || zh === t.original) return;
                            if (t.chip.isConnected !== false) {
                                t.chip.textContent = zh;
                                restoreTranslatedFont(t.chip);
                                t.chip.title = t.original;
                            }
                            nameCache[t.key] = { zh, src: 'llm', hitVersion: NAME_HIT_VERSION };
                            llmChanged = true;
                        });
                        if (llmChanged) saveNameCache();
                    } catch (e) {
                        log('123AV 详情演员大模型兜底失败', e);
                        retryTodo.push(...llmTodo);
                        missTodo = [];
                    }
                }
                // 明确查不到（且没走大模型）的名字记负缓存，网络异常绝不写入。
                const missNow = Date.now();
                let missChanged = false;
                missTodo.forEach((t) => {
                    if (config.apiKey && nameCache[t.key] && nameCache[t.key].zh) return;
                    if (nameCache[t.key] && nameCache[t.key].miss && nameCache[t.key].missVersion === NAME_MISS_VERSION && missNow - nameCache[t.key].miss < NAME_MISS_TTL) return;
                    nameCache[t.key] = { miss: missNow, missVersion: NAME_MISS_VERSION };
                    missChanged = true;
                });
                if (missChanged) saveNameCache();
                const retryChips = [];
                retryTodo.forEach((t) => {
                    if (t.chip.isConnected !== false && shouldRetry123avName(t.chip)) retryChips.push(t.chip);
                });
                lastError = null;
                if (retryChips.length) await resolveChips(retryChips);
            } catch (e) {
                log('123AV 译名增强失败', e);
            }
        };
        await resolveChips(chips);
    }

    /* ---------------- 123AV「我的女演员」列表译名 ----------------
     * /<lang>/me/actresses 的卡片名是罗马音（a.acard > span.acard__name）。
     * 按 123AV /ja/actresses/<slug> 的日文原名，到 GetAV /ja/search 精确匹配
     * 演员 id，再从 /zh/stars/<id> 取中文名——比直接按罗马音模糊搜索准确，
     * 避免「nagi hikaru」误命中片假名含 hikaru 的其他演员。
     * 与详情页共用 nameCache 的 actor:<slug> 键。
     */
    function jaNameVariants(name) {
        const base = String(name || '').normalize('NFKC').trim();
        if (!base) return [];
        const hiragana = base.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
        return [...new Set([base, hiragana])];
    }

    function parse123avJaName(html) {
        if (!html) return '';
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const h = doc.querySelector('h1.ahero__name') || doc.querySelector('h1');
        const text = h ? (h.textContent || '').trim() : '';
        if (!text) return '';
        // 123AV 部分日文页 h1 为「艺名(本名)」混合串，如 Nao(美竹ｽｽﾞ)。
        // 括号内才是可用于精确匹配的日文原名，括号外是拉丁艺名/别名；
        // 仅当括号内确实含假名/汉字时才取，纯拉丁别名页保留原文。
        const m = text.match(/[（(]\s*([^（）()]+?)\s*[）)]\s*$/);
        if (m && m[1] && m[1] !== text && /[\u3040-\u30ff\uff61-\uff9f\u3400-\u9fff]/.test(m[1])) return m[1].trim();
        return text;
    }

    /** GetAV 日文搜索结果里按原名精确匹配，返回演员 id */
    function parseGetavJaStarId(html, variants) {
        if (!html || !variants.length) return '';
        const wanted = new Set(variants.map((v) => v.normalize('NFKC').trim()));
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const hits = [];
        doc.querySelectorAll('a[href*="/ja/stars/"]').forEach((a) => {
            const text = (a.textContent || '').trim().normalize('NFKC');
            if (!wanted.has(text)) return;
            const m = (a.getAttribute('href') || '').match(/\/ja\/stars\/(\d+)/);
            if (m) hits.push(m[1]);
        });
        return hits[0] || '';
    }

    /** GetAV 中文演员页 h1 形如「凪光女优」；性别用于详情混合演员列表的严格过滤。 */
    function parseGetavZhStar(html) {
        if (!html) return { name: '', female: false };
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const h = doc.querySelector('h1');
        const raw = h ? (h.textContent || '').trim() : '';
        const name = raw.replace(/(女优|女優|男优|男優)\s*$/, '').trim();
        return {
            name: name && HAN_RE.test(name) ? name : '',
            female: /(女优|女優)\s*$/.test(raw),
        };
    }

    function parseGetavZhStarName(html) {
        return parseGetavZhStar(html).name;
    }

    /** 影片页可能重复输出同一演员链接；按 id 去重并保持站点原始顺序。 */
    function parseGetavVideoStars(html) {
        if (!html) return [];
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const seen = new Set();
        const stars = [];
        doc.querySelectorAll('a[href*="/zh/stars/"]').forEach((a) => {
            const match = (a.getAttribute('href') || '').match(/\/zh\/stars\/(\d+)/i);
            if (!match || seen.has(match[1])) return;
            seen.add(match[1]);
            stars.push({ id: match[1] });
        });
        return stars;
    }

    /** 详情演员优先只走 Alook 已确认可用的 GetAV 通道，避免依赖 123AV 同源请求。 */
    async function fetchGetavDetailActresses(slugs) {
        const mapped = new Map();
        const expected = [...new Set(slugs.filter(Boolean))];
        const code = film123avSlug();
        if (!code || !expected.length) return mapped;
        try {
            const res = await httpGet('https://getav.net/zh/videos/' + encodeURIComponent(code));
            if (res.status < 200 || res.status >= 300) return mapped;
            const stars = parseGetavVideoStars(res.text);
            const profiles = await mapWithLimit(stars, 3, async (star) => {
                try {
                    const profileRes = await httpGet('https://getav.net/zh/stars/' + star.id);
                    if (profileRes.status < 200 || profileRes.status >= 300) return null;
                    const profile = parseGetavZhStar(profileRes.text);
                    return profile.name && profile.female ? profile : null;
                } catch (e) {
                    log('GetAV 详情演员资料读取失败 ' + star.id, e);
                    return null;
                }
            });
            const actresses = profiles.filter(Boolean);
            // 数量不一致时宁可保留原名，也不能把男优或相邻演员错配到当前 chip。
            if (actresses.length !== expected.length) return mapped;
            actresses.forEach((profile, i) => mapped.set(expected[i], profile.name));
        } catch (e) {
            log('GetAV 详情演员列表读取失败 ' + code, e);
        }
        return mapped;
    }

    /* ---------------- JavDB 演员映射表：jp 日文原名优先的免费译名源 ----------------
     * 数据源 li-peifeng/Jav-Actors-Mapping（AVdb 维护，CI 保证 jp/zh_cn 全表唯一）
     * 按 jp 日文原名字段精确匹配；keyword 是人工别名，作为同表内的补充精确匹配，
     * 且不按出现次数猜测，避免旧版罗马音频次缓存把 Kaede Fua 错配成冬月枫。
     * 索引精简后约 340KB，懒加载一次并缓存 7 天；任何失败静默降级到 GetAV 链。
     */
    const JAVDB_MAPPING_URL = 'https://cdn.jsdelivr.net/gh/li-peifeng/Jav-Actors-Mapping@main/actor-mapping.xml';
    const JAVDB_INDEX_CACHE_KEY = 'javdbNameIndex';
    const JAVDB_INDEX_TTL = 7 * 24 * 3600 * 1000;
    let javdbIndexPromise = null;

    /** 反转义 XML 属性；个别别名含 & 等字符 */
    function decodeXmlAttr(s) {
        return String(s || '')
            .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
    }

    /** 统一 key：NFKC + 片假名转平假名 + 去空白 + 小写，抹平半角与假名写法差异 */
    function javdbKey(name) {
        return String(name || '').normalize('NFKC').trim()
            .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
            .replace(/\s+/g, '').toLowerCase();
    }

    /** zh_cn 必须是简体中文名（含汉字）。上游映射表偶有脏数据把罗马音填进 zh_cn，
     *  如 <a zh_cn="Yuri Momose" jp="桃瀬ゆり" .../>；若照单全收，jp 命中后会直接
     *  返回罗马音并截胡本可拿到正确中文名的 GetAV 精确链。这类值直接丢弃。 */
    function isChineseName(zh) {
        return /[\u3400-\u9fff]/.test(String(zh || ''));
    }

    /** 从 actor-mapping.xml 建 { jp, alias } 两表；jp 为主，alias 仅作人工别名补充。
     *  映射表由 CI 固定为单行自闭合 <a ... />，用正则解析不依赖 XML DOM，便于测试。 */
    function parseJavdbMapping(xml) {
        if (!xml) return null;
        const jp = Object.create(null);
        const alias = Object.create(null);
        const conflict = Object.create(null);
        const tagRe = /<a\s([^>]*?)\/>/g;
        let m;
        while ((m = tagRe.exec(xml))) {
            const attrs = m[1];
            const get = (k) => {
                const a = attrs.match(new RegExp('\\b' + k + '="([^"]*)"'));
                return a ? decodeXmlAttr(a[1]) : '';
            };
            const zh = get('zh_cn');
            const ja = get('jp');
            if (!zh || !ja) continue;
            // zh_cn 必须是中文名；罗马音等脏值不入索引，避免命中后截胡 GetAV 精确链
            if (!isChineseName(zh)) continue;
            // jp 字段全表唯一，直接写；分词别名可能被多条记录共用，冲突时弃用避免歧义
            const jpKey = javdbKey(ja);
            if (jpKey) jp[jpKey] = zh;
            get('keyword').split(',').forEach((k) => {
                const key = javdbKey(k);
                if (!key || conflict[key]) return;
                if (!alias[key]) alias[key] = zh;
                else if (alias[key] !== zh) { delete alias[key]; conflict[key] = 1; }
            });
        }
        return Object.keys(jp).length ? { jp, alias, at: Date.now() } : null;
    }

    function readJavdbIndex() {
        try {
            const raw = hasGM ? GM_getValue(JAVDB_INDEX_CACHE_KEY, null) : localStorage.getItem('mve-javdbindex');
            if (!raw) return null;
            const data = JSON.parse(raw);
            return data && data.jp && data.alias ? data : null;
        } catch (e) { log('JavDB 索引读取失败', e); return null; }
    }

    function writeJavdbIndex(data) {
        try {
            const raw = JSON.stringify(data);
            if (hasGM) GM_setValue(JAVDB_INDEX_CACHE_KEY, raw);
            else localStorage.setItem('mve-javdbindex', raw);
        } catch (e) { log('JavDB 索引缓存写入失败', e); }
    }

    /** 懒加载：并发只拉一次；成功写缓存，失败用旧缓存兜底，再失败返回空索引 */
    function loadJavdbIndex() {
        if (javdbIndexPromise) return javdbIndexPromise;
        javdbIndexPromise = (async () => {
            const cached = readJavdbIndex();
            if (cached && Date.now() - cached.at < JAVDB_INDEX_TTL) return cached;
            try {
                const res = await httpGet(JAVDB_MAPPING_URL);
                if (res.status < 200 || res.status >= 300) throw new Error('JavDB 映射表 HTTP ' + res.status);
                const data = parseJavdbMapping(res.text);
                if (data) writeJavdbIndex(data);
                return data || cached || { jp: {}, alias: {}, at: 0 };
            } catch (e) {
                log('JavDB 映射表加载失败，用缓存或跳过 ' + e.message, e);
                return cached || { jp: {}, alias: {}, at: 0 };
            }
        })();
        return javdbIndexPromise;
    }

    /** 按 jp 日文原名精确匹配优先；未命中再用人工别名 keyword 精确匹配。
     *  返回前校验是中文名——旧缓存里可能残留上游罗马音脏值，同样要拦截。 */
    async function lookupJavdbNameFromMapping(ja) {
        if (!ja) return null;
        const idx = await loadJavdbIndex();
        const keys = [...new Set([ja, ...jaNameVariants(ja)])].map(javdbKey).filter(Boolean);
        for (const k of keys) if (idx.jp[k] && isChineseName(idx.jp[k])) return idx.jp[k];
        for (const k of keys) if (idx.alias[k] && isChineseName(idx.alias[k])) return idx.alias[k];
        return null;
    }

    async function fetchFollowedName(slug, lookupJavdbName = lookupJavdbNameFromMapping) {
        // 人工确认译名优先：日文页格式特殊、免费源查不到的少数演员，避免落到罗马音频次猜测。
        const manual = NAME_OVERRIDES[slug];
        if (manual) return manual;
        let ja = '';
        let firstError = null;
        const rememberError = (e) => { if (!firstError) firstError = e; };
        try {
            const res = await httpGet123avPage('https://123av.com/ja/actresses/' + encodeURIComponent(slug));
            if (res.status >= 200 && res.status < 300) ja = parse123avJaName(res.text);
            else if (res.status !== 404) rememberError(new Error('123AV 日文演员页 HTTP ' + res.status));
        } catch (e) {
            log('123AV 日文演员页读取失败 ' + slug, e);
            rememberError(e);
        }
        if (ja) {
            // JavDB 映射表优先：jp 日文原名精确命中即返回，跳过后续 GetAV 反查。
            // 源失败只记录日志，不影响 GetAV 链路的负缓存语义。
            try {
                const javdbZh = await lookupJavdbName(ja);
                if (javdbZh) return javdbZh;
            } catch (e) {
                log('JavDB 日文名反查失败 ' + ja, e);
            }
            const variants = jaNameVariants(ja);
            // 假名表记站点间可能不同，逐个变体试；只在日文名精确命中时才取中文名
            for (const v of variants) {
                try {
                    const res = await httpGet('https://getav.net/ja/search?q=' + encodeURIComponent(v));
                    if (res.status < 200 || res.status >= 300) {
                        if (res.status !== 404) rememberError(new Error('GetAV 日文搜索 HTTP ' + res.status));
                        continue;
                    }
                    const id = parseGetavJaStarId(res.text, variants);
                    if (!id) continue;
                    const zhRes = await httpGet('https://getav.net/zh/stars/' + id);
                    if (zhRes.status < 200 || zhRes.status >= 300) {
                        if (zhRes.status !== 404) rememberError(new Error('GetAV 中文演员页 HTTP ' + zhRes.status));
                        continue;
                    }
                    const zh = parseGetavZhStarName(zhRes.text);
                    if (zh) return zh;
                } catch (e) {
                    log('GetAV 日文名反查失败 ' + v, e);
                    rememberError(e);
                }
            }
        }
        // 没取到日文原名时退回罗马音频次法；所有来源都未命中但有异常时，抛出异常而不是误记负缓存。
        try {
            const fallback = await fetchGetavName(slug);
            if (fallback) return fallback;
        } catch (e) {
            log('GetAV 罗马音反查失败 ' + slug, e);
            rememberError(e);
        }
        if (firstError) throw firstError;
        return null;
    }

    // 同一个演员的并发补跑共享一个 Promise；不同演员仍各自按页面批次限 3 并发。
    const followedNameInFlight = new Map();
    function fetchFollowedNameShared(slug) {
        const existing = followedNameInFlight.get(slug);
        if (existing) return existing;
        const request = fetchFollowedName(slug);
        followedNameInFlight.set(slug, request);
        const clear = () => {
            if (followedNameInFlight.get(slug) === request) followedNameInFlight.delete(slug);
        };
        request.then(clear, clear);
        return request;
    }

    const nameRetryCounts = new WeakMap();
    /** 同一节点首轮失败后最多再试两轮；持久故障不刷屏，刷新或 DOM 重建后仍可重试。 */
    function shouldRetry123avName(node) {
        const count = (nameRetryCounts.get(node) || 0) + 1;
        nameRetryCounts.set(node, count);
        return count < 3;
    }

    /** 把一组演员名节点换成中文：节点本身可是 <a> 或卡片内的 <span>，链接从最近 <a[href]> 取。 */
    async function translate123avNameLinks(nodes) {
        // 每个页面快照独立执行；缓存读取不允许排在其他页面的网络请求之后。
        const processNodes = async (currentNodes) => {
            const todo = [];
            currentNodes.forEach((node) => {
                if (!node || node.isConnected === false) return;
                const link = node.closest('a[href]');
                const href = (link && link.getAttribute('href')) || '';
                // 演员专页 h1 没有父链接，slug 从 URL 注入到 dataset.mveSlug；其余节点仍从 href 取。
                const slug = (node.dataset.mveSlug || (href.split('/').filter(Boolean).pop()) || '').toLowerCase();
                const original = node.dataset.mveOriginal || (node.textContent || '').trim();
                if (!slug || !original) return;
                node.dataset.mveOriginal = original;
                const key = 'actor:' + slug;
                const hit = nameCache[key];
                if (hit && hit.zh && hit.hitVersion === NAME_HIT_VERSION) {
                    node.textContent = hit.zh;
                    restoreTranslatedFont(node);
                    node.title = original;
                    return;
                }
                if (hit && hit.miss && hit.missVersion === NAME_MISS_VERSION && Date.now() - hit.miss < NAME_MISS_TTL) return;
                todo.push({ node, slug, original, key });
            });
            if (!todo.length) return;
            try {
                const llmTodo = [];
                const retryTodo = [];
                // 每个页面批次限 3 并发；旧页的慢请求不再占用新页的整批等待。
                await mapWithLimit(todo, 3, async (t) => {
                    let zh = null;
                    try {
                        zh = await fetchFollowedNameShared(t.slug);
                    } catch (e) {
                        log('123AV 单个演员查询失败，稍后重试 ' + t.slug, e);
                        retryTodo.push(t);
                        return null;
                    }
                    if (zh && zh !== t.original) {
                        if (t.node.isConnected !== false) {
                            t.node.textContent = zh;
                            restoreTranslatedFont(t.node);
                            t.node.title = t.original;
                        }
                        nameCache[t.key] = { zh, hitVersion: NAME_HIT_VERSION };
                        saveNameCache();
                    } else if (t.node.isConnected !== false) {
                        llmTodo.push(t);
                    }
                    return zh || null;
                });
                let missTodo = llmTodo;
                if (llmTodo.length && config.apiKey) {
                    try {
                        const zhArr = await translateNamesBatch(llmTodo.map((t) => t.original));
                        let llmChanged = false;
                        llmTodo.forEach((t, i) => {
                            const zh = (zhArr[i] || '').trim();
                            if (!zh || zh === t.original) return;
                            if (t.node.isConnected !== false) {
                                t.node.textContent = zh;
                                restoreTranslatedFont(t.node);
                                t.node.title = t.original;
                            }
                            nameCache[t.key] = { zh, src: 'llm', hitVersion: NAME_HIT_VERSION };
                            llmChanged = true;
                        });
                        if (llmChanged) saveNameCache();
                    } catch (e) {
                        log('123AV 演员大模型兜底失败', e);
                        retryTodo.push(...llmTodo);
                        missTodo = [];
                    }
                }
                const missNow = Date.now();
                let missChanged = false;
                // 只有完整查询后明确无结果的节点才进入负缓存；网络与大模型异常不在此处。
                missTodo.forEach((t) => {
                    if (config.apiKey && nameCache[t.key] && nameCache[t.key].zh) return;
                    if (nameCache[t.key] && nameCache[t.key].miss && nameCache[t.key].missVersion === NAME_MISS_VERSION && missNow - nameCache[t.key].miss < NAME_MISS_TTL) return;
                    nameCache[t.key] = { miss: missNow, missVersion: NAME_MISS_VERSION };
                    missChanged = true;
                });
                if (missChanged) saveNameCache();
                const retryNodes = [];
                retryTodo.forEach((t) => {
                    if (t.node.isConnected !== false && shouldRetry123avName(t.node)) retryNodes.push(t.node);
                });
                lastError = null;
                if (retryNodes.length) await processNodes(retryNodes);
            } catch (e) {
                log('123AV 演员名译名失败', e);
            }
        };
        await processNodes(nodes);
    }

    async function enhance123avFollowedActresses() {
        if (!is123avCnPage() || !/\/me\/actresses\/?$/.test(location.pathname)) return;
        await translate123avNameLinks([...document.querySelectorAll('a.acard[href*="/actresses/"] .acard__name')]);
    }

    /** 所有 123AV 页面演员名的统一批处理入口：页脚导航 + 演员专页 h1 + 女演员目录卡片。
     *  三者合并为一次调用，让同页节点共享批次限流与相同演员请求去重。 */
    async function enhance123avFooterActresses() {
        if (!is123avCnPage()) return;
        const nodes = [...document.querySelectorAll('footer a[href*="/actresses/"]')];
        collect123avActressHero(nodes);
        collect123avDirectoryNames(nodes);
        await translate123avNameLinks(nodes);
    }

    /** 把演员专页 /<lang>/actresses/<slug> 的 h1.ahero__name 收进待译节点：无父链接，slug 从 URL 注入 dataset */
    function collect123avActressHero(nodes) {
        if (!is123avCnPage() || !/^\/cn\/actresses\/[^/]+\/?$/i.test(location.pathname)) return;
        const h1 = document.querySelector('h1.ahero__name');
        if (!h1) return;
        const slug = (location.pathname.split('/').filter(Boolean).pop() || '').toLowerCase();
        if (!slug) return;
        h1.dataset.mveSlug = slug;
        nodes.push(h1);
    }

    /** 演员专页标题译名入口：与页脚共用批处理，单独调用时也在演员专页范围内生效 */
    async function enhance123avActressHero() {
        if (!is123avCnPage()) return;
        const nodes = [];
        collect123avActressHero(nodes);
        await translate123avNameLinks(nodes);
    }

    /** 女演员目录 /<lang>/actresses：卡片名是 a.actress__name（罗马音），与「我的女演员」的 .acard__name 不同 */
    function collect123avDirectoryNames(nodes) {
        if (!is123avCnPage() || !/^\/cn\/actresses\/?$/i.test(location.pathname)) return;
        nodes.push(...document.querySelectorAll('a.actress__name[href*="/actresses/"]'));
    }

    /** 目录页增量刷新补跑入口：只处理目录卡片，与统一批处理共用同一把锁 */
    async function enhance123avActressDirectory() {
        if (!is123avCnPage()) return;
        const nodes = [];
        collect123avDirectoryNames(nodes);
        await translate123avNameLinks(nodes);
    }

    /** 目录筛选和任意分页都可能由 Alpine 局部刷新；观察器持续存活，并在 body 替换后仍有效。 */
    function watch123avDirectoryNames() {
        if (!is123avCnPage() || !/^\/[a-z]{2}\/actresses\/?$/.test(location.pathname)) return;
        let timer = null;
        const observer = new MutationObserver(() => {
            if (!is123avCnPage() || !/^\/cn\/actresses\/?$/i.test(location.pathname)) {
                observer.disconnect();
                if (timer) clearTimeout(timer);
                return;
            }
            if (!document.querySelector('a.actress__name[href*="/actresses/"]:not([data-mve-original])')) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                timer = null;
                safe('123av-directory-names', enhance123avActressDirectory);
            }, 150);
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
    }

    /** 收藏演员列表同样持续监听局部刷新，不再首轮触发后断开。 */
    function watch123avFollowedNames() {
        if (!is123avCnPage() || !/\/me\/actresses\/?$/.test(location.pathname)) return;
        let timer = null;
        const observer = new MutationObserver(() => {
            if (!is123avCnPage() || !/\/me\/actresses\/?$/.test(location.pathname)) {
                observer.disconnect();
                if (timer) clearTimeout(timer);
                return;
            }
            if (!document.querySelector('a.acard[href*="/actresses/"] .acard__name:not([data-mve-original])')) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                timer = null;
                safe('123av-followed-names', enhance123avFollowedActresses);
            }, 150);
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
    }

    /** 123AV 列表/轮播标题完整显示，并隐藏视频封面的收藏加号按钮。 */
    function apply123avTitleStyles() {
        if (!is123avCnPage()) return;
        injectStyleOnce('mve-123av-full-title',
            // 隐藏整个按钮而非只隐藏加号 SVG，避免封面右上角留下透明点击区；
            // 保留按钮节点及 Alpine toggle() 绑定，卡片链接与其他按钮不受影响。
            '.card__poster>button.card__save,.featured__poster>button.card__save{' +
            'display:none !important;}' +
            // GetAV 实测断点：手机 <=639px 为 13px，小平板 640~767px 为 16px，
            // >=768px 为 15px；三档行高都为 1.4，翻译前后保持相同样式。
            '.card__title,.featured__title,.vside__title{' +
            'font-size:15px !important;line-height:1.4 !important;}' +
            '@media (max-width:767px){.card__title,.featured__title,.vside__title{' +
            'font-size:16px !important;}}' +
            '@media (max-width:639px){.card__title,.featured__title,.vside__title{' +
            'font-size:13px !important;}}' +
            '.card__title,.featured__title,.card__link,.featured__link{' +
            'white-space:normal !important;overflow:visible !important;' +
            'text-overflow:clip !important;overflow-wrap:break-word;}' +
            '.vside__title{-webkit-line-clamp:unset !important;line-clamp:unset !important;' +
            'display:block !important;overflow:visible !important;white-space:normal !important;' +
            'overflow-wrap:break-word;}');
    }

    /* ---------------- 123AV「我的系列」：真实关注数据 + 我的女演员同款卡片 ---------------- */
    function is123avMySeriesPage() {
        if (!is123avCnPage() || !/^\/cn\/me\/following\/?$/i.test(location.pathname)) return false;
        return new URLSearchParams(location.search).get('type') === 'series';
    }

    /** 菜单由站点晚间重渲染时也会重建，因此每次恢复都按当前 DOM 补齐位置。 */
    function ensure123avMySeriesMenu() {
        if (!is123avCnPage()) return;
        document.querySelectorAll('a.usermenu__item[href*="/me/actresses"]').forEach((actressLink) => {
            const menu = actressLink.closest('.usermenu__menu');
            if (!menu || !menu.querySelector('a.usermenu__item[href*="/me/collection"]')) return;
            let link = menu.querySelector('a[data-mve-my-series="1"]');
            if (!link) {
                link = document.createElement('a');
                link.className = 'usermenu__item';
                link.dataset.mveMySeries = '1';
                link.href = '/cn/me/following?type=series';
                link.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
                    '<rect x="4" y="5" width="13" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"></rect>' +
                    '<path d="M8 5V4a2 2 0 012-2h8a2 2 0 012 2v13a2 2 0 01-2 2h-1M8 9h5M8 13h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"></path>' +
                    '</svg>我的系列';
            }
            // insertBefore 即使插入同一节点也会产生 childList 突变，位置正确时不要再碰 DOM。
            if (actressLink.previousElementSibling !== link) menu.insertBefore(link, actressLink);
        });
    }

    function filter123avMySeries(grid, query) {
        if (!grid) return;
        const wanted = String(query || '').trim().toLocaleLowerCase();
        let visible = 0;
        grid.querySelectorAll('.mve-series-card').forEach((card) => {
            const name = card.querySelector('.acard__name');
            const show = !wanted || (name && name.textContent.toLocaleLowerCase().includes(wanted));
            const display = show ? '' : 'none';
            // DOM 恢复观察器会重复调用筛选；只在状态变化时写入，避免 attributes 突变形成死循环。
            if (card.hidden === show) card.hidden = !show;
            if (card.style.display !== display) card.style.display = display;
            if (show) visible++;
        });
        let empty = grid.querySelector('.mve-series-empty');
        if (!wanted || visible) {
            if (empty) empty.remove();
            return;
        }
        if (!empty) {
            empty = document.createElement('div');
            empty.className = 'mve-series-empty';
            empty.textContent = '没有匹配的系列';
            grid.appendChild(empty);
        }
    }

    /** 只改现有节点的 class/结构，保留取消关注按钮及其 Alpine 事件和当前登录态。 */
    function enhance123avMySeries() {
        ensure123avMySeriesMenu();
        if (!is123avMySeriesPage()) return false;
        const wrap = document.querySelector('main.feed .wrap');
        const list = wrap && wrap.querySelector('.follow-list, .agrid[data-mve-series-grid]');
        if (!wrap || !list) return false;
        if (wrap.dataset.mveMySeries === '1') {
            const input = wrap.querySelector('[data-mve-series-search] input');
            filter123avMySeries(list, input ? input.value : '');
            return true;
        }

        injectStyleOnce('mve-123av-my-series',
            '.mve-series-card .acard__avatar{display:flex!important;align-items:center;justify-content:center;' +
            'background:linear-gradient(145deg,#334155,#172033)!important;}' +
            '.mve-series-card .acard__avatar svg{width:46%;height:46%;color:#cbd5e1;}' +
            '.mve-series-empty{grid-column:1/-1;padding:44px 0;text-align:center;color:rgba(255,255,255,.55);}'
        );

        const heading = wrap.querySelector('.pagehead__title');
        if (heading) heading.textContent = '我的系列';
        document.title = '我的系列 — 123AV';
        const rows = [...list.children].filter((el) => el.classList.contains('follow-row'));
        const count = wrap.querySelector('.pagehead__count');
        if (count && wrap.dataset.mveMySeries !== '1') {
            const match = count.textContent.match(/关注\s*([\d,]+)\s*个/);
            count.textContent = (match ? match[1] : String(rows.length)) + '个系列';
        }

        const form = wrap.querySelector('form.filters');
        if (form && !form.querySelector('[data-mve-series-search]')) {
            const typeSelect = [...form.querySelectorAll('.sel')].find((el) => el.querySelector('input[name="type"]'));
            const typeInput = form.querySelector('input[name="type"]');
            // 类型隐藏域必须移出被替换的下拉框，排序翻页时仍限定 series。
            if (typeInput) form.insertBefore(typeInput, form.firstChild);
            const search = document.createElement('div');
            search.className = 'asearch';
            search.dataset.mveSeriesSearch = '1';
            search.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-4.2-4.2"></path></svg>';
            const input = document.createElement('input');
            input.type = 'search';
            input.name = 'q';
            input.placeholder = '搜索系列…';
            input.autocomplete = 'off';
            input.value = new URLSearchParams(location.search).get('q') || '';
            search.appendChild(input);
            if (typeSelect) typeSelect.replaceWith(search);
            else form.insertBefore(search, form.querySelector('.fspace'));
            input.addEventListener('input', () => filter123avMySeries(list, input.value));
        }

        rows.forEach((row) => {
            const main = row.querySelector('.follow-row__main');
            const link = main && main.querySelector('a.follow-row__name[href*="/series/"]');
            if (!main || !link) return;
            const name = link.textContent.trim();
            const metaText = (main.querySelector('.follow-row__meta')?.textContent || '').replace(/\s+/g, ' ').trim();
            const metaParts = metaText.match(/[\d,]+\s*个(?:视频|关注者)/g) || [];

            link.className = 'acard';
            link.textContent = '';
            const avatar = document.createElement('span');
            avatar.className = 'acard__avatar';
            avatar.setAttribute('aria-hidden', 'true');
            avatar.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">' +
                '<rect x="4" y="5" width="13" height="15" rx="2"></rect>' +
                '<path d="M8 5V4a2 2 0 012-2h8a2 2 0 012 2v13a2 2 0 01-2 2h-1M8 9h5M8 13h5" stroke-linecap="round"></path></svg>';
            const body = document.createElement('span');
            body.className = 'acard__body';
            const nameNode = document.createElement('span');
            nameNode.className = 'acard__name';
            nameNode.textContent = name;
            const metaNode = document.createElement('span');
            metaNode.className = 'acard__meta';
            metaNode.textContent = metaParts.join(' · ') || metaText;
            body.append(nameNode, metaNode);
            link.append(avatar, body);

            const button = row.querySelector('button.follow-row__unfollow');
            row.insertBefore(link, button || null);
            if (button) button.className = 'follow-btn afollow__unfollow';
            main.remove();
            const badge = row.querySelector('.follow-row__badge');
            if (badge) badge.remove();
            row.className = 'afollow mve-series-card';
        });
        list.className = 'agrid';
        list.dataset.mveSeriesGrid = '1';
        wrap.dataset.mveMySeries = '1';
        const searchInput = form && form.querySelector('[data-mve-series-search] input');
        filter123avMySeries(list, searchInput ? searchInput.value : '');
        return true;
    }

    function init123avUi() {
        if (!is123avCnPage()) return;
        apply123avTitleStyles();
        initFilm123avTab();
        safe('123av-my-series', enhance123avMySeries);
        const runNames = () => {
            if (!is123avCnPage()) return;
            safe('123av-names', enhance123avNames);
            // 页脚、演员专页与目录同批处理，统一限流并复用相同演员的在途请求。
            safe('123av-footer-names', enhance123avFooterActresses);
            if (/\/me\/actresses\/?$/.test(location.pathname)) {
                safe('123av-followed-names', enhance123avFollowedActresses);
            }
        };
        // 冷启动立即跑，不等首个 800ms 标题定时器；load 与多轮补跑覆盖慢资源和 Alpine 晚渲染。
        runNames();
        [600, 2200, 6000].forEach((ms) => setTimeout(runNames, ms));
        window.addEventListener('load', runNames, { once: true });
        if (/\/me\/actresses\/?$/.test(location.pathname)) watch123avFollowedNames();
        // 目录卡片已并入 123av-footer-names 的统一批处理，这里只挂增量刷新观察器
        if (/^\/cn\/actresses\/?$/i.test(location.pathname)) watch123avDirectoryNames();
    }

    /** 123AV 首页会晚重渲染，甚至替换 body；把被移除的入口、样式和详情 Tab 补回当前 DOM。 */
    function recover123avUi() {
        if (!is123avCnPage() || !document.body) return;
        if (!document.getElementById('mve-123av-full-title')) apply123avTitleStyles();
        safe('123av-my-series-recover', enhance123avMySeries);
        const needsUi = !btn || !document.contains(btn) || !panel || !document.contains(panel);
        if (needsUi) safe('settings-ui-recover', buildUI);
        if (film123avSlug() && !document.querySelector('.mve-123av-tabbar')) {
            safe('123av-film-tab-recover', initFilm123avTab);
        }
        if (needsUi) {
            safe('123av-names-recover', enhance123avNames);
            safe('123av-footer-names-recover', enhance123avFooterActresses);
            if (/\/me\/actresses\/?$/.test(location.pathname)) {
                safe('123av-followed-names-recover', enhance123avFollowedActresses);
            }
        }
    }

    function initMissavUi() {
        // .my-2.truncate 是卡片标题容器（含片单页网格化模块生成的同款结构）
        injectStyleOnce('mve-missav-full-title',
            '.my-2.truncate{white-space:normal !important;overflow:visible !important;' +
            'text-overflow:clip !important;overflow-wrap:break-word;}');
        initFilmIntroTab();
    }

    /* ================================================================
     * 启动与监听
     * 顺序：rescue → grid（片单页先改造 DOM）→ dedup → preview → titles。
     * DOM 变化共用一个 body 级 MutationObserver，回调里分发两个
     * 防抖任务：纠正 MissAV Plus 筛选条错位 + 标题缓存回写。
     * ================================================================ */

    const debouncedRelocate = debounce(() => {
        if (gridUl && document.contains(gridUl)) relocateStrayFilterBars(gridUl);
    }, 200);
    const debouncedReapplyTitles = debounce(() => {
        if (!config.titlesEnabled) return;
        // 动态新增的内容（Jable AJAX 翻页、无限滚动、MissAV Plus 重渲染等）
        // 直接重走完整标题链：各站流程内部都有「无网络工作即早退」，
        // 全部命中缓存的页面不会发出任何请求，按钮状态也不空闪
        enhanceTitles();
    }, 400);

    /**
     * 单模块容错执行：任何一个模块初始化失败都只记日志、跳过，
     * 绝不允许拖垮整个 init（真实教训：GetAV 的 UI 增强若在手机
     * 浏览器上因 DOM 差异抛错，排在它后面的设置按钮就建不出来）。
     * 失败记录进 initErrors，供兜底按钮展示（手机端看不到 console）。
     */
    const initErrors = [];
    function safe(name, fn) {
        try {
            fn();
        } catch (e) {
            const m = String((e && e.message) || e);
            initErrors.push(name + '：' + m);
            log('模块 ' + name + ' 初始化失败（已跳过，不影响其他功能）：', e);
        }
    }

    /** 兜底入口：正常面板构建失败时放一个极简按钮，点击弹出失败原因（手机端排查用） */
    function buildFallbackButton() {
        try {
            const b = document.createElement('button');
            b.textContent = '译!';
            b.style.cssText =
                'position:fixed;right:16px;bottom:76px;z-index:2147483647;width:40px;height:40px;' +
                'border-radius:50%;border:1px solid #ef4444;background:#1f2430;color:#ef4444;font-size:14px;';
            b.addEventListener('click', () => {
                const ver = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '?';
                alert('设置面板构建失败（v' + ver + '），请截图反馈：\n\n' +
                    (initErrors.length ? initErrors.join('\n') : '未捕获到具体错误') +
                    '\n\n站点：' + SITE + '\nbody：' + (document.body ? '存在' : '不存在'));
            });
            (document.body || document.documentElement).appendChild(b);
        } catch (e) { /* 连兜底都失败就只能放弃 */ }
    }

    /* ---------------- React 水合门控（GetAV 专用） ----------------
     * GetAV 现在是 React（Next.js）应用。React 水合时会把服务端 HTML 与客户端
     * 首次渲染逐节点比对：只要我们在水合完成前改过文本、插过节点（哪怕只是补全
     * 截断标题、注入一个「译」按钮），React 就判定不一致并抛 #418
     * 「Hydration failed…this tree will be regenerated on the client」，
     * 随后丢弃整棵服务端 DOM 重新渲染——注入的按钮/面板消失、标题改写被还原。
     * 所以 GetAV 上的一切 DOM 写入都推迟到水合完成之后。
     */

    const hydrationInfo = { checked: false, hydrated: false, waitedMs: 0, why: '' };

    /** React 接管 DOM 后会给真实节点挂 __reactFiber$ / __reactProps$ 内部属性（水合完成的可靠信号） */
    function hasReactFiber() {
        const root = document.body;
        if (!root) return false;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        let n = 0;
        let el = root;
        // 前 300 个元素足够覆盖页头/首屏（React 水合会给所有真实节点挂 fiber）
        while (el && n++ < 300) {
            const keys = Object.keys(el);
            for (let i = 0; i < keys.length; i++) {
                if (keys[i].indexOf('__reactFiber$') === 0 || keys[i].indexOf('__reactProps$') === 0) {
                    return true;
                }
            }
            el = walker.nextNode();
        }
        return false;
    }

    /**
     * 等 React 水合完成再执行（仅 GetAV 需要；其他站点不是 React，直接执行）。
     * 放行条件：检测到 fiber 属性 + 最近 300ms 页面无 childList 变动（避开水合后的
     * 首批数据渲染）；检测到后最多再等 1.5 秒，整体最多 8 秒兜底放行，避免非 React
     * 页面或异常页面被永久卡住。
     */
    function whenHydrated(cb) {
        if (SITE !== 'getav') { cb(); return; }
        const t0 = Date.now();
        let lastMutation = Date.now();
        let hydratedAt = 0;
        const mo = new MutationObserver(() => { lastMutation = Date.now(); });
        try {
            mo.observe(document.documentElement, { childList: true, subtree: true });
        } catch (e) { log('水合观察器启动失败：', e); }
        const finish = (why) => {
            mo.disconnect();
            hydrationInfo.checked = true;
            hydrationInfo.hydrated = !!hydratedAt;
            hydrationInfo.waitedMs = Date.now() - t0;
            hydrationInfo.why = why;
            log('水合门控放行（' + why + '），等待 ' + hydrationInfo.waitedMs + 'ms');
            cb();
        };
        const tick = () => {
            if (!hydratedAt && hasReactFiber()) hydratedAt = Date.now();
            const quiet = Date.now() - lastMutation >= 300;
            if (hydratedAt && (quiet || Date.now() - hydratedAt > 1500)) return finish('react');
            if (Date.now() - t0 > 8000) return finish(hydratedAt ? 'react-timeout' : 'no-react-timeout');
            setTimeout(tick, 100);
        };
        tick();
    }

    /** DOM 变化监听：兼容动态加载、MissAV Plus 标题重渲染、Jable AJAX 翻页、GetAV 客户端路由 */
    function startObserver() {
        new MutationObserver(() => {
            // 入口恢复不能跟标题刷新一起尾随防抖：首页持续变动会让尾随任务一直后移。
            // 这里只做几个存在性检查；入口齐全时不会写 DOM，也不受标题开关影响。
            if (SITE === '123av') safe('123av-ui-recover', recover123avUi);
            debouncedRelocate();
            debouncedReapplyTitles();
        // 123AV 首页晚重渲染可能整换 body；观察 documentElement 才能跨替换持续工作。
        }).observe(SITE === '123av' ? document.documentElement : document.body, { childList: true, subtree: true });
    }

    /**
     * 标题链启动节奏：首屏 800ms 跑一次，2.5s / 6s 再补两次。
     * 首页（MissAV 推荐位、Jable 的 AJAX 分区等）内容比列表页晚到，只跑一次会漏；
     * 各站流程都有「无网络工作即早退」，全部命中缓存时补跑零请求、不闪按钮状态。
     */
    function scheduleTitleRuns() {
        if (!config.titlesEnabled) return;
        // 123AV 冷启动先立即执行，不能等首轮定时器；其余站点保持既有节奏。
        if (SITE === '123av') safe('titles', enhanceTitles);
        [800, 2500, 6000].forEach((ms) => setTimeout(() => safe('titles', enhanceTitles), ms));
        window.addEventListener('pageshow', () => safe('titles', enhanceTitles));
        if (SITE === '123av') window.addEventListener('load', () => safe('titles', enhanceTitles), { once: true });
    }

    function init() {
        // 元数据已限制 123AV 只匹配 /cn；这里再防同页语言切换后直接调用初始化。
        if (SITE === '123av' && !is123avCnPage()) return;
        // 极端环境兜底：部分手机浏览器在 document-idle 时 body 尚未就绪，
        // appendChild 会抛错——等 body 出现再初始化（最多约 10 秒）
        if (!document.body) {
            waitFor(() => !!document.body, { interval: 200, tries: 50 }).then((ok) => {
                if (ok) init();
            });
            return;
        }
        // 菜单入口无 DOM 依赖，最先注册：水合门控/模块异常都不会让用户失去入口
        if (typeof GM_registerMenuCommand === 'function') {
            const menuLabel = { jable: 'Jable 标题增强设置', getav: 'GetAV 增强设置', '123av': '123AV 标题增强设置' }[SITE] || 'MissAV 综合增强设置';
            GM_registerMenuCommand(menuLabel, togglePanel);
        }
        // GetAV 是 React 应用：水合前任何 DOM 写入都会触发 #418 并被整棵重建，
        // 因此设置入口、界面增强、标题链、Observer 全部等水合完成后再启动。
        // 自动播放拦截已在 document-start 安装，这里在水合后才清理已有播放器状态。
        if (SITE === 'getav') {
            whenHydrated(() => {
                safe('getav-no-autoplay-apply', applyGetavNoAutoplay);
                safe('settings-ui', buildUI);
                if (!btn) buildFallbackButton(); // 面板没建出来 → 放兜底按钮报告原因
                safe('getav-ui', initGetavUi);
                scheduleTitleRuns();
                safe('observer', startObserver);
            });
            return;
        }
        // 设置入口最先建：后续任何模块失败都不丢用户入口
        safe('settings-ui', buildUI);
        if (!btn) buildFallbackButton(); // 面板没建出来 → 放兜底按钮报告原因
        // rescue / grid / dedup / preview 是 MissAV 专属（Jable/GetAV 无对应页面结构；
        // Jable 的预览行为未做适配测试，预览独占暂不开启）
        if (SITE === 'missav') {
            safe('rescue', rescueChallengePage);
            if (isPlaylistPage && config.gridEnabled) safe('grid', () => waitFor(applyGridLayout));
            if (config.dedupEnabled) safe('dedup', () => waitFor(dedup));
            if (config.previewExclusive) safe('preview', initPreviewExclusive);
            safe('missav-ui', initMissavUi);
        }
        if (SITE === 'jable') safe('jable-ui', initJableUi);
        if (SITE === '123av') safe('123av-ui', init123avUi);
        scheduleTitleRuns();
        safe('observer', startObserver);
    }

    // 此入口不依赖 body，也不写 DOM；必须在播放器开始加载前安装。
    if (SITE === 'getav') safe('getav-no-autoplay', initGetavNoAutoplay);
    if (SITE === 'getav') safe('getav-long-preview', initGetavLongPreview);
    if (SITE === '123av') safe('123av-preview-guard', init123avPreviewGuard);

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
