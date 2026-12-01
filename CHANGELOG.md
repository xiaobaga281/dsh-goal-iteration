# 变更记录

从 2.18.2 起记（更早的版本没有留记录）。格式：版本 — 一句话；下面按「修复 / 改动 / 卫生」列。

## 2.24.3 — 收尾行的轮数副标题并入薄荷绿

2.24.2 清掉的 `[data-finish]` 规则本来是想给「共 N 轮 · 账本已清」这截副标题上色，但没有任何状态会写 `data-finish`，所以它从来没生效，收尾行的副标题一直是灰的（DESIGN 里写的是整行薄荷绿）。现在把同一份颜色挂到真正会出现的 `[data-noop]` 上。

**修复**

- `.dsh-gi-sub` 的收尾色改由 `[data-noop] .dsh-gi-sub{color:var(--gi-done);opacity:.72}` 提供：只命中「目标无需迭代」行；暂停 / 受阻行的副标题是 `dsh-gi-why`，颜色仍走 `--gi-warn`，不受影响。116 条测试仍全绿。

## 2.24.2 — 结构整理

只动结构与注释，不改运行时行为：116 条测试全绿，fixture 回放与 2.24.1 逐行一致。

**卫生**

- 删 `debug.log`（882 B）：Electron crashpad 的 `TransactNamedPipe` 日志，DSH 运行期落在插件目录里的垃圾，不参与打包也不被任何代码读取。
- 删 `tools/assemble.mjs`：离线复现宿主 `presentationPosition` / `groupTree` / 过程折叠的调试脚本，是 2.18.2 核对落点的一次性工具。它复制了一份宿主排序实现（宿主一改就失真），不参与 `npm test` / `npm run replay`，跑项目自带的 fixture 也会因为「开头输入上浮」这条设计而打出 `!! ORDER REGRESSION` 假警报。`tools/` 现在只剩 `replay.mjs`，文档里的文件表同步。
- 删 `logic.js` 的 `lastAssistantText`：只有测试在调，生产路径统一用 `lastAssistantMessage(...)`（它同时给出事件本身，证据收集要用来排除自述）；对应断言改读 `?.text`。
- 收掉三个没有任何 import 的 `export`：`VERDICT`（判决段标签表）、`findTurnOf`、`blocksText` 都是 `logic.js` 内部用的，`./logic` 的对外面收窄。
- 删测试里的死件：`client.test.mjs` 的 `goalMessage`（2.21 起浏览器不再解析开轮消息）、`captured.round` 与 `goal-iteration-round` 分支（该 Definition 2.21 已删）、「两个 Definition」的过期注释、文件头「由 goal-sourced 消息驱动」的过期描述。
- 删 CSS 里三条 `[data-finish]` 规则：没有任何状态会写这个属性（收尾统一走 `data-noop`），规则永远不会命中；`dsh-gi-sub`（轮数副标题）的字号与布局规则保留。
- 合并重复注释：`Divider` 里重新解释 `landed` / `phase` 的九行删掉（表就在 `LOOK` 上方）；`apply()` 里「过去有过一个 Definition、还带 mirror」的六行历史压成两句（来龙去脉在 DETAIL）。
- 清掉核对后的结论：`logic.js` / `index.js` 的顶层声明与配置字段无孤儿，`logic.js` 的导出全部有真实调用方（45 → 41），CSS 类与词典键无死键，代码里没有注释掉的旧实现、没有 TODO/FIXME。

## 2.24.1 — 首轮也走迭代行

真机测试（2.24.0，qijue 目标）主人看到：第 1 轮内容末尾与第 2 轮「继续执行目标」条之间**没有任何行**，第 3 轮条上面才有「目标已迭代」——「第一轮结束了，要开始目标迭代呀？你要显示目标自迭代呀？然后目标自迭代完成，然后开始第二轮呢？…你怎么少了一轮啊？第二轮也该显示啊？」。根因是 2.23.1 按当时原话「首轮就有那一行 → 不对」把首轮的两种迭代字样都禁了（`resolveRow` 对 `round.mode === 'first'` 一律返回 `none`）。可实际上第 N 轮的行就画在第 N 轮内容末尾、第 N+1 轮条的正上方，所以第 2 轮条上面那一行本来就是首轮的——禁掉它，第 2 轮条就裸着，每一行看上去都像属于它下面那一轮，整体像少了一轮。现在首轮和别的轮一样走表。

**修复**

- `resolveRow(phase, landed, newest)`：去掉 `first` 分支。首轮结束 → 「目标自迭代」（审计进行中，扫光）→ 落地「目标已迭代」→ 才开第 2 轮；第 2 轮条正上方就是首轮那一行。`目标无需迭代`（单轮目标首轮即 complete）本来就画，不变。

**改动**

- 投影删 `mode` 字段：客户端不再读它，留着就是死数据。`foldRounds` 开轮记录、`roundsView`、`isRoundsView`、`roundsStateSchema.parse` 同步；旧 checkpoint 行里的 `mode` 被 parse 自然丢弃，不需要 `stateVersion` 升级。`tools/replay.mjs` 同步新签名。
- 测试：文案表从 `first ×` 四列改三列，另加「首轮两态」断言；fixture 回放里 r1 从 `·` 变成 `自迭代 → 已迭代`（seq 12 / 31），其余三条断言随 r1 改字；投影测试里「首轮按轮号」改为「预算 edit 不是改写、round 1 记录与无 edit 时一致」。
- 文档：README 状态表与「首轮和别的轮一样走这张表」一条、FLOW 状态表（三输入）与首轮说明、DETAIL 判据表、DESIGN 状态表 / 否决项注记 / 版本行。

**主人原话**：「怪不得我看第二轮没有，第三轮才有呢。」

## 2.24.0 — 判决点名锚点

针对「目标一轮轮迭代会不会偏离最初愿景」加的第一道硬保证。锚点本身一直是逐字不改、每轮注入、验证器 schema 碰不到的（2.6 起的硬保证），但此前没有任何东西要求验证器**说自己对照了锚点的哪一句**——判决理由可以写得很像样，却和锚点一字不沾。现在验证器必须输出 `anchorHits`：逐字引用锚点原文中本轮证据对照过的条款片段（1–6 条），运行时逐条核对，一条都对不上就当这次判决没有发生。

**改动**

- 验证器输出多一个字段 `anchorHits`（系统提示第二步加了三行定义：逐字引用锚点原文片段；运行时逐条核对、一条都对不上当没有判决；**本轮焦点对不上锚点任何一条就是漂了**——`passed:false`、`nextFocus:''` 停机交人、`anchorHits` 写锚点里仍没人做的那几条）。JSON 模板同步。
- 可读性闸门收紧：回复可用 = JSON 可解析 **且** `quoteAnchor(normalizeVerdict(parsed).anchorHits, anchor).length > 0`。不满足走既有「同路由再问一次 → 仍不行 → 抛 → 验证器故障停机」路径（`retried` 单标志，总共只重试一次，不可读时不走回退路由）。再问时同一份输入末尾追加 `ANCHOR_RETRY_NOTE`（只有「没点名锚点」这类失败附注，JSON 不可读不附）；超时按追加后的长度算。诊断 `verify-retry` 多一个 `why`（`verifier reply was unreadable` / `verifier reply quoted no clause of the anchor`），停机理由同一句。
- `quoteAnchor(hits, anchor)`：两侧去所有空白后 `includes`，丢非字符串 / 空 / 重复 / 非逐字；锚点为空返回 `[]`。**最终写进目标的 `anchorHits` 只保留逐字命中的项**——记录天然只含用户自己的话。
- 目标第五段 `【上轮判决】` 从三行变四行：`kind` / `对应锚点：a｜b`（超 `ANCHOR_LINE_MAX_CHARS = 80` 截 `…`）/ 理由 / `[路由]`。`composeVerdict` 的 room 公式：`fixed = kind + anchor?+1 + route?+1`，`room = cap − fixed − 1`，理由仍是先让位的那个。`parseVerdict` 返回 `{kind, anchorHits, reason, route}`，旧的三行判决段读成 `anchorHits: []`。
- 写回：失败续轮与停机两条路径的 verdict 带 `anchorHits`；验证器故障停机无（自然 `[]`）；`complete` 不改目标，投影从操作合成的「通过」固定 `anchorHits: []`（否则最终轮行会带着上一轮的锚点条款）。
- 投影：`roundsView` 的 verdict 多 `anchorHits`（非数组 → `[]`，过滤非字符串）；`roundsStateSchema.parse` 为 2.24 之前的 checkpoint 行补 `anchorHits: []`（不补则视图整体判空、所有行消失）；`isRoundsView` 接受 verdict 缺 `anchorHits` 或全为字符串。
- 对话流那一行展开多一行「对应锚点」（判决之后、理由之前），没有条款不显示。词典 `label.anchorHits`：`对应锚点` / `Anchor clauses`。

**⚠ 自定义 `system` 提示的注意**：配置页若填了自己的验证器系统提示，**必须要求输出 `anchorHits`**（逐字引用锚点片段，至少一条），否则 2.24.0 会把每次判决都当成不可读判决——重试一次后停机（「验证器本轮没能给出可读判决」）。

**卫生**

- 116 条测试（2.23.1 为 111）。新增：`quoteAnchor` 单元（空白差异、非字符串、重复、空锚点、非数组）；四行判决段往返与 80 字符截断；`normalizeVerdict` 的 `anchorHits` 上限 6 与默认 `[]`；系统提示含三条新规则；旧 checkpoint 行补 `anchorHits`、非字符串项过滤、缺字段的视图仍是合法视图；验证器没点名锚点 → 再问时附补充要求 → 第二次点名了续轮、写入的只有逐字命中的条款；一直改写锚点 → 两次后停机并说明 `quoted no clause of the anchor`；空白不同的引用仍算引用；展开面板显示 / 不显示「对应锚点」。

## 2.23.1 — 审查修复

对 2.20–2.23 的全部实现做了一遍代码审查（对照宿主源码 `dsh-goal` / `dsh-goal-round-driver` / `dsh-session-projection`），2.23.0 还没上过真机，两处回归在这里修掉。

**修复**

- 首轮不再被标成迭代行。2.20 的预算对齐在 `/goal` 建目标后立刻 `edit({maxGoalRounds})`，目标 revision 变成 2，而折叠按「revision ≥ 2 就是改写过」判 `mode`，首轮被当成迭代轮，行上出现「目标自迭代」扫光——主人原话「首轮就有那一行 → 不对」。改成按轮号：第 1 轮就是首轮，不管它跑在哪个 revision 上（插件只在审计过一轮之后才改写目标，那最早也是第 2 轮；轮号在一个目标内不重复，宿主 fold 自己也这么校验）。**2.24.1 撤回**：真机上禁掉首轮那一行让第 2 轮条裸着、整体像少了一轮，首轮照样走自迭代 → 已迭代。
- 预算用尽后不再停死。宿主的 `resume` 在 `roundsStarted >= maxGoalRounds` 时直接抛 `GOAL_INVALID_TRANSITION`，活体和回放两处都抛，而 UI 没有任何改目标上限的出口。2.20 之前目标上限是宿主默认 256，用满 8 轮停机后点播放能恢复；2.20 对齐后上限就是 8，一停就再也点不动。现在：**停机时若轮数已用满，同一次 `edit` 里把 `maxGoalRounds` 留一轮余量**（`roundsStarted + 1`，正常停机与验证器崩溃两条停机路径都走 `parkPatch`）；`resume` 与每次审计时把目标上限向配置的 `maxRounds` 跟进，但**永远不低于已用轮数**。结果：把数字调大再点播放 → 立刻按新预算续跑；不调数字直接点播放 → 恰好多跑一轮再停；运行中调大 → 下一次审计起生效（验证器看到的上限和目标里的预算提示同步更新，不会一轮里两个 M）。
- 无目标会话的 `turn/start` 不再让投影换新对象。此前每个会话每一轮 `turn/start` 都 `{...state, turn}` 一份，宿主 `drive()` 就推一次视图到浏览器；现在 `goalId === ''` 时原样返回，宿主靠 `Object.is` 判「没动」。
- `turn/end` 缺 `reason.kind` 时不写空串、不换对象（防御，宿主总带 reason）。

**卫生**

- 111 条测试（2.23.0 为 108）。`projection` 新增三条：预算停机留余量（用满 8/8 停机 → `edit` 带 `maxGoalRounds: 9`，早期停机不带）、停机后 `resume` 的一次 `edit` 同时跟进调大的预算与归一化目标（不调不带、调低到已用轮数以下不写）、运行中调大在审计前落地（验证器输入与目标提示都是新 M，该轮续跑而不是停机）。

## 2.23.0 — 验证器提质

**改动**

- 判决里点名的文件得真的在。`citedPaths` 只读三种不可能误读的形态（`D:\…` 盘符路径、以扩展名结尾的 POSIX 绝对路径、显式 `./`/`../` 相对路径），`verifyCitedPaths` 只核对 `reason` 里**绝对**路径是否存在——账本（`left`）是「还欠」的清单，路径不存在本来就对，相对路径按宿主 cwd 解析会冤判，都故意不查。缺了就强制 `passed: false`，理由后附「引用路径不存在：…」，诊断记 `cited-path-missing`。
- 验证器系统提示第二句补一句硬要求：证据里引用的路径必须真实存在，指向不存在的路径直接判未通过。
- 验证器输入按轮裁剪：第一轮（无历次改写、无账本）整段省略「历次改写」；没有 TODO 也没有被移除的待办时整段省略，不再用三行占位说明「没有」。

## 2.22.0 — 判决展开

**改动**

- 目标多第五段 `【上轮判决】`（位置在【本轮焦点】之后、【验收】之前），由 `composeVerdict` 写三行以内：`通过/未通过/停机/验证器故障` + 理由（超 `VERDICT_MAX_CHARS` 截断加 `…`）+ `[路由] provider/model`；`parseVerdict` 反向解析，旧的三段/四段目标照旧读。所有写回目标的路径都带这一段（失败续轮、停机、验证器崩了、验证器没回话），`complete` 不改目标，投影从操作合成「通过」。
- 对话流那一行整行可聚焦、可点、可 `Enter`/空格展开：展开出「判决 / 理由 / 路由」三行（理由空则写明验证器没留理由）；没有判决的行仍是不可展开的分隔符。「目标发生错误」改由 `verdict.kind === 'broken'` 判定，不再 grep 目标文本。
- 中英词典各加 8 个键（`label.verdict`、`label.verdict.passed/failed/stopped/broken`、`label.reason`、`label.route`、`label.noReason`、`label.expand`/`label.collapse`）。

## 2.21.0 — 投影架构

**改动**

- 新增 Host 侧投影单元 `goal-iteration`（`stateVersion: 1`、`wire.summary: false`）：`foldRounds` 折叠出 `{goalId, objective, roundsStarted, turn, rounds[]}`，`roundsView` 只下发当前目标的轮序号、所属 turn、mode、结束原因、是否落地、判决——**不下发目标正文**。派生的 `landed` 在折叠里算死：本轮结束被审计过、且目标的 objective 确实被改写，才算这一轮落地。
- 折叠 **引用稳定**：无关事件返回原对象（宿主靠 `Object.is` 判断「没动」），视图再用 `WeakMap` 缓存，同一份 state 永远是同一个 view 对象。两个 schema 的 `parse` 都是宽容归一化器、**永不抛**——一个抛在 `restore()` 里（无 try/catch）会让整个会话恢复崩掉，另一个抛在每次视图读取里。
- 浏览器侧整段收窄：删掉 `goal-iteration-round` Definition、`lastRound` 镜像、`objectiveOf` 正则（原来靠正则从宿主注入的目标文本里抠轮号）。现在只剩 `goal-iteration-end` 一个 Definition（`match: 'turn/end'`，节点只写 `{turn}`），行完全由 `useProjection('goal')` + `useProjection('goal-iteration')` 画出来。
- Host 侧审计改读投影：`roundFacts` 给出「最新一轮」「这个 turn 是不是目标轮」「这一轮怎么结束的」，`maybeVerify` 与 `applyVerdict` 都走它；`sessionProjections` 缺失或投影不可用时逐项退回事件扫描，插件在旧宿主上照旧工作。

## 2.20.0 — 恢复闭环

**修复**

- 恢复后第一轮不再空转。人点播放（`goal/changed` 的 `resume`）时，若目标里还留着停机标记，插件把它归一化：`stalled`/`budget` 回到真实的焦点，`stopped`/`error` 把账本变成焦点（`逐条销账：…`），并丢掉已经展示过的【上轮判决】段。人自己改写过的目标（无标记）一个字都不动。
- 预算同源。`create` 时把宿主的 `maxGoalRounds` 对齐成插件配置的 `maxRounds`：宿主注入的 `Round: n/M` 与本插件的「预算用尽」从此是同一个 M（此前宿主默认 256，插件按 8 收敛，两边会在不同时刻收工）。`edit` 对 `activation` 中性，不会把 armed 打成 disarmed。

**卫生**

- 108 条测试（2.19.0 为 95）。新增 `tests/projection.test.mjs`：折叠、落地、判决归属、视图缓存与 schema 宽容、真实四轮流折叠、恢复归一化与预算对齐、审计读投影。

## 2.19.0 — 卫生与正确性

**修复**

- 停机 edit 不再计入停滞窗口。插件停下目标时写的那次 `edit`（预算用尽 / 停滞 / 验证器失败）此前被 `goalHistory` 当成一次判决，人提高预算点播放后第一轮判决就会撞上停滞。`parkedObjective` 认四种停机标记（`PARK`），写入与读取共用一张表。
- 配置页「已保存」的绿字此前从未生效：`--gi-done` 只定义在行上，配置页拿不到。状态三色提到 row/cfg 共用规则。
- 两个主题别名拼错（`--dsw-alias-bg-l2`、`--dsw-alias-state-warning-primary`，宿主里不存在），一直在吃 fallback；改为 `bg-layer-2`、`state-warn-primary`。`client.test.mjs` 现在把别名全集钉在宿主清单上，并禁止 fallback 之外的裸 hex（仅 `#fff`/`#000` 这种 artwork 留下）。
- 落地判据里「审计过」与宿主同一谓词：`interrupted`（宿主重启截断）和 `forked` 的轮是**被审计**的，此前按 `ended === 'completed'` 会把它们误判为未审计。六种结束原因各自的归宿钉在测试表里。

**改动**

- 系统提示段按 agent 注册（`agent.ctx.systemPrompt.section`，`text` 为函数），有 active 目标才出现，否则空串省略——没有目标的普通会话不再带「目标模式」规则。`apply` 时补注册已存活的 agent，`agent/created` 增、`agent/disposed` 删，disposer 两头都留。
- 验证器输入去双写：每次工具调用只从 `tool/call` 事件来（assistant 消息里的 tool-call 块不再渲染；真实会话 44 块对 44 事件零孤儿）；轮末自述单独成段，从证据里剔除（`lastAssistantMessage` 给出 seq）。
- 诊断文件轮转：超过 `diagMaxBytes`（默认 5 MB）丢掉旧的一半；每行带 `session`。
- `engines.dsh: ">=0.2.2-rc.5 <0.3.0"`。
- 新增用户向 [docs/PLUGIN.md](docs/PLUGIN.md)，插件页的「详情」指向它（此前指向维护者的 DETAIL.md）。

**卫生**

- 删 `label.finished`（死 key）、round state 的 `seq`（没人读）、`--gi-strong`（没人用）、`blocksText` 的 tool-call 分支。
- README「那一行」节重写（位置 `turn/end.seq + 0.2`、每轮一行、已迭代的两个事实），client.js 头注释同步。
- `tools/replay.mjs`、`tools/assemble.mjs` 脱敏入库；`tests/fixtures/stream-park-resume.jsonl` 脱敏样例，fixture 回放进测试。
- 95 条测试（2.18.3 为 83）。

## 2.18.3 — 落地判据收紧

- `landed` 只认本轮自己的审计：`turn/end` 的 `reason.kind` 随 record 存进 `data.ended`，被人停下的轮不再和下一轮一起显示「已迭代」。
- 文档 FLOW / DESIGN / DETAIL 同步；83 条测试。

## 2.18.2 — 分隔行落点

- 根因：`ConversationViewNode` 缺 `anchorSeq`（NaN 排序）和 `groupTree`（被折进过程成员）。修复：`anchorSeq: turn/end.seq + 0.2`、`groupTree: 'turn'`；`contextSnapshot` 没有 `startSeq`，seq 从 `context.start.event.seq` 取。真实 DSH 窗口操控屏幕验证通过。
