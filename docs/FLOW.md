# 目标自迭代的真实流程

这份文档只讲宿主的既有机制：目标怎么被创建、谁开下一轮、每一轮的边界在哪、插件只能在哪些缝里动手。凡是写「实测」的地方都有会话日志里的 seq 作证。

> **2.36.1 异步边界**：每次发起新的模型请求前重新确认当轮效力。人工暂停、撤权或变更范围后不能继续派发；过期结果不递交。

> **2.36.0 续轮路径**：只在原本要选择续轮或因停滞停车时比较同一冻结要求的可核验增量。真实增长可继续剩余范围；复读、无关改动或回退不能延长预算。验收与进展是两条路径，进展不产生通过判词，也不替代人工确认。

> **2.35.0 完成路径**：轮末同步收回续轮权，再进入审计；判决、补证或人工确认均不可越过目标/修订校验和最终证据检查。过期判决无权改写人工编辑的新目标。后文中的历史例子按当时版本阅读。

## 一、三个参与方

| 参与方 | 位置 | 职责 |
| --- | --- | --- |
| `ctx.goals`（dsh-goal） | 宿主 | 目标状态机。`create` / `edit` / `pause` / `resume` / `complete` / `block` / `clear`，每次改动写一条 `goal/change` 事件 |
| goal-round-driver | 宿主 | 在 agent 空闲时自动开下一轮：生成带 `source.kind='goal'` 的用户消息塞进 inbox |
| tool-goal | 宿主 | 模型可见的 `get_goal` / `create_goal` / `update_goal`，并做权限校验 |
| 本插件 | 插件 | 在 turn 之间接手「完成权」：拦自判完成、跑验证器、改写目标、决定是否续轮；并在对话流里画那一行 |

## 二、一条 `/目标` 的真实时序

实测（两个独立会话完全一致）：

```
seq 4   command/run  name=goal        ← 人敲下 /目标 …
seq 5   goal/change  op=create rev=1 roundsStarted=0 phase=active
seq 8   turn/start   turn=1
seq 12  USER(goal)   round=1 rev=1    ← 驱动生成的 <goal_round> 消息，落在第 1 轮内部
seq 37  turn/end     turn=1 reason=completed
seq 38  goal/change  op=complete rev=2 roundsStarted=1 phase=complete
```

三个必须记住的结论：

1. **`/目标` 不是一轮对话，它只是一条命令**。命令处理器直接 create 目标，然后才开 turn。
2. **第 1 轮就是第 1 个自迭代轮**（`round=1`）。宿主没有「人写的首轮」这种东西——人写的那句话只进了 `command/run` 的 args。
3. **goal 源的用户消息在 `turn/start` 之后**（seq 8 → seq 12）。所以想画在「这一轮开始之前」，锚点必须取 `turn/start.seq`，不能取消息自己的 seq。

`create_goal` 工具是另一条入口：人在对话里说「帮我做 X」，模型在当轮内调 `create_goal`。这种情况下第 1 轮是人的 turn，`round=1` 落在第 2 轮。2.20 起两条入口都在建目标后立刻被插件 `edit({maxGoalRounds})` 对齐预算（`create_goal` 这条还要再经过一次第 0 轮的审计改写），所以第 1 轮的消息 revision 已经不是 1——**revision 从此不再说明「目标被改写过」**，行上什么都不按 revision 判：落地只看 objective 比对加「本轮被审计过」，首轮也不按轮号特判。2.28.8 起，投影在初始人类 turn 的 `turn/end` 补一条 `round: 0`（只在这一轮尚未开 goal round 时登记），单轮直接收口时用它显示「目标无需迭代」；`/目标` 先 create 再开 turn，不会生成 round 0，一旦 `create_goal` 开了 goal round，round 0 也不再画。2.28.9 起，前端只认 `active` / `paused` / `blocked` / `complete` 四种目标相位；目标投影缺失、相位缺失或非法、目标 id 为空或与轮投影对不上时一律不画，非目标会话即使残留旧轮数据也不会出现「目标已迭代 / 目标无需迭代」。

## 三、一轮自迭代的闭环

```
turn N 结束
  → turn/end 事件（插件在此同步 disarm，抢在驱动看到 idle 之前）
  → agent 空闲（status=idle），驱动 requestDrive
      → drivable()? phase==='active' && activation==='armed'
         （被 disarm 了 → 不开轮，把决定权留给插件）
  → 插件跑验证器（拿本轮的产物、TODO、被移除待办、历次改写当证据，对照锚点审计）
      2.29 起先立合同：第一次审计只把锚点 + 【目标说明】交给独立模型，拆出 requirements / critical / blocking 歧义；
      合同冻结在 sidecar，之后每轮复用；发现漏项只能报 contractGap，Host 重生成一次，不允许判决阶段加要求
      Host 先按 tool call、PTC 调用与当前磁盘生成产物清单；验证器可调 list_artifacts / read_artifact 核对文本/HTML/DOCX/PPTX/XLSX，且在多模态路由下可直接查看图片并通过 officeKit 渲染 PDF/Office 页面，relevant 产物必须逐个核验，passed:true 还要过 Host 的 gateVerdict
      回复必须同时满足：JSON 可解析、anchorHits 至少一条逐字出现在锚点里、criteria 覆盖合同全部 critical
      不满足 → 同一路由带着补充要求再问一次 → 仍不满足 → 视同验证器坏
  → 判决：
     passed 且所有 critical met、账本空、无 blocking 歧义 → goals.complete → 目标收工，不再有下一轮
     passed 但 Host 门发现证据缺口（目标已达成） → 同快照一次 closure：
        补读缺失文本产物 / 核对 artifactRefs / 重判同一目标
        closure 成功 → goals.complete
        closure 判定目标未达成 → 用其 criteria/ledger 走正常续轮或停机
        closure 失败 / 超时 → park「目标已达成 · 证据待补」，不 resume、不占新轮
        图片/二进制缺口 → park「目标已达成 · 待人工确认」
     未通过 + 有焦点      → goals.edit（改写 objective：锚点 + 目标说明 + 账本 + 焦点[+预算提示] + 验收）
                            goals.resume（重新 arm）
                            → 驱动看到 revision 变化 → 再次 requestDrive
                            → round = roundsStarted + 1
                            → 生成 <goal_round> 消息 → 下一轮开始
     未通过 + 无焦点 / 预算尽 / 停滞 → goals.edit（写回账本 + 提示）→ goals.pause → 等人
     验证器坏            → goals.pause → 等人；恢复后重审同一轮
```

`<goal_round>` 的内容由宿主渲染，长这样：

```
<goal_round>
Objective: "<目标全文>"
Round: 3/256

Continue working toward the objective in this same session. …
</goal_round>
```

也就是说**宿主本身每轮都把目标重新讲一遍**；插件要做的不是「让模型看到目标」，而是**让目标本身在轮与轮之间被改写**（锚点不动、焦点往前推），并接管「能不能收工」的判决。

## 四、四个变量，谁能改谁

| 变量 | 含义 | 改变时机 |
| --- | --- | --- |
| `phase` | `active` / `paused` / `blocked` / `complete` | `create`→active；`pause`→paused；`resume`→active；`complete`→complete；`block`→blocked |
| `activation` | 进程内的「能不能自动续轮」 | `create`/`resume`→armed；`pause`/`complete`/`block`/`clear`→disarmed；`edit` **保持原值**；`disarm()` 只改这个 |
| `revision` | 每次 durable 改动 +1 | create=1，之后每个动作 +1（`edit`、`resume`、`complete`、`block` 各 +1） |
| `roundsStarted` | 已经开了几轮 | **只由 goal 源的 `user/message` 推进**，一次 +1，别的动作都原样保留 |

`activation` 还有个隐藏规则：**任何不是本服务发起的 `goal/change` 都会把它重置为 disarmed**。所以外部改写目标不会留下自动续轮的授权。

## 五、硬不变量（违反就是投影故障）

来自 `dsh-goal/src/fold.ts` 的严格折叠，逐条都是 throw：

1. **`round` 必须严格等于 `roundsStarted + 1`**，不能跳号、不能重号。
2. **`source.revision` 必须等于当前 goal 的 revision**。所以「先 edit 再开轮」的窗口里，消息必须用 edit 之后的新 revision。
3. **goal 源消息只能出现在 `phase === 'active'` 的时候**。目标 complete 之后再冒出一条 goal 源消息，整个 goal 投影直接进 `failure`。
4. **`round` 不能超过 `maxGoalRounds`**（宿主默认 256；2.20 起插件在 `create` 时把它对齐成自己的 `maxRounds`，所以 `Round: n/M` 的 M 就是插件预算）。
5. `resume` 在 **`phase==='active'` 且 `activation==='armed'`** 时直接抛 `GOAL_INVALID_TRANSITION`；**`roundsStarted >= maxGoalRounds` 时也抛，活体和回放两处都抛**（`index.ts` 的 `resume` 与 `fold.ts` 的 `validateSnapshotTransition`），而 UI 没有任何改上限的出口——所以插件的目标上限永远不能压到已用轮数以下，预算用尽停机时还要留一轮余量，否则一停就再也点不动。
6. `edit` 不能改 phase，且要求当前 phase 与 blockedReason 原样保留；`objective` 与 `maxGoalRounds` 只有 `edit` 能改。

第 5 条决定了插件的动作顺序：**必须先 disarm 再 edit，最后 resume**。跳过 disarm 直接 edit + resume 会撞上「已经 active 且 armed」。它也决定了预算对齐的边界：目标上限向配置跟进，但不低于 `roundsStarted`。

## 六、插件能动的三处缝

| 缝 | 位置 | 用途 |
| --- | --- | --- |
| `turn/end` | 同步钩子 | 抢在驱动看到 idle 之前 disarm，把续轮权拿到自己手里 |
| `tools.guard`（`update_goal`） | 工具调用前 | 拦模型的 `complete` / `pause`，把完成权从执行模型手里拿走；`blocked` 放行（它本来就是「我卡住了」的信号） |
| `goal/changed` | 事件 | 观察目标被谁改成了什么；也在这里改两件不属于自己的事：目标上限向配置的 `maxRounds` 跟进（`create` 必对齐；`resume` 时人调大了数字也在这里跟进），`resume` 时把目标里残留的停机标记归一化——两者合成同一笔 edit |

`turn/end` 里还有两条必须遵守的：`reason.kind === 'aborted' | 'max-tokens' | 'error'` 时**不审计**（那不是我刚干完的活）；同一条 turn 只能审计一次。

2.28.3 起，`turn/end` 只做同步预检并把验证登记为 pending；真正的启动点是 `agent/status` 的 `idle` 转换。插件用 `prepend` 先于 goal round driver 把 pending 交给 `agent.runMaintenance`，所以 `agent.whenIdle()` 会一直等到验证结束：headless runner 的 `whenIdle` → `sessions.flush` → `io.exit` 都排在验证之后，不再出现 `ctx.llm` / `ctx.goals` 的 `inactive context`。driver 同一次 idle 里的 `requestDrive` 看到目标已被 disarm，不会抢开下一轮；验证完成后 `resume` 才重新 arm。判决为 iterate 时，验证器会等到下一轮 goal message 进入 `inbox.nextTurn` 才结束 maintenance；随后 `runMaintenance` 的 wake latch 直接启动下一轮，headless 的 `whenIdle` 继续等待，不会在 `resume` 与 reservation 之间退出。

## 七、那一行该画在哪、什么时候画

### 位置：由三个字段决定，缺一个就飘

这是一个踩了很久的坑，记在这里免得再犯。对话流（`conversation.chat.flow`）对每个节点按 **`anchorSeq`** 排序——一个浮点数；并用 **`groupTree`** 决定它在不在这一轮的过程折叠里。宿主自己的一轮（`turn/end` 的 seq 记作 N）是这样铺的：

| 节点 | anchorSeq | groupTree |
|---|---|---|
| 「继续执行目标」条（turn-process） | `turn/start.seq − 0.1` | `turn` |
| max-tokens 提示 | `N + 0.05` | — |
| 「已完成」页脚（turn-tail） | `N + 0.1` | `turn` |
| **本插件的行** | **`N + 0.2`** | **`turn`** |

- **`anchorSeq` 缺失** → 比较器算出 `NaN` → 节点落在比较器碰巧留下的位置。2.18.1 及之前就是这个状态：两行都叠在「12:04」那条框下面，连 seq 4 的 `goal` 命令行都被甩到了会话末尾。
- **`groupTree` 缺失** → 节点加入它周围的 step run，成为过程成员：轮次折叠时和工具一起被藏起来；轮次中止时过程展开，它就贴在框下面——这就是「位置不对」在屏幕上的样子。
- **`location`** 仍由引擎给：节点 start 在 `turn/end` 上，`resolve()` 把它归为 `{ kind: 'turn', turn }`。它决定行属于哪一轮，不决定行在轮内的哪一处。

所以 2.21 起插件只注册**一个** Definition：`goal-iteration-end` 认 `turn/end`，`start()` 只返回 `{ turn }`（不是合法轮次返回 `{ silent: true }`），`buildViewNode` 只写 `anchorSeq: start.event.seq + 0.2`、`groupTree: 'turn'`。行的内容不再靠 Definition 一路带着走——Definition 在浏览器侧跑，`start` 拿到的 context 快照里**没有 projections**，它读不到 Host 的折叠结果。数据由组件自己用 `useProjection('goal')` + `useProjection('goal-iteration')` 取。

投影单元 `goal-iteration` 在 Host 侧注册（`ctx.sessionProjections.register`，随 fiber 清理），`stateVersion: 2`、`wire.summary: false`（会话列表不付这份钱）。`apply` 是纯折叠 `foldRounds`：goal 源消息开出新轮（`round` / `turn`）、有目标时 `turn/start` 推进 `turn`（无目标会话原样返回，不然每轮都会让宿主往浏览器推一次视图）、`turn/end` 写这一轮的 `ended`（没有 `reason.kind` 就不动）、`goal/change` 更新 `objective` 与 `roundsStarted` 并在 `edit`/`complete` 时把判决挂到等它的那一轮上。`wire.view` 只下发 `{ goalId, roundsStarted, rounds: [{round, turn, ended, landed, verdict}] }`——**没有 objective 正文**，`landed` 在折叠里就算死了。两条必须守住的规矩：无关事件返回**原对象**（宿主靠 `Object.is` 判断「没动」），`viewSchema.parse` 容错；损坏的持久状态则由 `stateSchema.parse` 拒收，rc.4 跳过坏检查点后从日志恢复。

注意 `buildViewNode` 收到的 context 快照只有 `key / kind / id / matches / start / state / current`，**没有 `startSeq`**——seq 要从 `context.start.event.seq` 取。

两个实现细节，写错一个就整片不显示：

- **`start` 的签名是 `start(context, match, reader)`**，reader 是**第三个**参数。从第一个参数上取 `previous` 会拿到 context 快照，`previous is not a function` 直接抛。
- **`start` 不许返回 `undefined`**：assembler 用 `requireState` 包着，`undefined` 会被当成错误抛出。没有记录的 turn 返回 `{ silent: true }`，`buildViewNode` 见到 `silent` 就不产节点。

第三条同样致命，而且它发生在注册那一刻：**`target` 与 `buildViewNode` 必须同时声明**。只写 `target` 不写 `buildViewNode`（或者反过来），`events.register` 当场抛 `must declare target and buildViewNode together`，后面的 Definition 和 slot 全都注册不上——表现就是这一行连同它的配置页一起消失。只记录的 Definition 两个都不写。

第四条，关于「一行还是每轮一行」：**每结束一轮，就在那一轮的 `turn/end` 上留一行，历史全部保留**。一行只画在「最近结束的轮」上，会让滚动上去的历史全是空白——上面明明有三轮，只有最后一行有字，人读到的是「目标只迭代过一次」。而且位置会漂：轮 N 结束、轮 N+1 正在跑时，如果按「最新开始的轮」判断，轮 N+1 还没结束、没有行，屏幕就空着；等它结束时行又跑到框下面去了。按「这一轮自己的 `turn/end`」画，位置天然稳定——每行都落在自己那一轮的全部产物之后、下一轮 `继续执行目标` 条之前。

### 状态：一张表，一个纯函数，查一次

判定不再散在组件里写 if。三个输入，一张表：

| 输入 | 含义 |
|---|---|
| `phase` | 目标的现行阶段：`active` / `paused` / `blocked` / `complete` |
| `landed` | **这一轮的判决是否已经落地**，两个事实缺一不可：① 这一轮自己的 turn 被审计过——不是 `aborted` / `max-tokens` / `error` 结束的（宿主不审这三种；`interrupted` 与 `forked` 照审，这是重启后目标能自己接上的原因），而审计是唯一会改写 objective 的东西；② 审计落地时目标的 `objective` 确实被改写了。折叠在判决落下时把 `landed` 记在轮上，旧 checkpoint 没有这个字段才退回「与当前 objective 比较」。浏览器只读 `round.landed`。没被审计的轮，无论后面的轮把 objective 改成什么，都不可能「落地」 |
| `newest` | 这一轮是不是最新开始的轮（`roundsStarted === round`）。暂停 / 受阻 / 收尾只在这一行说一次；被中止、判决没落地的中间轮不画 |

| landed | newest | phase | roundsStarted | verdict.kind | 这一行 |
|---|---|---|---|---|---|
| 任意 | 是 | complete | ≥ 2（`/目标`；`create_goal` 有 round 0 时为 ≥ 1） | 任意 | 目标已完成（带「共 N 轮 · 账本已清」） |
| 任意 | 是 | complete | 1（`/目标`；`create_goal` 有 round 0 时为 0） | 任意 | 目标无需迭代（单轮直接收口，没有下一轮） |
| 任意 | 是 | paused | 任意 | `stopped` / `broken` | 目标已暂停（`broken` 时带副标题「目标发生错误」） |
| 是 | 任意 | 其余 | 任意 | 其余 | 目标已迭代（最新轮 complete / 停机暂停时由上三行接管） |
| 否 | 否 | 任意 | 任意 | 任意 | 不画 |
| 否 | 是 | paused | 任意 | 任意 | 目标已暂停（`broken` 时带副标题「目标发生错误」） |
| 否 | 是 | blocked | 任意 | 任意 | 目标受阻 |
| 否 | 是 | active | 任意 | 任意 | 目标自迭代（扫光） |

`create_goal` 有 round 0 时，上表的 `roundsStarted` 判据整体左移一位：0 是「没有开 goal round」→ 无需迭代，≥1 是「真的迭代过」→ 已完成；行选择在当前 turn 没有 goal round、`roundsStarted=0`、`goalRounds` 为空且 `phase` 为 `complete` / `paused` / `blocked` 时使用 round 0（使首轮即收口或首轮即暂停都能展示对应行），多轮 `create_goal` 的人类首轮仍然不画。

**首轮没有特例。** `/目标` 的第 1 轮结束后审计一出就是「目标自迭代」，落地切「目标已迭代」，然后才开第 2 轮——第 2 轮「继续执行目标」条上面那一行就是首轮的；第 N 轮的行永远在第 N 轮内容末尾、第 N+1 轮条的正上方。2.23.1 曾把首轮的两种迭代字样都禁掉（当时主人原话「首轮就有那一行 → 不对」），结果第 2 轮条上面空着、第 3 轮条上面才有行，看上去像少了一轮；2.24.1 撤回这条，投影里的 `mode` 字段随之删除。

**为什么是「objective 比对 + 审计过」而不是别的**：此前试过三种「间接证据」都被真实流回放证伪——`revision` 在每一次持久变更上都 +1，包括这一轮自己结束后的 pause 和 complete，拿它当落地会把「本轮验证失败被暂停」读成「已迭代」；`roundsStarted > round` 在「手动中止 + 手动恢复」开的下一轮上也成立，被中止的轮会被判落地；`revision` 差 ≥2（edit + resume）在 r2 被中止、r1 曾 edit 过的会话里也成立。objective 是唯一一个**只有审计会改**的字段，而审计不跑在被人停下 / 被 max-tokens 截断 / 出错的轮上——所以单看 objective 还不够：r2 被手动中止、r3 在同一句话上手动恢复，r3 的审计改写 objective 之后，r2 也会「看见」目标变了。加上「这一轮被审计过」（`ended` 非空且不在 `aborted` / `max-tokens` / `error` 里，与 `logic.js` 的 `isBrokenReason` 同一组三种），每一次落地就只属于产生它的那一轮的审计。

代码里就是 `resolveRow(phase, landed, newest, roundsStarted, iterated, verdictKind)` 一个纯函数配一张 `LOOK` 表（词与 data 属性），`Divider` 只负责渲染。改语义改表，不在组件里加分支；`tests/client.test.mjs` 里有一条测试把整张表逐格走一遍。判决文案由 `verdict.kind` 查 `VERDICT_LOOK`（通过 / 未通过 / 停机 / 验证器故障），行里的「目标发生错误」副标题也认这个 kind，不再 grep 目标文本。

一句话：**这一行说的是这一轮的判决落地了没有；目标停没停，看 `phase`；是不是最新一轮，看 `newest`；目标有没有真的迭代过，看 `roundsStarted`（`create_goal` 有 round 0 时门槛是 1，否则是 2）。**

## 八、目标收尾的那一行

收口不是第二种行：目标 `complete` 后，最新轮不再停在「目标已迭代」。这个目标真的迭代过（`/目标` 看 `roundsStarted ≥ 2`；`create_goal` 有 round 0 后看 `roundsStarted ≥ 1`）时，最新轮改说「目标已完成」，末尾带「共 N 轮 · 账本已清」作为收据；更早的落地轮仍是「目标已迭代」，因为那正是它们真实做过的事。只有单轮目标直接收口、没有开 goal round（`/目标` 的 `roundsStarted = 1`，或 `create_goal` 的 `roundsStarted = 0` + round 0）才说「目标无需迭代」，它没有迭代史。两种情况都写在原来那一行上，不另起一行。

## 九、预算与停滞

宿主不知道插件设的 `maxRounds`——2.20 起这个不对称被抹掉了：`create` 时插件把宿主的 `maxGoalRounds` 用 `goals.edit` 对齐成同一个 M（`edit` 对 `activation` 中性，不会把 armed 打成 disarmed），宿主注入的 `Round: 3/8` 与插件写进目标的「第 3 / 8 轮」从此是一个数。预算本身仍要写进**目标本身**：`composeObjective` 的 `notice` 行放在焦点上方，宿主每轮 `<goal_round>` 把目标全文念给执行模型。

目标上限向配置跟进的规则（`budgetPatch`，2.28.2）：`create_goal` 显式给的 `max_goal_rounds` 优先保留；只有仍带宿主默认 `256` 的目标在 `create` 时对齐到配置；之后每次 `resume` 与每次审计开头都比对一次，配置比目标上限小就下压，但**永远不低于已用轮数**——宿主的 `resume` 在 `roundsStarted >= maxGoalRounds` 时活体和回放都抛，UI 又没有改上限的出口，压下去就再也点不动。配置比目标上限大时不再改写一个正在跑的小上限；只有这个插件因预算停机、人把数字调大后点播放，`resume` 才把上限抬到新配置。反过来，用满停机时 `parkPatch` 会在同一笔 `edit` 里给目标留一轮余量（`roundsStarted + 1`，正常停机与验证器崩溃两条路径都走它），所以「预算用完」之后：把数字调大再点播放 → `resume` 时上限跟进、立刻按新预算续跑；不调数字直接点播放 → 恰好多跑一轮（`Round: 9/9`）再停。停机期间宿主自己的目标条会显示 `8/9`，那一位就是留给播放键的余量。

- 剩 2 轮：`（预算：还剩 2 轮（下一轮是第 N / M 轮），请开始收口，不要再铺新的面）`
- 剩 1 轮：`（预算：下一轮是最后一轮（第 N / M 轮），本轮请收口，缺口如实写进自述）`
- 用满：停下，`（预算用尽：已用满 M 轮，停在这里等人接手）`，同时目标上限留一轮余量

停滞同理：`goalHistory` 从 `edit` 事件重建历次 `{焦点, 账本}`，但插件自己停下目标时写的那次 `edit`（焦点段以 `PARK` 停机标记开头，`parkedObjective` 识别）**不算一次判决**，不进历史——否则人提高预算点播放后，第一轮判决就会撞上停滞窗口；账本连续 `stallRounds` 次没变 → 停下，`（停滞：账本已连续 N 轮无变化，前几轮的焦点一项都没推进，需人决定方向）`。验证器输入里会提前一轮出现【停滞警告】要求换方向。

## 十、停下时留下什么

各类停下（无 focus / 预算尽 / 停滞 / 合同歧义或判据异议 / 证据或视觉缺口 / 验证器坏）全部 `pause`，不 `block`：

| 停下原因 | 写回目标的内容 | 用户看到 |
| --- | --- | --- |
| 无 focus | 账本 + 「（已停下，等人接手：上面这些就是要接着做的）」 | GoalBar 黄色待继续 |
| 预算用尽 | 账本 + notice + 验证器想走的下一步 | 同上 |
| 停滞 | 账本 + notice + 验证器想走的下一步 | 同上 |
| 合同歧义 / 判据异议 | 保留账本 + 待确认问题 notice（对话回复后点播放自动并入锚点重建合同） | 同上 |
| 证据 / 视觉待人工确认 | 目标已达成提示 + 缺失证据或视觉缺口说明 | 同上 |
| 验证器坏 | 保留账本 + `PARK.verifier` / `PARK.error` + `verdict: broken` | 同上（行带「目标发生错误」）；点播放后重审同一轮 |

以上四种都会在目标里留下**对应那一种**的停机标记。2.20 起恢复（`resume`）时插件认这些标记并把它们抹掉：`stalled` / `budget` 的焦点本来就是下一步，原样留下；`stopped` / `error` 没有可信的下一步，就把账本变成焦点（`逐条销账：…`，让人接手时知道第一件事是逐条处理这些）。人自己改写的目标没有标记，恢复时一个字都不动。

`block` 只在一种情况下出现：执行模型自己调 `update_goal blocked`。那是它的诚实信号，插件不审计那一轮，前端画红色「目标受阻」。
