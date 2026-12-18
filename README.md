# MissAV 综合增强（含 Jable / GetAV）

适用于 [MissAV](https://missav.ws/)、[Jable](https://jable.tv/)、[GetAV](https://getav.net/) 与 [123AV](https://123av.com/) 的油猴（Tampermonkey / Violentmonkey）用户脚本：四站统一中文标题链 + 四站影片介绍 + MissAV 专属功能（翻页去重 / 片单网格化 / 预览独占 / 标题完整显示）+ Jable 标题增强 + GetAV 界面增强 + 123AV（仅 `/cn`）标题修正、完整显示、详情 Tab、演员中文名、「我的系列」收藏卡片页与「我的女演员」列表、女演员目录、页脚演员导航及演员专页标题译名，制作商保持原文。译文文字保留页面原字号；123AV 卡片、轮播与侧栏标题按 GetAV 的响应式字号显示（手机 13px、小平板 16px、桌面 15px），行高统一为 1.4；视频封面右上角的收藏加号按钮隐藏。脚本文件为 `missav-enhancer.user.js`。

> ⚠️ **改名提示（v4.1.0 起）**：`@name` 由「MissAV 综合增强（翻页去重 + 标题修正 + 片单网格化）」改为「MissAV 综合增强（含 Jable / GetAV）」，脚本管理器会视为新脚本。升级时请**先删除旧版，再安装新版**，否则同一页面会跑两份。标题缓存与 API Key 存在脚本管理器的脚本级存储里，删除旧脚本通常会一并清除，**建议升级前先在面板「导出配置+缓存」，装好新版后再「导入」**。

> ⚠️ **迁移提示（v4.0.0 起）**：本脚本已并入原「GetAV 视频标题完整显示」脚本的全部功能。请**先删除旧 GetAV 脚本**，避免重复运行。

> ⚠️ **迁移提示（v3.0.0 起）**：本脚本由原「MissAV 列表增强（翻页去重 + 标题重译）」与「MissAV 片单网格化」合并而来，`@name` 已变更，Tampermonkey 会视为新脚本。请**先删除两个旧脚本，再安装本脚本**，避免重复运行。原有配置（API Key 等）与标题缓存会自动继承，无需重填。

## 正式版 / 研发版

本项目分为两个可并行安装的环境：

- **正式版（main）**：<https://raw.githubusercontent.com/lingyuncrystal/missav-pagination-dedup/main/missav-enhancer.user.js>
- **研发版（dev）**：<https://raw.githubusercontent.com/lingyuncrystal/missav-pagination-dedup/dev/missav-enhancer.user.js>

研发版使用独立的脚本名称和命名空间，可以和正式版同时安装。研发版只推送 GitHub，不同步到 SleazyFork。

研发流程：在 `dev` 分支修改并运行 `./scripts/publish-dev.sh "研发说明"`，手机安装研发版 Raw 地址验证；确认稳定后，将 `dev` 合并到 `main`，恢复正式元数据、递增正式版本号，再运行正式的 `./scripts/publish.sh`。

## 功能一：翻页去重

MissAV 列表页码翻页时，服务端常在页边界返回与之前页面重复的影片（实测第 6→7 页重叠 1 部、7→8 页重叠 3 部）。本脚本按「列表 + 页码」记住看过的番号，往后翻页时自动隐藏重复卡片，并在页面顶部显示「已隐藏 N 部」提示条。只向前去重，往回翻不受影响；按会话存储，关掉标签页自动清空。

## 功能二：标题修正

站点自带的中文标题机翻质量差，演员名也常被错译。脚本按统一优先级链取中文标题（见下「四站统一标题解析」）：

- **无需任何 Key**：按统一优先级链依次查 GetAV 精校中字 → Manko 中文资料，命中即显示并缓存；
- **填了大模型 Key（可选）**：两个免费源都没收录的番号，才抓日文原标题交给大模型重译为自然流畅的简体中文（演员名按通行译名或自然音译），结果持久缓存，每部影片只翻译一次。内置 Kimi（Moonshot）/ DeepSeek / OpenAI / 智谱 GLM 四个常用预设——下拉选择后 API 地址与默认模型自动填好，只需粘贴 Key；「自定义…」支持任意 OpenAI 兼容接口；
- 两个免费源都未收录、又没填 Key 时，保持站点原标题不变。
- **首页、列表页、详情页、片单页都生效**：首页推荐位/AJAX 分区等晚到内容会自动补跑标题链（首屏 800ms、2.5s、6s 各一次），不需要刷新。
- **MissAV 详情页影片介绍**：详情 Tab 旁新增「影片介绍」，点击后按番号先读 netflav.com 的介绍正文与预览图，netflav 未收录（FC2、部分老番号）时自动回退 7mmtv.sx（中文详情优先、英文回退）；介绍文字和完整图片按原比例展示，图片宽度占满内容区，来源标注在面板底部。同一数据层也供 Jable 影片介绍卡片和 GetAV 演员卡片「影片介绍」Tab 使用。

## 功能三：片单网格化

把「片单 / 播放列表」页面（`/playlists/*`）的竖向列表布局，改造成和「中文字幕」等分类页一样的缩略图网格卡片布局（手机 2 列 / 平板 3 列 / 宽屏 4 列）。「提交评语」「删除」功能完整保留，默认折叠在卡片下方的「评语 / 删除」开关里；只调整 class 与节点位置，不触碰 Alpine.js 绑定。片单页标题同样享受功能二的标题修正。

## 功能四：预览独占

手机端点卡片、桌面端悬停卡片时会播放预览视频，但站点不会收起上一张卡片的预览——连点多张会多个视频同时挂着播放，浪费流量。本功能在新预览开播时自动暂停其余预览、并让旧卡片**还原显示封面图**；只作用于卡片预览，不影响详情页主播放器。

123AV 列表另有「禁止列表预览自动播放（手动点按仍可预览）」开关（默认开启）：无手势的悬停预览会立即收起并还原封面，不会在封面上留下原生播放按钮；移动端滑动列表不再误触发预览，只有轻点卡片才会手动播放预览。详情视频页的主播放器完全不受影响。

## 功能五：Jable 标题增强

在 Jable 列表页自动识别卡片标题语言（含假名⇒日文、有汉字无假名⇒中文）：

- **中文原标题**：封面左上角自动加红色「字幕」标识，一眼认出带中文字幕的影片；同时该官方翻译记入缓存（`zhSrc:'jable'`），其他站同番号影片直接复用。
- **非中文原标题**：按四站统一优先级链解析（见下）。

## 四站统一标题解析（缓存 → GetAV → Manko → 大模型）

四站以番号为同一性主键互通标题缓存。任何一张卡片的非中文标题按以下优先级解析，**最大限度减少大模型调用**：

1. **缓存**：已有中文标题直接显示（0 请求）；
2. **GetAV 精校中字**：按番号跨站查询 `getav.net/zh/videos/<番号>`（服务端直出，无需 Key、无需 iframe），命中即显示并缓存——GetAV 的中文标题经过精校，质量最高；未收录的番号写 24 小时负缓存，不重复查询，过期后自动重查（也可用面板「重查未收录」立即重查）；
3. **Manko 中文资料**：缓存没有 Manko 结果时，通过 Manko 搜索与详情接口补查中文标题/简介；网络异常不写负缓存。
4. **大模型**：免费来源都没有的番号，才用日文原标题调大模型重译（需要 API Key）。

> v4.1.0 起 MissAV / GetAV **不再主动请求 Jable 详情页**取中文标题（Jable 挂在 Cloudflare 后面，跨站请求长期被拦）。在 Jable 页面自身看到的官方繁中标题仍会入缓存（`zhSrc:'jable'`），逛过 Jable 的用户在其他站同番号影片上依然能直接复用。

中文标题带来源标记（`zhSrc`），优先级 **getav > manko > jable > llm**：高优先级来源可以覆盖低优先级——缓存里的标题会随浏览不断升级成更准的版本。

## 功能六：GetAV 界面增强

原「GetAV 视频标题完整显示」脚本并入：列表标题解除两行截断、完整显示，「我的订阅」页改为三列网格卡片（窄屏两列），并用 title 属性补全被截断的文字。订阅页系列卡片改按 `/series/<id>` 读取中文标题与 `og:image` 封面，系列名与封面不再缺半张；演员作品分页（`/stars/<id>?page=N`）返回时校验并恢复对应页码的内容；触摸设备上的收藏列表编辑按钮也能正常显示。手机端已展开的左侧菜单中，至少含 4 个链接的导航分组会按可用宽度自动排成多列，减少逐项独占一行造成的空白，保留 40px 最小触摸高度与原站交互；「资料库、游戏中心」的图标与文字保持同一行并左对齐，与「我的订阅、收藏」等账户按钮一致。封面短预览在用户主动触发后直接切换为 MissAV 同番号、同版本的 `preview.mp4`：无码卡优先 `-uncensored-leak`，字幕卡优先 `-chinese-subtitle`，地址不存在时依次尝试其他版本并回退原短片；不请求 Manko、不加载 hls.js，也不限制 60 秒。GetAV 本站的中文标题（精校）自动入缓存，供 MissAV / Jable 同番号影片复用。

> GetAV 已改用 React（Next.js）渲染：脚本会等页面水合（hydration）完成后再改 DOM/文本，避免 React 判定「服务端 HTML 与客户端不一致」而整棵重建（表现为按钮消失、设置菜单点了没反应）。站内客户端路由跳转（如从首页点进订阅页）同样会生效，无需刷新。

## 功能七：影片介绍（三站共用）

MissAV 详情页在原有 Tab 旁提供「影片介绍」；Jable 详情页有影片介绍卡片；GetAV 演员卡片是「简介 / 影片介绍」双 Tab。三站共用同一数据层：按番号先取 netflav.com 的介绍正文与预览图，netflav 未收录（FC2、部分老番号）时自动回退 7mmtv.sx（中文详情优先、英文回退）。

- 介绍文字与完整图片按原比例展示，面板底部标注来源；
- 老番号的 DMM 原图可能已下架并 302 到占位图，加载后按 `naturalWidth` 剔除，不出现整块空白；
- 两源都明确未收录才显示「未找到」；只有请求失败才提示重试，不把网络故障当成「没有介绍」。

## 功能八：123AV（/cn）标题修正与完整显示

`123av.com` / `123av.me` 的 **`/cn` 简体中文页面**中，列表卡、首页轮播、详情页主标题与相关影片侧栏统一纳入上述中文标题链：番号从 `/cn/v/<番号>` 提取，`-Uncensored-Leaked` 等后缀自动剥离后跨站复用缓存。站点自带的机翻中文不会被当成权威中文来源写入共享缓存；仅在填了 Key 且免费源未收录时，才按番号抓取 `/ja` 日文页原文交给大模型重译。列表/轮播标题放开单行省略、相关侧栏解除两行 `line-clamp`，长中文标题完整换行显示。`/tw` `/ja` `/en` `/ko` 页面不启用 123AV 增强。

123AV 冷启动会立即执行标题链和译名处理，并在页面 `load`、600ms、2.2s、6s 等时机补跑，不需要先刷新一次。列表卡、首页轮播与相关侧栏标题无论是否翻译，都跟随 GetAV 的实测响应式规则：**手机（≤639px）13px、小平板（640–767px）16px、桌面（≥768px）15px，行高统一为 1.4**，不再按译文缩放；旧版内联字号会清除，详情页主标题保留原有层级。页面观察器挂载到 `document.documentElement`，站点晚间重渲染替换 `body` 或移除增强入口后，脚本会自动补回按钮、面板、详情 Tab 与标题译名。

普通视频卡与首页轮播封面右上角的收藏加号按钮通过常驻 CSS 隐藏，规则只匹配 `.card__poster` / `.featured__poster` 内的 `button.card__save`。隐藏整个按钮可避免留下透明点击区；原节点和 Alpine 收藏事件仍保留，封面链接、其他按钮及动态新增卡片不受影响。

详情页另在「详情」位置插入「详情 / 影片介绍」两枚 Tab，与 MissAV 同款：简介正文与信息列表整块属于「详情」Tab，切到「影片介绍」时一起隐藏、切回时一起恢复。点击「影片介绍」才按番号查询 netflav（主源）+ 7mmtv（兜底），正文、图片与来源展示和 MissAV 完全一致，已查过的番号直接读缓存。

演员名译为中文，仅 `/cn` 页面启用；制作商、类别与标签始终保持站点原文。译名优先级：**本地缓存 → JavDB 演员映射表 → GetAV → 大模型**。JavDB 映射表取自 `li-peifeng/Jav-Actors-Mapping` 的 `actor-mapping.xml`（AVdb 维护，CI 保证 `jp` 字段全表唯一），经 jsDelivr 加载后精简为 `jp → zh_cn` 主索引与 `keyword` 人工别名补充索引（约 340KB），懒加载一次并缓存 7 天；**取到 123AV 日文原名后先按 `jp` 字段精确匹配**（半角片假名、平假名写法自动规范化），命中即返回简体中文名并跳过 GetAV 反查，跨多条记录共用的别名一律弃用避免歧义；映射表加载失败静默回退 GetAV 链路。详情演员仍优先读取 GetAV 同番号影片页的演员链接，再逐位读取中文演员页并核对「女优」后缀；只有过滤男优后的女演员数量与 123AV 当前演员 chip 数量一致时，才按原顺序映射，数量不一致则保留原名并回退精确链，避免错配。其他演员页面及详情兜底按 chip 链接的 slug 读取 123AV 日文演员页，先查 JavDB 映射表，未命中再到 GetAV 按日文原名精确匹配演员 id 与中文名；123AV 日文页优先通过原生同源 `fetch` 读取（12 秒超时后中止并回退 GM），GetAV 跨站查询使用 GM。旧版模糊查询缓存会按策略编号自动重验，负缓存策略已升级；只有明确未收录才写负缓存，网络异常不写。精确来源未命中时才回退 GetAV 罗马音免费反查或大模型（填了 Key 才用）；未命中记 7 天负缓存，原名保留在 `title` 悬浮提示中。`Kaede Fua` → 枫富爱、`Momoe Horikita` → 堀北桃爱均走同一流程。

头像菜单在「我的收藏」与「我的女演员」之间新增「我的系列」。入口使用原站真实地址 `/cn/me/following?type=series`，直接读取「我的关注 → 类型 → 系列」中的当前账号数据，不另存一份收藏。页面转换为「我的女演员」同款 `agrid / acard` 卡片网格，标题显示「我的系列」与收藏数量，卡片保留系列链接、视频数、关注者数和原站取消关注按钮；支持按系列名即时搜索，原站排序和翻页会继续携带 `type=series`。只转换现有 DOM 节点，保留 Alpine 关注事件，不额外请求数据，也不会改动其他关注类型或非 `/cn` 页面。

「我的女演员」页（`/cn/me/actresses`）的收藏卡片名同样译为中文：先从 123AV `/ja/actresses/<slug>` 取日文原名，再到 GetAV `/ja/search` **按原名精确匹配**演员 id，最后从 `/zh/stars/<id>` 取中文名（`Honjo Bell` → 本庄铃、`Ichihana` → 一花、`Naho Ozawa` → 小泽菜穗），避免罗马音模糊搜索认错人。半角片假名与平/片假名差异自动规范化；与详情页共用 `actor:<slug>` 缓存，查不到记负缓存，填了 Key 才用大模型兜底。123AV `/cn` 页面的页脚「女演员」导航（5 条链接）也走同一流程译为中文（`Nagi Hikaru` → 凪光、`Kaede Karen` → 枫花恋、`Yua Mikami` → 三上悠亚），原名保留在悬浮提示中。演员专页（`/cn/actresses/<slug>`）的主标题 `h1.ahero__name` 也是罗马音，同样按该流程译为中文（`Honjo Bell` → 本庄铃）；女演员目录页（`/cn/actresses`）的 `a.actress__name` 卡片名同样译中文（`Yui Hatano` → 波多野结衣）。这些入口与页脚导航合并为同一次批处理，并用并发上限 3 控制一页 24 张卡片的跨站请求。每个名字查到后立即写回，不再等整批完成；列表和详情的不同页面快照独立执行，旧页面的慢请求不会挡住新页面读取缓存或发起查询。同一演员、同一详情影片的并发补跑会共享在途请求，避免观察器和定时器重复查询；旧页面已移除的节点不再写回或重试，但成功结果仍进入共享缓存。单个演员失败不会影响同批其他演员，失败节点最多重试两轮；目录和收藏列表的观察器持续监听后续分页及局部刷新，不再首轮后或 15 秒后停止。

所有页面由脚本写入的中文译文（标题链与演员译名）均保留站点原字号，不再做 0.75 倍缩放。旧版脚本标记过 `data-mve-font-scaled` 的节点只会被移除旧内联字号和标记；没有该标记的站点内联样式不会被误删。123AV 卡片、轮播与侧栏标题仍使用上述 GetAV 响应式规则，详情主标题与其他译文沿用页面原样式。

## 设置面板

页面右下角有浮动「译」按钮，点击打开设置面板。面板按「大模型与 Key / 功能开关 / 数据（缓存 / 备份）/ 诊断与重查」四组折叠，默认全部收缩：顶部常驻「保存并应用」，各组按需展开，手机上不再一屏铺满。

**跨浏览器迁移**：面板里「导出配置+缓存」生成 JSON 备份（含 API Key 与全部标题缓存），存到 iCloud 云盘或其他地方后，在另一个浏览器里「导入」即可，不依赖脚本管理器的云同步功能。

## 安装

1. 浏览器安装 [Tampermonkey](https://www.tampermonkey.net/)（或 Violentmonkey）扩展。
2. 点击脚本文件 [missav-enhancer.user.js](./missav-enhancer.user.js) 的 Raw 链接，扩展会自动弹出安装界面；或将文件内容复制到扩展中手动新建脚本。
3. 打开任意列表页（如 `missav.ws/dm635/cn/release`）或片单页翻页即生效。

## 生效范围

```
https://missav.ws/*
https://missav.com/*
https://missav.ai/*
（@include 正则兜底所有 missav.<TLD> 变体）
https://jable.tv/*
*://getav.net/*    *://*.getav.net/*
*://getav.co/*     *://*.getav.co/*
*://getav.live/*   *://*.getav.live/*
*://getav.top/*    *://*.getav.top/*
*://getav.me/*     *://*.getav.me/*
https://123av.com/cn     https://123av.com/cn/*
https://www.123av.com/cn https://www.123av.com/cn/*
https://123av.me/cn      https://123av.me/cn/*
https://www.123av.me/cn  https://www.123av.me/cn/*
```

去重仅在同时存在卡片网格和 `?page=` 翻页链接的列表页上激活（MissAV）；标题修正作用于列表卡片与详情页 h1；网格化仅作用于 MissAV 片单页；Jable / GetAV / 123AV `/cn` 上启用标题增强，GetAV 上额外启用界面增强，123AV `/cn` 上放开列表/轮播标题截断；影片介绍在 MissAV / Jable 详情页、GetAV 演员卡片与 123AV `/cn` 详情页提供。

## 实现说明

| 模块 | 说明 |
| --- | --- |
| utils | 共享工具：`waitFor` 就绪轮询、`debounce`、slug 提取、统一日志；业务模块只通过 DOM 约定间接协作 |
| rescue | 反爬自救：站点偶尔返回永久空白的 JS 验证页，检测后给 URL 加无用参数刷新绕过 |
| grid | 片单网格化：复用站点自带 Tailwind 工具类；只调 class 与节点位置，不破坏 Alpine.js；MissAV Plus 注入错位的筛选条自动移回 |
| dedup | 翻页去重：从 URL `?page=` 取页码，按「路径 + 查询参数」区分列表；重复卡片 `display: none` 隐藏，`sessionStorage` 会话级存储 |
| preview | 预览独占与 123AV 列表预览拦截：`play` 事件不冒泡，在 document 捕获阶段监听；新预览开播时暂停其余预览，并把旧卡片 id 从 Alpine `holdPreviews` 状态数组移除以还原封面（识别特征：`loop` 循环或 preview.mp4 源），不碰详情页主播放器。123AV 无手势预览还会移除 `controls`、调用 Alpine `preview()` 的 `stop()` 并隐藏视频，避免封面残留播放按钮；触摸端截断 `touchstart`，仅 `touchend` 轻点（< 12px、< 700ms）才手动 `start()` |
| titles | 标题修正：隐藏 iframe 抓 `/ja/` 页面（站点有 Cloudflare 人机验证，fetch/XHR 拿不到未缓存页面，iframe 让浏览器自己完成验证）；大模型重译兼容 OpenAI 格式 `/chat/completions`（404 时自动发现可用模型），每批 ≤20 条，`response_format` 不支持时自动降级。Jable 走独立流程：按假名/汉字判定标题语言，中文加「字幕」徽章、日文记缓存后走同一套大模型翻译，中文原文不入缓存避免污染多站共用缓存；跨站复用 GetAV 标题时对单人作品按演员粉色头像圈识别唯一女演员，标题未含名字时补在末尾（GetAV 本站标题不改） |
| settings-ui | 浮动按钮 + 设置面板；大模型服务预设（`PROVIDERS`）下拉选择自动填地址/模型，旧配置按 baseUrl 反推归类；`GM_setValue` 持久缓存 slug → 日文/中文标题；Jable 上自动隐藏 MissAV 专属开关；MissAV Plus 重渲染标题时由 MutationObserver 防抖回写 |
| getav-ui | GetAV 界面增强（原独立脚本并入）：解除标题截断、title 属性补全、订阅页三列网格；手机端已展开左侧抽屉的链接分组使用自适应多列布局；独立 MutationObserver 增量扫描新增节点 |
| getav-long-preview | GetAV 非详情页在用户触发短预览后直接按番号和卡片版本生成 `https://d.surrit.com/<番号>-<版本>/preview.mp4`；无码优先 `uncensored-leak`、字幕优先 `chinese-subtitle`，媒体错误依次尝试下一版本，全部失败恢复原 MP4；保留原站 loop，无 60 秒限制，不请求接口或加载 hls.js，WeakMap 管理多视频状态 |
| 123av | 仅 `/cn` 启用标题修正与完整显示 + 详情影片介绍 Tab + 演员中文名 +「我的系列」收藏卡片页（头像菜单入口，复用 `/me/following?type=series` 数据与关注事件，支持搜索/排序），制作商保持原文，译文保留原字号：采集 `.card__link` / `.featured__link` / `h1.watch__title`，番号剥 `-Uncensored-Leaked` 后缀复用跨站缓存；只把 `/ja` 原文记为 ja，站点机翻不入中文缓存；缺 Key 时只走免费源，填了 Key 才按真实路径抓 `/ja` 页做大模型兜底；详情 Tab 复用 netflav + 7mmtv 取数；详情演员优先走 GetAV 影片级女演员顺序映射，数量不一致拒绝错配，其他页面取到日文原名后先查 JavDB 映射表（`jp` 字段精确匹配、keyword 人工别名补充，340KB 索引缓存 7 天、失败静默降级）再走 GetAV 精确链；独立 nameCache 记录命中/明确未命中（网络异常不写负缓存）；演员专页 `h1.ahero__name`、目录页 `a.actress__name` 与页脚导航合并批处理译名（并发上限 3，逐项写回 + 新增节点排队 + 单项失败有界重试），目录/收藏观察器持续处理后续分页；卡片/轮播/侧栏标题采用 GetAV 同款响应式 13/16/15px + 1.4 行高；CSS 隐藏 `.card__poster` / `.featured__poster` 内 `button.card__save`，保留原节点和事件 |

## 版本

当前版本：**4.0.31-dev.30**（研发版；正式版为 4.3.3），详见 [CHANGELOG](./CHANGELOG.md)。

## 发布流程

### 原理

Sleazyfork 没有写入 API，官方支持的自动发布方式是「从 URL 同步 + GitHub Webhook」：

```
push 到 main → GitHub 触发 webhook → Sleazyfork 抓取 raw 文件 → @version 更新时才发布
```

### 一次性配置（只需做一次）

1. 登录 Sleazyfork，打开本脚本的管理页 → **Syncing（同步）设置**：
   - 同步方式选 **Webhook**；
   - 同步地址填 raw 文件地址（注意是 `raw` 地址，不能是 `/blob/` 页面地址）：
     ```
     https://raw.githubusercontent.com/lingyuncrystal/missav-pagination-dedup/main/missav-enhancer.user.js
     ```
   - ⚠️ v3.0.0 更名文件后，需把同步地址从旧的 `missav-list-enhancer.user.js` 改为上面的新地址（webhook 本身不用重配）。v4.1.0 只改了 `@name`（页面显示名），**脚本文件名不变**，同步地址无需改动。
2. 保存后页面会生成本脚本专属的 Webhook URL 和 Secret，复制它们：
   - 到 GitHub 仓库 **Settings → Webhooks → Add webhook**：Payload URL 填该地址，Secret 填生成的密钥，Content type 选 `application/json`，只勾 **push** 事件；
   - 或者在发布时设置环境变量 `SLEAZYFORK_WEBHOOK_URL`，`publish.sh` 会自动完成 webhook 配置。
   - ✅ 本仓库的 webhook 已配置完成（2026-11-12），此步无需再做。
3. 点一次「Sync now」验证 Sleazyfork 能抓到文件。

### 日常发布（改完代码一键发布）

1. 修改 `missav-enhancer.user.js`， bump 头部的 `@version`，并在 `CHANGELOG.md` 添加对应条目；
2. 运行：

   ```bash
   ./scripts/publish.sh            # 可加提交说明：./scripts/publish.sh "fix: 修复xxx"
   ```

   脚本会自动完成：语法检查 → 校验版本号必须大于上一个 tag → 补全 CHANGELOG 日期 → 提交 → 打 tag → 推送 GitHub；
3. push 后几秒内 GitHub 触发 webhook，Sleazyfork 完成同步（**仅当 `@version` 比线上新时才发布新版本**）。若 Sleazyfork 几分钟内没更新，到 GitHub 仓库 **Settings → Webhooks → Sleazyfork 那条 → Recent Deliveries** 查看投递状态，失败点 **Redeliver** 重投即可。

先用 `./scripts/publish.sh --dry-run` 可以只检查不发布。

## 许可证

[MIT](./LICENSE)
