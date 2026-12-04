# dsh-goal-iteration

给 DSH 原生目标模式装上目标自迭代：锚点不动、账本只靠证据销、焦点逐轮锐化、轮末独立验证，未通过自动续轮，通过才收工；预算尽或方向停滞前先收口，绝不留半截工程。

解决的不是「判完成」，而是「目标指导性逐轮衰减」——用户给了总目标，每轮只完成一小块，几轮之后目标已经没人记得原来要什么了。

## 最近更新

**2.30.1**

- 宣传图换成 2.30 的一套四张竖版；功能和 2.30.0 相同。

**2.30.0**

- 执行时看到的【验收】和最后检查用的清单是同一份，不会按两套标准判。
- 目标暂停时，没做完的清单不会消失；恢复后接着做，暂停也不会自己又跑起来。
- 从第二轮开始会记得上一轮做过什么；上一轮做好的东西被弄坏，会点名提醒。
- 连续几轮没有实质进展，或剩余轮数不够做完关键要求时，会更早提醒。
- 某条验收从目标原话里判断不了时，会停下来问人，不硬猜、不耗光预算。
- 两轮目标的记录不会再只记住后一轮，第二轮能正确看到第一轮的结果。

完整记录见 [CHANGELOG.md](CHANGELOG.md)。

## 宣传图

四张 2.30 竖版宣传图同时收进 npm 包（`promo/douyin-230/*.png`）和 GitHub 仓库；下面用 GitHub 固定版本图床引用，避免插件市场把 jsDelivr 图当成站外图过滤。图源说明见 `promo/README.md`。

| 迭代不失忆 | 上一轮，这一轮算数 |
| --- | --- |
| ![迭代不失忆](https://raw.githubusercontent.com/xiaobaga281/dsh-goal-iteration/v2.30.1/promo/douyin-230/01-cover.png) | ![上一轮，这一轮算数](https://raw.githubusercontent.com/xiaobaga281/dsh-goal-iteration/v2.30.1/promo/douyin-230/02-mechanism.png) |

| 暂停，不是失败 | 不是多跑，是少错 |
| --- | --- |
| ![暂停，不是失败](https://raw.githubusercontent.com/xiaobaga281/dsh-goal-iteration/v2.30.1/promo/douyin-230/03-ui.png) | ![不是多跑，是少错](https://raw.githubusercontent.com/xiaobaga281/dsh-goal-iteration/v2.30.1/promo/douyin-230/04-contrast.png) |

## 机制

**1. 目标是六段式文档，锚点逐字不改**

目标 objective 被写成固定结构，每次改写都整体重写，锚点段原样搬运；执行模型创建目标时写的摘要不再冒充锚点，而是退到 `【目标说明】`：

```
【锚点】
做一个精美精致的、自行车骑鹈鹕的 HTML 页面

【目标说明】
做一个可交互的 SVG 页面，鹈鹕骑在自行车上，结构完整

【上轮遗留】
1. 鹈鹕的喙和车把穿插关系还不对
2. 车链没有画

【本轮焦点】
（预算：还剩 2 轮（下一轮是第 3 / 4 轮），请开始收口，不要再铺新的面）
把车链和脚踏画出来，修喙与车把的穿插

【上轮判决】
未通过
对应锚点：自行车骑鹈鹕的 HTML 页面
链条只有轮廓，没有齿形；喙与车把仍互相穿插
[路由] deepseek/deepseek-chat

【验收】
1. 鹈鹕与自行车一眼可辨
2. 车架 / 链条 / 辐条结构完整
3. 光影与色温统一
```

- 锚点从该 goal 首个 `create` 之前的人类消息取（2.29；旧目标回退到 create objective 首段），之后任何 `edit` 都不会碰到它；`composeObjective` 写回时锚点全文写入，**永不截断**。若整段锚点（含标题行）本身超过 `maxObjectiveChars`，或按预算截断会改到锚点，整份目标会保留并可能超出这个预算，由宿主自己的上限决定是否接受；插件不会为了凑预算偷偷改掉用户的话。旧目标里已有的 `【锚点·逐字不改】` 仍兼容读取，新写入一律用 `【锚点】`。
- **锚点来自人，不来自模型摘要**（2.29）：`create_goal` 前最近的人类消息（连续「继续 / 按这个」会向前回溯到上一条真实目标）会写成 `AnchorSnapshot` sidecar；`create_goal.objective` 里模型原来那段摘要退为 `【目标说明】`，只在理解指代时参考，与锚点冲突时以锚点为准。sidecar 丢失时从 create objective 回退，旧目标第一次审计时补建。
- **账本只增不减**：验证器每轮逐条结算上轮遗留，只有证据能销一条；验证器漏写账本时代码退回目标上原有的那份，绝不凭空销账。账本放不下时溢出条目压成一行「另有 N 条未逐条列出」，计数不会丢。
- **【验收】由合同派生**（2.30）：执行模型看不到合同，它只读得到这一段，所以这一段不能由验证器自己维护——两边各看一份判据，就会出现「执行模型朝 A 干、验证器按 B 判」的假失败。验证器写的 `rN｜措辞` 保留它更精确的措辞，合同外的 id 一律丢弃，验证器漏写的条目由 Host 用合同原文补齐；顺序是 critical 优先、组内按合同顺序，轮与轮之间不抖。
- 焦点段上面可以有一行提示（预算、停滞），宿主每轮把目标全文念给执行模型，所以执行模型和验证器看到的是同一份预算。
- **缺口比预算宽时提前说**（2.30）：`maxRounds` 是个常数，与合同有多少条 critical 无关——10 条 critical 配 8 轮结构上做不完，而「收口」提示只在剩 2 轮才出现。现在只要未满足的 critical 条数**多于**剩余轮数，执行模型的目标里就多一行「合同还有 N 条关键要求未满足…能一起做的合并做」，验证器输入里对应多一段【缺口与预算】。纯提示层，不改上限，也不改任何判定。
- 判决段记录**上一轮**的判决（通过 / 未通过 / 停机 / 验证器故障 + 对照过的锚点条款 + 理由 + 路由，四行以内），是给人看的：点开对话流那一行就能读到，不必翻诊断文件。它不参与下一轮的执行指令，只有焦点段是。
- **判决必须点名锚点条款**（2.24）：验证器输出 `anchorHits`，逐字引用锚点原文中本轮证据对照过的片段；运行时逐条核对，**一条都对不上就当这次判决没有发生**（同路由再问一次，仍不行则按验证器故障停机）。写进目标的只保留逐字命中的条款——记录里只会有用户自己的话。本轮焦点对不上锚点任何一条，提示词要求验证器判 `passed:false`、留空焦点停机交人。
- 旧的三段式、四段式、五段式目标照样能解析（`parseObjective` 兼容）。

**2. 完成权从模型手里收回**

- 目标轮次内（goal 已 armed），`ctx.tools.guard` 拒绝 `update_goal` 的 `complete` / `pause`，模型看到失败原因后继续干活。`blocked` 放行——它本来就是「我卡住了」的诚实信号。
- `ctx.systemPrompt.section` 在开工前就声明这条规则，模型不会白试。这一段**按 agent 注册**（`agent.ctx.systemPrompt.section`），拼提示词时才决定文字：该会话有 active 目标才出现全文，否则为空串——宿主会自动省略空段，所以没有目标的普通会话一个字都不带。
- 因此 durable phase 一直是 `active`，goal id 与 revision 稳定，锚点不会因为「模型自己完成 → 只能 create 新 goal」而丢失。

**3. 轮末独立验证**

- 目标轮次 `turn/end` 时同步 `disarm`，抢在轮次驱动器看到 `idle` 之前，避免它带着旧目标排下一轮。
- **先立合同，再验收**（2.29）：第一次审计先用独立模型只读锚点和 `【目标说明】`，把目标拆成可逐条验收的 `GoalContract`——`goalReading`、`requirements`（每条带锚点逐字 `quote`、`critical`、需要什么证据）、`doneDefinition`、`blocking` 歧义。合同冻结在 `~/.dsh/goal-iteration-contracts/<goalId>.json`，后续轮复用，不在判决阶段边判边改。合同只收交付要求：锚点里关于 `create_goal` / `objective` / `max_goal_rounds` 的建目标机制说明不算验收项，也不会因为插件把 objective 改成六段式而判失败；文件覆盖、末尾换行、回答是否逐字这类实现细节，除非锚点明确要求，不当作 blocking 歧义。
- 独立验证器调用（默认带 `list_artifacts` / `read_artifact` 只读工具；路由不支持工具时降级为纯文本证据）拿到：锚点、目标说明、**目标合同**、上轮遗留、历次改写、执行模型自述、预算状态、本轮焦点、验收判据、TODO、**本轮中途被移除的待办**、本轮真实证据。
- 验证器按合同走：第零步读合同 → 结算遗留 → 按 requirement 逐条给 `criteria`（`met` / `unmet` / `unknown` + 证据）→ 判 `passed` → 写 `nextFocus` → 看预算 → 看方向。合同有 blocking 歧义时不猜、不迭代，直接停车问人。
- 返回严格 JSON（合同存在时 `criteria` / `ledger` 必填）：

```json
{"passed":false,"reason":"...","anchorHits":["逐字引用的锚点片段"],"criteria":[{"id":"r1","status":"met","evidence":"..."},{"id":"r2","status":"unmet","evidence":"..."}],"ledger":[{"text":"r2 还没做","criterionId":"r2","blocking":true}],"nextFocus":"...","nextFocusCriterion":"r2","acceptance":["..."],"missing":["..."]}
```

- 发现合同漏了锚点里的硬要求，验证器不能自己加要求续轮，只能返回 `{"contractGap":{"quote":"锚点原话","statement":"漏项","evidenceNeeded":"..."}}`；Host 作废本轮判决、重生成一次合同再问。每个锚点最多补一次，再漏就停车等人。合同有 blocking 歧义时先停车问人，停车会保留已有账本，回答后按播放继续。
- **判据无法核验时停车问人**（2.30）：某条要求按锚点根本无法核验（锚点没给判据、要求的是无法用产物证明的事）时，验证器返回 `{"criterionDispute":{"id":"r3","quote":"锚点原话","why":"..."}}`，Host 核对 id 在合同里、quote 逐字命中锚点、且这条要求**在完整跨轮轨迹里至少有一次被判过 `unmet`**（`unknown` 不算；最近一轮没写这条也不会丢掉更早的 `unmet`）后停车问人，并 `unsee` 让同一轮在回答后可以重审。停车会保留原账本，回答后不会把之前欠的活弄丢。没有这道出口，一条永远判不成立的要求会把预算耗光、账本永远不空。
- 判定规则：证据要能指到具体产物，「已完成」这类自述不算；TODO 未清不算通过；被移除但没标完成的待办视同未完成；**`left` 非空一律不算通过，代码层强制**，验证器写 `passed:true` 也会被改读为 fail。
- **合同门禁**（2.29）：`passed:true` 必须所有 `critical` requirement 都是 `met`、账本为空、没有 blocking 歧义；任何 `iterate` 的 `nextFocus` 必须绑定合同中一条 `unmet` 的 critical requirement，绑不上就清空焦点停车，避免「瞎指挥」。`ledger` 项必须绑定合同 criterion，不能凭空加账。
- **被门禁撤回的焦点不会谎报停机**（2.30）：门禁撤回焦点时给判决打上 `focusWithheld`，Host 据此分三种去向——只有一条 unmet critical 时改绑到它、账本非空时按账本兜底、都没有才真的停机。判决理由写的是实际发生的事（旧实现会在理由里说「已停下」然后照样续轮）。
- **跨轮 criterion 记忆与回归复查**（2.30）：每轮判决的 `criteria`（含 `evidence`）写进 `~/.dsh/goal-iteration-rounds/<goalId>.json`（按 `goalId` + `anchorHash` 校验，最多留 8 轮，**按被审的 turn 去重**——同一轮重审替换自己的条目，不同 turn 的两条都保留；`create_goal` 目标的人类轮与首个 goal round 的 round 号相同，按 round 去重会吞掉一整轮）。下一轮验证器输入新增「上一轮验收状态」，并被要求：本轮有产物写入时，上轮 `met` 的条目必须重读正文确认没被改坏。Host 侧同时比对：上轮 `met`、本轮不再 `met` 的条目在理由里点名「回归：rN」，诊断记 `regression`；**critical 回归会因该条未 met 被现有通过条件挡住，非 critical 回归只点名、不单独阻断通过**（合同只把 critical 当 pass 条件）。这比「最后两轮重读全部相关产物」更早、也更便宜地抓住「改 B 弄坏 A」。
- **判决里点名的文件得真的在**：`reason` 里的绝对路径（`D:\…`、以扩展名结尾的 `/…`）逐个 `existsSync`，缺一个就强制未通过，理由后附「引用路径不存在：…」。账本里的路径不查（那是「还欠」的清单），`./` 相对路径也不查（它按宿主 cwd 解析，会冤判）。
- **判决里点名的锚点条款得真的是锚点里的话**：`anchorHits` 逐条去空白后与锚点核对，改写的、编的都不算；全部对不上视同不可读判决——同一路由带着补充要求再问一次，还不行就停机，理由写明 `quoted no clause of the anchor`。
- 验证器输入按轮裁剪：第一轮没有「历次改写」段，没有待办时也没有 TODO 段，不留占位。

**4. 判决落地**

| 判决 | 动作 |
| --- | --- |
| `passed:true` 且账本为空 | `goals.complete`，目标收工 |
| `passed:false` + `nextFocus` | 写回账本 + 新焦点 + 验收 → `goals.resume`，下一轮自动开始 |
| `passed:false` + 空 `nextFocus` | 写回账本，`pause`，GoalBar 显示「待继续」 |
| 轮数用满 | 同上，焦点上方标「预算用尽」 |
| 账本连续 N 轮无变化 | 同上，焦点上方标「停滞」，并把验证器想走的下一步留在焦点里 |
| 连续 N 轮没有任何 requirement 变成 `met`（2.30） | 同上，焦点上方标「停滞」，理由写明是判据没推进而不是账本没动 |
| 验证器超时 / 坏 JSON / 没点名锚点 / 无路由 | `pause`；该轮**不**记为已审，用户点播放后会重审 |

最后两行是刻意选择：停下时必须留下账本，否则人接手时只看到一个暂停的目标和不知道从哪断的工程；验证器坏掉时如果自动续轮，表现和「插件没装」完全一样，等于白装。

**5. 验证器模型：配置优先，坏了回退**

- 先试配置的路由/模型；打不通（prepareCall 抛错或超时）就落到**这个会话自己正在用的模型**，回退成功照常判决。
- 坏路由在进程内记 10 分钟，期间直接走会话模型；过期自动重试，不用重启。
- 模型答了但不是 JSON、或答了 JSON 却一条锚点条款都没点名，不算路由坏：同一路由带着补充要求再问一次，仍不行才停机；下一轮仍先试它。
- 每条路由各自享有完整超时窗口；超时时长随证据长度增长（60s 基础 + 每 150 字 1s，封顶 2 倍）。

**6. 停滞检测**

- `goalHistory` 从 `goal/change` 的 `edit` 事件重建历次 `{焦点, 账本}`，重启不丢。插件自己停下目标时写的那次 `edit`（预算用尽 / 停滞 / 验证器失败）**不算一次判决**，不进这份历史：否则人提高预算点播放后，第一轮判决就会撞上停滞窗口。
- `detectStall`：最近 `stallRounds`（默认 3）次改写账本集合完全相同 → 判停滞 → 写账本 + `pause`。
- **判据停滞**（2.30）：账本逐字相等是个很脆的信号——验证器把「链条没有齿形」改写成「链条齿形仍缺失」就绕过去了，账本「变了」却没有任何一条要求真正成立。所以 `detectStall` 增加了第二条判据：同一个窗口内**没有任何 requirement 从 unmet/unknown 变成 `met`**、且仍有 critical 未满足 → 同样判停滞（`kind: 'criteria'`），停机文案写明是判据没推进。验证器输入里对应新增【进展停滞】警告，比硬停机早一轮。
- 验证器输入里带「历次改写」，账本连续两次没变时会提前一轮出现【停滞警告】，要求 nextFocus 换方向或返回空。

**7. 重启补审计**

- 宿主重启会把验证器连根拔掉，留下 active+disarmed 的僵尸目标。下一次 `turn/end` 时若发现最后一个 goal 轮从未被审过，就补审它。
- 补审只审**拿得出证据**的轮：`aborted` / `max-tokens` / `error` 的轮不审。`interrupted`（宿主重启时被截断）和 `forked` 照审——这正是目标在重启后能自己接上、而不是永远 disarmed 挂着的原因。六种结束原因各自的归宿钉在 `logic.test.mjs` 的表里。

**8. 产物状态：通过 = 当前磁盘成立，不是本轮说过**

- 每轮结束从 `tool/call` 提取写入/编辑/补丁目标，从读工具和读/验证命令提取回读，从 shell 结果记录 `isError` / 可选 `exitCode` / 输出 hash；再把显式 `present` 的交付、成功 shell 结果里点名的现有文件纳入候选（python-docx 的 `saved ...docx` 就属于这一类）。按当前磁盘重新 hash，与上一轮清单对账：写过 → `fresh`，外部改过 → `stale`，删了 → `missing`，图片/二进制 → `unreadable`。工作区根取会话 `header.cwd`，不再用桌面进程的 profile 目录兜底。
- 清单原子写 `~/.dsh/goal-iteration-artifacts/<session>.json`，带 `goalId`，同一会话换目标不会继承旧清单；跨轮保留。验证器输入新增「产物现状」：锚点/账本/焦点相关与本轮写入优先，其余在字符余量内；带 hash 与有界摘录。DOCX 会从 `word/document.xml` 抽取正文，不再当成不可读二进制。
- **通过门在 Host**：`passed:true` 必须同时满足「锚点每一项有当前证据 + 账本为空 + 关键验收项全 met + TODO 无未完成 + removed 为空 + 本轮写入都有回读/成功验证命令 + relevant 产物全部 fresh 且已有回读/验证结果 + relevant 的文本/HTML/DOCX 产物都已被验证器实际 `read_artifact` 读过 + `artifactRefs` 至少一项指向相关产物、id/hash/status 与当前文件一致」。门在裁决前会再算一次 relevant 产物的 hash，扫描后被改掉的文件同样按 stale 拒绝。验证器可以在判决里说通过，Host 不认就会降成未通过并写明原因。
- **2.28 双通道收口**：门拒绝时先分三件事——目标是否达成（`outcome`）、证据是否充分（`proof`）、流程是否合规（`process`）。只有 `UNMET` 才允许新开 goal round；`MET + EVIDENCE_GAP` 只做一次同快照 closure：补读缺失产物、核对 `artifactRefs`、对同一目标重判，不写文件、不改验收、不提出新工作。closure 成功直接完成；失败/超时 park「目标已达成 · 证据待补」，不 `resume`、不占新轮。图片/二进制缺口直接 park「目标已达成 · 待人工确认」；`WRITE_NOT_TRACKED` 这类流程缺口也 park，不拿补读糊过去。
- **未结账本不会被收口抹掉**：`semanticMet` 要求 `passed:true` 且没有未结账本项、没有未 met 的关键 criterion；有欠账时走正常账本路径。结构化 `criteria` / `ledger` 绑定到已 met criterion 的账本项由 Host 自动销账；`ledger` 与 `left` 同时出现取并集；全部关键 criterion 已 met 后，指向已 met criterion 的 `nextFocus` 会被丢弃，不再为「再润色一下」开新轮。关键 criterion 未 met 且没给焦点时，用 criterion 原文作为下一轮焦点。
- 验证器还能用两个只读工具：`list_artifacts`（清单元数据）和 `read_artifact`（按 id 读文本/HTML/DOCX 片段，单次 ≤8 KB、整轮 ≤48 KB、最多 12 次）。只能读清单内、工作区内、非密钥、非二进制的产物（DOCX 例外：抽取正文）。验证器已经 `passed:true` 时，不再先做一次「未读产物」重问再进 closure；证据缺口直接交给 Host 收口，少一次同义调用。不支持工具的路由自动降级为预加载文本。
- 通过时先把带 reason/anchorHits/route 的通过判决写回 objective，再结束目标；展开行读到的通过理由就是这一轮实际审查的理由，不会是上一轮的失败理由。旧目标没有这段时显示空理由，不借用失败段。
- 最后一轮和倒数第二轮会强制重新核对所有锚点相关文本/HTML/DOCX 产物（重算 hash，并把新鲜摘录放进验证器输入），防止「改 B 弄坏 A」在收口轮漏检。图片不做主观审美打分；没有视觉通道时按 `unreadable` 保守处理，不能默认通过。`unchecked` 的旧文本产物可以由 closure 的 `read_artifact` 证明；`stale` 仍保守 park。

## 对话流里的那一行

先有迭代，再有下一轮。运行时每续开一轮都会写一条带目标来源的 `user/message`（`source = {kind:'goal', goalId, round, revision}`），这一行就画在**那一轮结束之后**——挂在它自己的 `turn/end` 上（锚点取 `turn/end.seq + 0.2`，宿主给一轮留的 seq 邻域：条 `start−0.1`、max-tokens `+0.05`、页脚 `+0.1`、本行 `+0.2`，`groupTree: 'turn'`），正好在下一轮的「继续执行目标」条之上，读起来就是引出下一轮的那句话。完整流程见 [docs/FLOW.md](docs/FLOW.md)。

| 状态 | 判据 | 表现 |
| --- | --- | --- |
| 目标自迭代 | 本轮是最新一轮，判决还没落地 | 扫光循环，线与字自身亮起 |
| 目标已迭代 | 本轮结束被审计过（不是 aborted / max-tokens / error 结束）**且**目标已不再说本轮开轮时的话——只有审计会改写 objective | 最后扫一遍到右端退出，字交叉换位，落成薄荷绿；之后目标暂停不改口，但目标完成时最新轮会再改成「已完成」 |
| 目标已完成 | 最新轮、phase=complete、这个目标真的迭代过（`/目标` 看 `roundsStarted ≥ 2`；`create_goal` 有 round 0 后看 `roundsStarted ≥ 1`） | 薄荷绿，最后一次扫光收束，字落到「已完成」，带「共 N 轮 · 账本已清」 |
| 目标已暂停 | phase=paused，且本轮是最新一轮 | 琥珀黄，扫光原地淡出 |
| 目标受阻 | phase=blocked，同上 | 红，执行模型自己说走不下去 |
| 目标无需迭代 | 单轮目标没有开启 goal round：`/目标` 的 `roundsStarted = 1`，或 `create_goal` 的人类首轮 round 0 且 `roundsStarted = 0` | 薄荷绿，无扫光；单轮不写轮次 |
| （不画） | 非最新的未落地轮、没结束的轮 | 无 |

「已迭代」要两个事实同时成立，缺一不可：轮被审计过，objective 确实变了。少了前者，被人中途停下的 r2 会把 r3 的落地冒认成自己的；少了后者，审计停了目标却没改写的轮会谎称迭代。revision 不用作判据——它在每次 durable 变更时都动，说不出是谁动的。

「已完成」只写在**最新那一轮**上：更早的落地轮仍然是「目标已迭代」，那是它们真实做过的事；最新轮不再重复说「已迭代」，而是把整个目标的结束说出来。它不另起一行——一行回答里只留一个目标信息。单轮目标没有迭代史：`/目标` 的首轮直接收口仍说「目标无需迭代」；`create_goal` 则把人类的初始 turn 记为 round 0，单轮直接收口时在那一轮说「目标无需迭代」，有 goal round 后 round 0 不再画面。

- **`/目标` 的首轮和别的轮一样走这张表。** 第 1 轮结束后立刻是「目标自迭代」，审计落地切「目标已迭代」，然后才有第 2 轮——第 2 轮「继续执行目标」条上面那一行就是首轮的。第 N 轮的行永远在第 N 轮内容末尾、第 N+1 轮条的正上方；每一轮都有自己的一行。若目标在最新轮收口，最新轮就从「自迭代」直接落到「已完成」。`create_goal` 的人类初始 turn 不是 goal round，只在单轮没有迭代时以 round 0 显示「无需迭代」。
- 判决没落地时不写「已迭代」；暂停时绝不显示「已迭代」；被人停下的轮永远不认下一轮的落地。
- **整行可点开**：有判决的行是可聚焦的按钮（`Enter` / 空格 / 点击），展开出「判决 / 对应锚点 / 理由 / 路由」——这就是目标判决段那份记录，不用去翻诊断文件。「对应锚点」是验证器本轮对照过的用户原话（没有就不显示这一行）。没有判决的行仍是不可展开的分隔符，键盘 Tab 也跳不过去（它本来就不是控件）。
- 左右线到字的间距对称：字距挂在文字层并用负 margin 抵消尾隙，盒子宽度等于视觉宽度；展开时盒子只往下长，折叠态几何不变。
- 数据全部来自宿主投影：原生 `goal` 投影给 phase 与 id，本插件注册的 `goal-iteration` 投影（`stateVersion: 1`，`summary: false` 所以会话列表不付这份钱）给每一轮的轮号、所属 turn、结束原因、是否落地与判决。折叠在 Host 侧跑一遍，浏览器只按 `turn` 查表——不再从宿主动态生成的目标文本里用正则抠轮号（那条路 2.21 已整段删掉）。
- 颜色全部走宿主主题别名（`--dsw-alias-state-success-primary` 等，深色值只作 fallback），浅色主题下跟随宿主。离线回放：`node tools/replay.mjs <stream.jsonl>`，按真实日志逐事件打印每行说什么（`tests/fixtures/stream-park-resume.jsonl` 是脱敏样例）。

## 配置

**在插件页里配**（推荐）：左侧「插件」→「已安装」→ `目标自迭代` → 该行右侧的配置入口。

- **验证器模型**：默认「跟随会话当前模型」；改成「指定路由与模型」后，从宿主当前的模型目录里**选**一项路由、再选它的一个模型（选项就是模型菜单里那些名字，存的是它们的 id，两项必须都齐）。目录读不到时退回手动填 id。写入是成对的：切回「跟随」会把两个字段一起清除。
- **最多续轮**：本插件自动续轮的次数，默认 8。剩 2 轮时目标里出现「预算：还剩 2 轮」，剩 1 轮时出现「下一轮是最后一轮」，执行模型和验证器都看得见；用满即停下并写回账本。**这个数同时写进宿主的 `maxGoalRounds`**，所以宿主自己注入的 `Round: n/M` 与插件写进目标的预算是同一个 M，两边不会在不同时刻收工。跟进规则：`create_goal` 显式给的 `max_goal_rounds` 优先保留；没给（宿主默认 256）时按配置对齐；配置调低仍可下压，但**永远不低于已用轮数**（宿主的 `resume` 在 `roundsStarted >= maxGoalRounds` 时直接拒绝，UI 又没有改上限的出口，压下去就再也点不动）；配置调大不会改写一个已经在跑的小上限，预算停机后再点播放时才会按新配置抬上去。停机时若轮数已用满，同一笔写入会给目标留一轮余量——所以不调数字直接点播放，恰好多跑一轮再停，不会卡死。

保存走宿主自己的配置编辑器。`provider` / `model` / `maxRounds` 是 volatile 字段，**保存即生效**，验证器下一轮直接按新配置跑。

其余字段在 profile 的 `cordis.patch.yml` 里微调：`enabled`、`system`（验证器系统提示——**自定义时必须要求输出 `anchorHits`**，逐字引用锚点片段至少一条，否则 2.24 起每次判决都会被当成不可读判决而停机）、`stallRounds`（停滞阈值，默认 3）、`maxEvidenceChars`（默认 14000）、`maxObjectiveChars`（默认 4000）、`verifierMaxTokens`（默认 2400）、`verifierTimeoutMs`（默认 60000，基础值）、`artifactCheck`（默认开）、`artifactTools`（只读产物工具，默认开）、`maxArtifacts`（清单上限，默认 24）、`maxArtifactTotalChars`（「产物现状」总字符上限，默认 8000）、`maxArtifactToolCalls`（验证器工具调用上限，默认 12）、`writeTools` / `readTools` / `shellTools`（逗号分隔的工具名；`shellTools` 默认含 `pwsh` / `powershell` / `cmd`，换 profile 工具名时改这里，不在代码里硬编码）、`diagMaxBytes`（诊断文件上限，默认 5 MB）。配置页只放三个 volatile 字段，schema 与页面的对应关系由 `host.test.mjs` 钉死。

## 诊断

`~\.dsh\goal-iteration-diag.jsonl` 每次决策追加一行，每行带 `session`：`skip`（含原因）、`verify-start`、`verify-route`（含 fallback 标记与超时）、`verify-retry`（含 `why`：回复不可读 / 没点名任何锚点条款，含 `finish` / `provider` / `model`）、`route-broken`、`verdict`（含 `anchorHits`）、`cited-path-missing`（判决点名的文件不存在）、`artifact-scan`（本轮写入数、清单数、stale/missing/unreadable 数）、`artifact-tool-call` / `artifact-tool-denied` / `artifact-tool-cap`（验证器读了什么、被拒原因、预算耗尽）、`artifact-gate`（Host 把 passed 降级的原因）、`verify-failed`、`parked`、`budget-synced`（目标上限向配置跟进，`operation` 标明是建目标、点播放还是审计时）、`resume-normalized`（点播放时把停机标记归一化成真实焦点）、`acceptance-normalized`（【验收】被合同补齐 / 丢掉了合同外的 id）、`regression`（上轮 met 本轮不再成立的条目）、`focus-withheld`（合同门禁撤回了验证器的焦点，记 `rebound` / `ledgerFallback` / `stopped` 三种去向——判决段有 200 字上限，理由长了这条注记会被截掉，所以只能在诊断里看到）、`criterion-dispute-parked` / `dispute-retry`（判据异议停车与重问）、`round-state-write-failed`。文件超过 `diagMaxBytes` 时丢掉旧的一半再写，不会无限长。测试里用 `DSH_GOAL_ITERATION_DIAG=0` 关闭。

## 测试

```sh
npm test      # node --test tests/{logic,artifacts,host,verdict,projection,client}.test.mjs
npm run replay  # node tools/replay.mjs tests/fixtures/stream-park-resume.jsonl，按真实日志逐事件打印每行说什么
```

209 条：`logic` 纯函数（六段式往返、`【目标说明】` 与旧五段目标兼容、锚点块超预算或截断会改到锚点时整份保留、锚点内嵌段标记不被误切、`create_goal` 前人类消息回溯与「继续 / 按这个」续写段、锚点快照 hash、合同字段 / quote / critical / blocking 校验、合同输入不含本轮证据、contractGap quote 校验与同一锚点最多补一次、合同门禁降级与未绑定焦点丢弃、账本溢出计数、`removedTodos`、`goalHistory`/`detectStall` 与停机 edit 不计、判据停滞（账本改写也拦得住 / 有 met 就不算 / 全 met 不算 / 窗口不够不算）、`detectRegression` 与 `newlyMet`、`contractAcceptance`（critical 优先、未知 id 丢弃、漏写补齐、critical 永不因上限被丢）、`bindFocusToContract`（撤回标记与幂等）、`normalizeRoundState` / `pushRoundState`（goalId + anchorHash 校验、同轮重审替换、上限）、`validateCriterionDispute`（id / quote / why / 跨轮至少一次 unmet、unknown 不算）、验证器输入的「上一轮验收状态」/【进展停滞】/【缺口与预算】、`parkedObjective` 四种停机标记、判决写读往返、`anchorHits` 上限与默认、系统提示的锚点规则、引用路径只认三种形态、证据去重、六种结束原因、配置钳位、显式空账本与省略账本的区分）、`artifacts` 产物审计（写入/补丁路径提取、只写不读拒绝、shell 读/验证命令算回读、静默 shell 写入器从命令提取路径且仍需回读、测试必须在写入之后、写前读不算、`echo` 不算、无结果/非零退出与 `echo test` 不算、stale/missing、扫描后又被改的文件、图片/密钥/越界、上限、goal 隔离的 sidecar 往返、`artifactRefs` 8 位前缀与无关产物拒绝、会话 header cwd 优先、present 的 DOCX 抽取与 shell 输出观察、验证器未读正文拒绝、closure 读取 `unchecked` 旧产物、视觉缺口归人工复核）、`host` 装配与守卫（按 agent 注册提示段、created/disposed 生命周期、schema↔配置页对照、CLI 入口无 `DSH_INSTALL_DIR` 加载）、`verdict` 判决全分支（含回退、超时、失败重审、补审计跳过、停滞、预算、passed+账本降级、显式销账通过、漏写账本保留、验证器先读产物再通过、没点名锚点再问→续轮 / 停机、空白差异仍算引用、只读产物工具回填与 4 次往返上限、一次 closure 完成 / closure 失败 park / closure 判定未达成续轮 / 视觉人工确认 / 结构化账本自动销账 / 已 met 焦点丢弃 / 关键验收未 met 改判 / 未结账本不被收口抹掉、`create_goal` objective 从用户消息重建、验证器输入同时含锚点 / 目标说明 / 合同、contractGap 重生成一次、blocking 歧义在验证器前 park、running agent 的判决延后到 idle maintenance、iterate 判决等下一轮进 inbox 才结束 maintenance、扫描抛错时不 complete 且原 sidecar 逐字保留、【验收】由合同派生（未知 id 丢弃 / 漏写补齐）、被撤回的焦点改绑到唯一 unmet critical、被撤回的焦点在无可绑定时停机、下一轮看到上一轮验收状态且回归被点名、判据从不到 met 时停机、缺口比预算宽时写进目标、判据异议停车问人且同一轮可重审、没被判过的要求报异议会被重问、判据异议停车保留账本、非 critical 回归只点名不阻断）、`projection` 投影（折叠、落地归属、落地在目标文本回环后仍保留、被停的轮不抢下一轮、判决挂在哪一轮、四行判决段与 `quoteAnchor`、旧 checkpoint 行补 `anchorHits`、引用稳定与无目标会话不换对象、两个 schema 永不抛、真实四轮流、恢复归一化、显式轮次上限不被配置覆盖、预算对齐与停机留余量、审计读投影、`create_goal` 人类首轮 round 0 与 `/目标` 不造 round 0）、`client` 浏览器半契约（驱动源、行定位、各态文案表含首轮两态与「无需迭代 / 已完成」两态、`create_goal` 单轮 round 0「无需迭代」、一轮迭代不误判「无需迭代」、非目标会话即使带旧轮数据也不画行、展开与键盘含「对应锚点」行、主题别名与裸色、词典键、配置页、脱敏 transcript 回放、回放完成态）。

## 兼容

`engines.dsh: ">=0.2.2-rc.5 <0.3.0"`——本插件依赖的宿主能力（按 agent 注册的提示段、`sessionProjections`、`goals.edit` 的 `maxGoalRounds`、`agent/created` 载荷）都在这个区间内核实过。宿主升到 0.3 后插件管理器会把它标成 `incompatible-version`，重新核实前不要用 profile 豁免硬装。

宿主包（`@deepseek-ai/dsh-llm`、`@deepseek-ai/cosmokit`、`@deepseek-ai/schemastery`）会从 CLI 入口、Electron `resourcesPath`、`process.execPath` 旁的安装目录和 profile 依次解析；**headless 不再需要手动设置 `DSH_INSTALL_DIR`**。只有宿主安装路径完全不在这些锚点里时，才用 `DSH_INSTALL_DIR` 显式兜底。

## 文档

- [docs/PLUGIN.md](docs/PLUGIN.md) — 用法：会看到什么、为什么会停、配置、诊断（插件页「详情」指向这里）
- [docs/FLOW.md](docs/FLOW.md) — 宿主目标 / 轮次 / 完成权的完整流程与本插件的介入点
- [docs/DESIGN.md](docs/DESIGN.md) — 判决表、位置的机制、被否决与已接受的做法
- [docs/DETAIL.md](docs/DETAIL.md) — 代码落点、时序、踩过的坑（维护者）
- [CHANGELOG.md](CHANGELOG.md) — 从 2.18.2 起
