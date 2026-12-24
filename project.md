# dsh-goal-iteration · 项目志

这份文档回答三个问题：

1. **我们到底要造一个什么样的插件？**
2. **这个插件一路踩过哪些坑、每个坑最后是怎么堵上的？**
3. **DSH 的插件规范是什么？本插件怎样遵守它？**

面向维护者和未来的自己。用户怎么用看 [docs/PLUGIN.md](docs/PLUGIN.md)，宿主目标轮次的真实时序看 [docs/FLOW.md](docs/FLOW.md)，代码落点和实现细节看 [docs/DETAIL.md](docs/DETAIL.md)，设计判据看 [docs/DESIGN.md](docs/DESIGN.md)，逐版本用户向变更看 [CHANGELOG.md](CHANGELOG.md)。

---

## 一、我们要造一个什么样的插件

### 1.1 起点：DSH 原生目标模式差在哪

DSH 的 goal 本身能建目标、能自动续轮、能记录 rounds，但完成权在执行模型手里：

- 每轮提示词都在暗示模型「做完就标完成」，`update_goal` 允许模型自己 `complete`。
- 没有独立角色核对「完成」是不是真的，模型说完成就完成。
- 在 286 个历史会话的抽样里，18 个目标有 13 次结束动作发生在轮内（模型自己点的），11 个只跑了 1 轮。

结果不是缺少目标，而是目标没有外部验收：执行模型既当运动员又当裁判，跑一轮自述完成就收工。

### 1.2 一句话定位

**把 DSH 的 goal 从「执行模型自己说完成了」改造成「外部验证器按不可改写的用户原话审当前磁盘证据」，并在对话流里用一行状态如实说出目标现在在干什么。**

插件只做三件核心的事，其余机制都围绕它们：

1. **夺回完成权**：模型不能自己结束 active 目标，只有验证器按证据判通过才收工。
2. **给每轮一个真实焦点**：每轮结束由验证器结算上轮账本、写下轮焦点、更新验收，再交给宿主自动开下一轮。
3. **让「是否完成」由证据决定**：不是看模型的自述，而是看合同、账本、当前磁盘产物与视觉核验。

### 1.3 不可退让的产品原则

| 原则 | 具体含义 |
| --- | --- |
| **锚点就是用户原话** | 锚点从人类消息固化，逐字不改，永不截断。模型建目标时写的摘要只能退为【目标说明】，与锚点冲突时以锚点为准。 |
| **先立合同，再验收** | 第一次审计只读锚点和目标说明，拆出冻结的 `GoalContract`（要求、是否关键、需要什么证据、阻塞歧义）。验证器只能引用合同，不能边判边扩权。 |
| **账本只靠证据销** | 上轮遗留只能逐条被证据销掉；验证器漏写、漏字段时保守带回，绝不凭空销账。`left` 非空代码层强制不算通过。 |
| **通过看对应交付的当前证据** | 文字交付看实际正文，操作看可信结果，文件看当前授权版本。自述不能代替外部操作；写后未读、缺失或已变更的文件不能按旧证据签收。 |
| **提问优先于停车** | 只有人能回答、且会改变判决或下一轮方向的疑问，先弹出官方问答框；问答在**同一轮审计**里返回，不把用户消息拖到下一轮。没答完才停车。 |
| **停下来必须留下可接手的现场** | 需要停机而非继续执行时走统一 `pause` 路径，目标里保留账本、焦点或停机原因；恢复时归一整顺，不覆盖人自己改的目标。 |
| **如实显示，不美化过程** | 对话流一行只表达这一轮自己的真实结果；首轮用户目标执行中不渲染，这一轮跑完进入审计时立刻出现，落地后切「目标已迭代」，下一轮开始后上一行仍留在原位。 |
| **从代码设计堵漏洞，不为特定场景硬编码** | 不写「这种情况就特判」的补丁；先找状态机、事件形状、纯函数或门禁里的真因，用统一约束覆盖同类问题。 |

### 1.4 一轮目标真实怎么走

```
turn N 结束（turn/end）
  ├─ 结束原因 aborted / max-tokens / error → 不审计；仍在 active 的目标写回原因并暂停，不能静默挂着
  ├─ 同步 disarm，抢在 goal-round-driver 看到 idle 前把续轮权拿回插件
  ├─ agent idle 时用 runMaintenance 启动轮末验证（headless 的 whenIdle 会等它）
  ├─ 读锚点 / 目标说明 / 合同 / 账本 / 焦点 / 验收 / TODO / 上轮判据 / 本轮真实产物
  ├─ 独立验证器先读合同 → 结算账本 → 逐条判 criteria → 给 passed / nextFocus / left
  ├─ Host 门禁：quoteAnchor 核对、引用路径核对、产物证据门、合同绑定、账本非空拦截
  ├─ passed 且账本空、关键项全过、无 blocking 歧义 → goals.complete
  ├─ 声称通过但证据欠缺 → 能在本轮补读就补读；需执行补作则限于原范围续轮；仍不可核验则留具体原因并停车，不冒称已达成
  ├─ 未通过 + 有焦点 → 改写目标（锚点 / 说明 / 账本 / 焦点 / 上轮判决 / 验收）→ goals.resume → 宿主自动开下一轮
  └─ 无焦点 / 预算尽 / 停滞 / 验证器坏 → 留下账本与原因 → goals.pause
```

### 1.5 非目标与边界

- 不重写宿主的 goal 状态机、goal-round-driver 或会话日志格式。
- 不增加面向执行模型的额外工具；验证器只拿只读产物工具与官方问答工具。
- 不允许验证器任意读文件、执行命令或绕过 `read_artifact` 越权取数。
- 不靠读取其它插件 DOM / 源码估算界面位置，不替换应用根节点。
- 不替用户确认验收；只有「明确接受」才算接受证据缺口，带「但是 / 还要改」一律按未接受。
- 不在没有视觉能力、没有 `officeKit` 时假装看过 PDF / 图片 / Office 文档。
- 不为了预算或格式偷改用户锚点；锚点超上限就停车，不截断。

---

## 二、曾经遇到的所有问题

下面按问题领域归拢，版本号对应当次正式修复。它们绝大多数不是「加个功能」，而是真实交互或真实会话回放里暴露的时序、状态归属、证据口径和前端渲染问题。

### 2.1 完成权与目标生命周期

- **预算已超或授权已撤，不能偷偷再跑一轮。** 2.35.0 在锚点过长等早退分支先收回自动续轮权；2.36.1 将会话、目标修订和当前权限也纳入每次异步调用前的检查。人工暂停、改目标或授权变更后，旧审计不能再发起新的模型请求或覆盖人的决定；已发出的请求不能当作没发生，但迟到结果不再提交。

- **模型自己 `complete` / `pause`**：2.6 起用 `ctx.tools.guard` 拦 `update_goal`，`blocked` 放行；系统提示按 agent 注册，只在有 active 目标时出现，普通会话不背这段规则。
- **守卫只在 armed 时生效**：恢复会话后 `active + disarmed` 存在空档，模型仍能无审计收工。2.33 改为只要 `phase === 'active'` 就锁完成权 / 暂停权。
- **跳过轮末静默挂着**：用户停止、token 截断、上游报错的目标轮原先直接跳过，目标还留在 active。2.33 起这些轮也要写回原因并 `pause`，恢复后重审同一轮；真正不审的只有 `aborted` / `max-tokens` / `error` 这三种非正常完成轮。
- **预算不同源**：宿主 `maxGoalRounds` 默认 256，插件配置默认 8，两边在不同时刻收工。2.20 起建目标即把宿主上限对齐配置；2.28.2 收紧为 `create_goal` 显式上限优先、配置只能下压但永不低于已用轮数、调大只在预算停机恢复时跟进。
- **预算用尽后点不动播放**：宿主 `resume` 在 `roundsStarted >= maxGoalRounds` 时活体和回放都抛 `GOAL_INVALID_TRANSITION`，UI 没改上限入口。2.23.1 起停机时目标上限留一轮余量（`roundsStarted + 1`），播放键永远可按；不调数字直接续会恰好多跑一轮再停。
- **恢复后第一轮空转**：目标里残留停机标记，恢复后模型对着「已停下等人接手」继续干。2.20 起 `resume` 自动归一化：`stalled` / `budget` 回到真实焦点，`stopped` / `error` 把账本变焦点；人自己改过的目标一个字不动。
- **停机 edit 污染停滞历史**：插件自己停下时写的 `edit` 被 `goalHistory` 当成一次判决，提高预算恢复后首轮就撞停滞。2.19 起认 `PARK` 标记，停机 edit 不入历史；2.23.1 把预算停机补救、2.30 又把「账本没变」和「判据没推进」两类停滞拆开。
- **headless 轮末验证撞 inactive context**：异步验证在 agent 生命周期外启动，`whenIdle` / `sessions.flush` 先退出。2.28.3 改为在 `agent/status` 的 idle 转换里用 `agent.runMaintenance` 启动，driver 同轮看到 disarmed 不抢开下一轮；续轮时等下一轮 reservation 进入 inbox，headless 不会提前退出。
- **headless 找不到宿主包**：不设 `DSH_INSTALL_DIR` 时加载失败。2.28.9 起按 CLI 入口、`process.resourcesPath`、`process.execPath`、`process.cwd()`、插件自身顺序解析 `require` 锚点。
- **`roundsStarted` 语义误用**：`roundsStarted > round` 在「手动中止 + 恢复」轮上也成立，会把被中止轮判成落地。最终落地判据只认「这一轮被审计过」且「这一轮审计真的改写了 objective」，不认 revision / 轮号差。

### 2.2 锚点与目标结构

- **锚点被模型摘要顶替**：早期从 `create_goal.objective` 第一段取锚点，等于让模型替用户重述要求。2.29 起从该 goal 第一个 `create` 之前的人类消息固化 `AnchorSnapshot`（segments / anchorHash / source），模型摘要降为【目标说明】。
- **「继续 / 按这个做」丢了原目标**：短续写和带「刚才 / 上面 / 前面」回指的续写会向前回溯到上一条真实目标，再连同当前续写一起做锚点。
- **非首轮 `/goal` 被旧聊天劫持**：2.31 区分 `/goal` 命令建目标与 turn 内 `create_goal`，非首轮建目标不再把更早普通聊天当锚点。
- **人工 `/goal edit` 被旧锚点覆盖**：2.31 起检测到用户编辑锚点就同步刷新 `AnchorSnapshot`；同时区分执行模型 armed 轮内的 `update_goal(edit)`，防止模型运行中劫持锚点。
- **暂停后补充澄清仍反复停车**：合同歧义 / 判据异议暂停后，用户在对话里回答再点播放，2.31 起把最新澄清并入锚点并触发合同重建，不再复读旧 blocking 合同。
- **锚点被预算截断**：2.28.5 起锚点优先于 `maxObjectiveChars`，永不截断整份目标；2.28.6 修正预算计数包含标题、换行和截断点，避免尾部 `…` 粘在锚点或半个段标记上；锚点本身超上限时审计停车提示缩短或提高上限。
- **标题过长且旧格式兼容**：2.28.7 把 `【锚点·逐字不改】` 缩成 `【锚点】`，解析仍兼容旧标题、旧三段 / 四段 / 五段目标。
- **首轮判定反复**：一度用 revision≥2 判「迭代过」，2.20 的预算对齐 edit 让首轮被误判；2.23.1 按轮号压掉首轮行，结果第 2 轮上方空白；2.24.1 撤回「首轮无行」特判；2.34.6 最终定为：**首轮用户目标执行中不渲染，这一轮结束进入审计时立刻出现这一轮的行；需要合同问答时行保留；落地切「目标已迭代」；下一轮开始时上一行仍在正上方。**
- **`create_goal` 单轮没有行**：`create_goal` 的人类初始 turn 发生在建目标前，真实事件流没有 goal round。2.28.8 在 `turn/start` 已有目标时补 `round: 0`，单轮直接完成显示「目标无需迭代」；一旦开了正式 goal round，round 0 不再画。
- **首轮 `create_goal` 审计/问答期间行消失（2.34.6 真根因一）**：目标仍 active 的审计窗口被旧阶段条件排除，整行返回 null。改为不排除 active round 0。
- **新一轮开始后 round 0 被抹掉（2.34.6 真根因二）**：旧查询在 `roundsStarted !== 0 || goalRounds.length > 0` 时禁用 round 0 回退，导致新一轮 `user/message` 到来后首轮行消失。改为只按 `Number(item.turn) === turn` 查当轮，查不到才回退 round 0。
- **投影折叠与旧 checkpoint 兼容**：`goal-iteration` 投影在 2.34.6 使用 `stateVersion: 1`（2.35.0 升为 `2` 以重放旧缓存）、`summary: false`、纯折叠 `foldRounds`；无目标会话忽略 `turn/start` 避免每轮推送，view 只下发轮级摘要不下发 objective 正文；原版为容错将坏状态读为空；2.35.0 将展示容错与持久状态区分，损坏的检查点交由宿主从日志重建。

### 2.3 目标合同、验证器与提问

- **合同文本异常不等于人没说清。** 空要求、坏 JSON 或结构错误由当前验证器有限自纠，只走已获许可的备用路由；最终仍无合法合同则停车并保留已有可接手信息。显式歧义容器损坏、blocking 不是布尔值、超出整单上限，或选项无法完整保留时，不能把它当成“没有阻塞”。合法空数组与旧合同里省略的可选歧义仍照常，不凭空增加提问。只有真正改变要求或需要人作决定的问题才交给人。拒绝、暂缓、附条件的回答不算同意；不同问题不能因选项相同而共用答案。

- **验证器只做口头判决**：2.24 起强制 `anchorHits` 逐字引用锚点片段；运行时 `quoteAnchor` 核对，改写的、编的一律不算；全部对不上视作不可读判决，同路由追问一次，仍不行才按验证器故障停机。
- **判决定点了不存在的文件**：2.23 起核对 `reason` 中绝对路径是否真实存在，缺一个就强制未通过；只核对绝对路径，避免账本里的「尚未生成路径」和相对路径误伤。
- **模型自述直接通过**：2.24 起验证器只能从 `lastAssistantMessage` 之外的证据判；2.26 起当前磁盘产物 + 回读才算数。
- **验证器输出被 max tokens 截断**：`extractJson` 按字符串状态和括号栈补完截断的 JSON；默认上限提高到 2400，避免正常判决被当故障。
- **路由坏了整轮停摆**：2.23 起配置路由打不通自动回退会话当前模型；坏路由进程内记 10 分钟再重试；坏 JSON / 无锚点引用不算路由坏，同路由补问一次；每条路由各有完整超时窗口。
- **合同漏项 / 合同自行扩权**：2.29 起合同冻结，验证器只能返回 `contractGap`（逐字锚点 + 漏项），Host 作废本轮判决重生成一次；每个锚点最多补一次，再漏停车。
- **合同写错被误报「验证器故障」**：2.34.2 起合同校验失败先带具体错误和上一版合同让模型自改一次；连续两次不合格才停车，判决明说「合同未通过校验」及哪条要求 quote 不在锚点。
- **回答过的合同歧义被反复重问**：2.34.3 起答案作为「用户已确认」回喂重立合同；模型连续两次仍重复已答歧义时，Host 直接移除这条已消解阻塞项并继续；真正新歧义仍照常问。
- **补合同机会被问答消耗**：2.34.5 把「已回答的合同问答」与「补合同次数」分开计数，答过问题不再消耗唯一补合同机会。
- **新歧义要等停车再点继续**：2.34.4 起同一轮问答会话里继续弹新歧义卡；留空问题暂停并说明「你未回答的歧义仍待确认」；未作答 / 超时 / 无法提问不再误写「重立合同后该歧义仍在」。
- **问答中途失败丢确认**：2.34.5 重立合同失败而停车时，目标说明保留已答确认，恢复后不重答。
- **判据本身不可核验会耗光预算**：2.30 起验证器可返回 `criterionDispute`；Host 核对 id 在合同内、quote 逐字命中锚点、该条在跨轮轨迹至少一次 `unmet` 后先问人，答案带回同一轮重判；没答才停车，停车保留账本。
- **只有验证器会问人，Host 自己只会停**：2.33 把官方 `ask_user_question` 工具接入主验证器，工具结果回到同一轮审计；2.34 让 Host 在四个原本直接停车的出口先弹问答框：合同 blocking 歧义、`criterionDispute`、空焦点疑问、产物证据缺口确认。
- **一条歧义拼成「问题 1/2」长文本**：2.33/2.34 起每条 blocking 歧义独立问题卡（`contract-1`、`contract-2`…），支持 2–4 个 options（label 必填、description 可选），拒绝坏形状。
- **反问句误触发反问用户**：2.34 起优先用判决显式 `question` 字段；启发式收紧为必须出现请人确认 / 决定 / 选择措辞或明确选择 / 是否问句，光有问号、「这能算完成吗」不触发。
- **「同意但还要改」被当放行**：确认证据缺口必须是明确接受；带「但」「不过」「还要改」等反对或修改要求一律按未接受处理，目标照常停下。
- **空回答 / 空白选项被当成已回答**：2.34.5 统一归一化为未回答，不写空「你的回答：」，不让验证器拿空答案反复重试。
- **问答预算和超时失控**：一轮一个提问会话，验证器工具与 Host 强制提问共用 `askUserMax`（默认 3）和 `askUserTimeoutMs`（默认 180s）；问答期间暂停验证计时；`askUser:false` 或 `askUserMax:0` 关闭工具与强制提问，宿主无 `userQuestions` 时工具和提示一起消失。
- **锚点 / 合同明说「由我确认」但验证器只把清单交给执行模型**：提示词硬性要求主验证器在本轮直接问，不能把确认动作外包给执行模型。

### 2.4 账本、验收与判据记忆

- **结算与推进分开。** 畸形、缺字段或漏项的账本不得抹去旧欠项；每次销账绑定具体条款、原欠项和当前可核凭据。新增覆盖、回退和已经计过的历史最高覆盖分别处理；同一组焦点中某份证据暂时不可读时，保留可比较部分已计过的覆盖；恢复旧成果不能重复换续轮。没有适用量尺时照原来验，不给任务强加百分比，也不靠改写待办措辞制造进度。

- **验证器漏写账本就能凭空销账**：2.26.1 引入 `leftSpecified`：只有显式写了 `left`（含空数组）才算一次账本更新，缺字段保守沿用旧账本。
- **执行模型看到的验收与验证器判的不是一份**：2.30 起【验收】由合同派生，验证器只保留 `rN｜措辞` 的措辞，合同外 id 丢弃，漏写由 Host 按合同补齐；关键要求全部保留，不被「最多 8 条」截断；排序 critical 优先、组内按合同顺序，带实时进度标记 `[已通过]` / `[未通过]` / `[回归!]` / `[待核验]`。
- **验证器指错下轮焦点**：合同门禁要求任何 iterate 的 `nextFocus` 绑定合同里一条 `unmet` critical requirement；绑不上就清空焦点。2.30 起 `focusWithheld` 分三路：只有一条 unmet critical 就改绑它、账本非空按账本兜底、都没有才真停；不再在理由里写「已停下」却照样续轮。支持 `nextFocusCriterionIds` 合并多条耦合要求。
- **跨轮判据失忆和回归**：2.30 起每轮 `criteria` 与证据写入 `goal-iteration-rounds/<goalId>.json`（按 `goalId + anchorHash` 校验、最多 8 轮、按被审 turn 去重）；下一轮验证器看到上轮验收状态并要求重读确认没改坏；Host 比对出 `regression`，critical 回归会被通过条件挡住，非 critical 只点名。
- **按 round 去重吞掉一整轮**：`create_goal` 的人类轮与首个 goal round 的 round 号相同，按 round 去重会覆盖一条，改为按被审 turn 去重。
- **完成但证据没齐白开一轮**：2.28 起双通道收口，`gateVerdict` 区分目标达成与证据合规（`EVIDENCE_GAP` / `PROCESS_GAP` / `UNREADABLE_VISUAL` 等）；在同一快照做一次 closure，只补读、核对、重判，不写文件、不改验收、不铺新工作；成功则完成，失败则停「目标已达成 · 证据待补」，图片 / 二进制无法自动看则停「待人工确认」。
- **closure 丢了首轮读过的产物**：2.28.1 合并首轮和 closure 的 `readIds`，已经读过的继续算证据。
- **只 `list_artifacts` 不逐项读取也算审查**：`gateVerdict` 要求 relevant 产物在判决前逐个 `read_artifact`；`artifactRefs` 要匹配当前 hash；缺证据不能通过。
- **合同只收交付要求**：建目标机制说明（`create_goal` / `objective` / `max_goal_rounds`）、文件覆盖、末尾换行、回答是否逐字等实现细节，除非锚点明确要求，不做 blocking 歧义或验收项。
- **缺口比预算宽没有提前说**：未满足 critical 条数多于剩余轮数时，目标里加「合同还有 N 条关键要求未满足…可合并做」，验证器输入同步给【缺口与预算】；焦点可一次绑定多条耦合要求。

### 2.5 证据、产物与收口

- **证据不局限于文件。** 正文、宿主结果、文件、版式、人确认各按相应条款审；真实文件读数限定范围、版本和授权。用户明确指定一份 JSON 交付物的稳定字段和值时，本地当前值与模型判断相反就是具体反证；没有反证不代表已达成。反复同一反证只给一次定向补作，第二轮无新增则停；实物变好仍可继续。文件内抄录不是外部状态证明。
- **分段表格与受限材料。** 同版同表的多个实际渲染区域合起来覆盖了合同要求的每一格，才能算看完该范围；整表另需整表回执。对已授权完整读取、具备明确字段断言的 JSON，确认无效 UTF-8 或坏语法是反证；权限不足、字节上限或版本变化不能冒充坏 JSON。指向受保护字段的请求不返回值也不记读证，读取普通对象时其中的敏感键仍遮盖。

- **把进程 `cwd` 当会话工作区**：2.27 起工作区优先取会话 `header.cwd`，其次最新 `working-directory/change`，最后才是 durable session / `process.cwd()`。
- **只认显式写入、漏掉 shell 产物**：2.26 起从 `tool/call` 提取写入 / 编辑 / 补丁，从读工具和读 / 验证命令提取回读；2.27 把 `present_files` / `present` 及成功 shell 输出点名的现有文件记为观察到的产物（仍不是写入自证，必须有回读或验证结果）；2.28.2 补 PowerShell 写文件命令的候选路径解析；`echo` / `test -f` 不算回读，失败的读结果不算。
- **产物状态只看本轮自述**：2.26 起按当前磁盘重新 hash，分 `fresh` / `stale` / `missing` / `unreadable` / `unchecked`；写后没回读、stale、missing、unreadable 不能支撑通过；不做全量工作区扫描，跳过 `node_modules`、`.git`、二进制、密钥和越界路径。
- **产物扫描重复写 sidecar**：2.28.5 删除审计成功 gate 后的第二次 `saveManifest`，只留扫描成功后的单一写入口；扫描失败保持原 sidecar 不动。
- **大文件 / 渲染文档被误判超时**：2.34.5 收口复验调用只读工具时暂停计时，读完重新计时。
- **PDF / Office / PPTX / XLSX 无法核验**：2.32 接入 `ctx.officeKit` 逐页渲染视觉核验，要求验证器模型支持 image 模态且宿主有 `attachments`；零依赖解析 PPTX / XLSX 结构化文本（共享 `readZipEntries`，按 Central Directory 读真实压缩长度，容忍自闭合空标签，带大小与解包上限）；无视觉能力 / 无 officeKit 时明确说明并停人工确认，不假装看过。
- **取证路径 / 密钥安全**：统一路径越界检查与密钥 redact；诊断与产物摘录不泄密钥；`artifact-toolkit` / `verifier-runtime` 从 `index.js` 拆成独立模块，便于测试和保持纯运行时依赖方向。
- **工具调用重复计入证据**：2.19 去掉 assistant 消息 tool-call 块双写，只从 `tool/call` 取，轮末自述单独成段并从证据剔除。

### 2.6 投影与对话流那一行

- **人工改目标不是一次失败审计。** 只有本轮真实审计才显示相应判词；普通编辑、回放恢复和其他目标的旧记录不会冒充本轮结果。持久投影状态解码损坏时由宿主从日志重建；展示输入有误则安全返回空视图。这两类容错不能互换。 2.36.1 还修复了目标更替时的历史行：停机、合同异常、验证器故障不再被误画成已迭代；原暂停原因和详情仍可查看。改的是标签归属，不是 CSS、布局、材质或动画。2.37.0 让轮次记录注销同时支持 0.4 的 `ProjectionHandle.dispose()` 与旧宿主返回的 callable disposer，重载后不会留下重复注册。

- **行落错位置**：2.18.2 前 `ConversationViewNode` 缺 `anchorSeq`，比较器算出 NaN；缺 `groupTree` 被卷进过程成员，折叠时藏起来。现在固定挂在 `turn/end` 的 `event.seq + 0.2`、`groupTree:'turn'`（宿主邻域：继续执行目标条 `start − 0.1`、max-tokens `+0.05`、页脚 `+0.1`、本行 `+0.2`）。
- **Definition 注册即消失**：`events.register` 必须同时声明 `target` 和 `buildViewNode`，缺一个当场抛错、后续定义与 slot 全掉。`start(context, match, reader)` 的 reader 是第三个参数；`start` 不能返回 `undefined`，无记录返回 `{ silent: true }`。
- **只画最近一行导致历史空白**：2.21 起每结束一轮就在该轮留一行，历史全保留；第 N 轮的行永远在第 N 轮内容末尾、第 N+1 轮条正上方。
- **落地归错轮**：试过 revision、round 差、objective 比对都会误判；最终只认本轮 `ended`（非 aborted / max-tokens / error）且本轮审计真的改写了 objective；`interrupted` / `forked` 算被审计，aborted / max-tokens / error 不算。
- **暂停 / 受阻行掉到错误轮次**：行选择统一由 `resolveRow(phase, landed, newest, roundsStarted, iterated, verdictKind)` 一张表决定，组件不写散落 if；最新轮暂停 / 受阻只展示一次，老轮不抢戏。
- **状态字样不准确**：真实迭代过的目标完成时说「目标已完成 · 共 N 轮 · 账本已清」；单轮没开 goal round 才说「目标无需迭代」；整行展开显示判决 / 对应锚点 / 理由 / 路由，无判决不可展开。
- **非目标会话残留旧数据乱显示**：2.28.9 起前端只认 `active` / `paused` / `blocked` / `complete` 四种 phase；目标投影缺失、phase 非法、goalId 为空或与轮投影对不上，一律不画。
- **更早目标的行整段消失**：宿主归档在 `goal.previous` 时按 `goalId` 认回旧轮，显示「目标已归档」，并按当时判决保留「已完成 / 已迭代」。
- **每轮状态重建不刷新**：投影无关事件返回原对象（宿主用 `Object.is` 判断没动），视图用 WeakMap 保持引用稳定；折叠逻辑在 `logic.js`，浏览器只消费 `useProjection('goal')` / `useProjection('goal-iteration')`。
- **行内的动画 / 悬停 / 键盘**：整行可聚焦，Enter / 空格展开收起；无判决只做分隔线；主题 token 不写裸色，文本走 locale 词典。

### 2.7 前端动效、样式与配置页

- **扫光层用不透明白字盖住原字**：2.28.4 让复制层沿用原 `--gi-ink`，只加青色 text-shadow bloom 与轻微 brightness，线与字分层，避免白字盖字。
- **扫光光晕靠 text-shadow 蒙版，字发糊 / 只有光没有本色**：2.32.2 改成单层 `background-clip:text` 逐字本色提亮，`.hl` 复制层只负责两侧细线柔光。
- **判决抽屉生硬跳变**：2.32.1 改成外层成对关键帧的手风琴（`grid-template-rows 0fr↔1fr`、opacity、负 margin 抵消），关闭后卸载 DOM。
- **抽屉点击发黏**：2.32.2 / 2.34.6 前首帧先 `pause` 等 rAF，点击先停滞一帧。2.34.6 删除 `playOnNextFrame` / `requestAnimationFrame` 逻辑，展开和收起都在点击当帧直接 `animate()`。
- **收起时弹一下 / 闪一下**：旧 `finishClose()` 在 React 卸载前 `anim.cancel()`，取消 `fill:'both'` 后元素瞬间回自然全高 / 不透明。2.34.6 改为不提前 cancel，保持 0 高 / 0 透明直到卸载，`drawerRef(null)` 卸载时才 `stopDrawerAnim()`；fallback timer 在 `DRAWER_CLOSE_MS + 120` 只清理状态。
- **缓动曲线从发黏到生硬**：最终 `DRAWER_OPEN_MS = 400`、`DRAWER_CLOSE_MS = 320`、`DRAWER_EASE = cubic-bezier(0.25, 0.1, 0.25, 1)`；无零速起步、无前端急冲，尾巴滑入；fake animate 测试断言 `pauses === 0` 且 duration / easing 匹配。
- **「目标自迭代」底部笔画被截断**：真实原因是渐变文字 `background-clip:text` 只画在文字行框内，`.row line-height:1` 加上用户字体 / 缩放下汉字下沿落到背景框外变透明。2.34.6 给 `.t` / `.sub` 设 `line-height:1.5`，行高仍 32px 居中不变；用无头 Edge 对照验证并写入源码断言。
- **收尾行副标题颜色**：2.24.3 用 `[data-noop] .dsh-gi-sub` 只给「目标无需迭代」薄荷绿，不误伤暂停 / 受阻的 `dsh-gi-why` 警告色。
- **主题 token 拼错 / 配置页绿色不生效**：2.19 修正 `--dsw-alias-bg-layer-2`、`--dsw-alias-state-warn-primary` 等宿主真实别名，禁止裸 hex（仅艺术品保留 `#fff` / `#000`）；状态三色提升为行与配置页共用规则，配置页「已保存」终于可见。
- **DSH 0.3 模型目录迁移导致下拉退化成输入框**：2.34.1 适配 `remote.models.catalog()`（`models` namespace），兼容旧 `remote.session.modelCatalog()`；读不到才允许手填，已不在目录中的值标记 stale。
- **配置页 / 详情本地化**：`locale/zh.json` / `en.json` 提供 `meta.title`、`meta.description`、`meta.detail`；客户端所有可见文字走词典；配置保存走宿主配置编辑通道，不手改 profile 文件。

### 2.8 运行时、存储、安全与打包

- **目录切换或写入失败不能消掉义务。** 已登记材料挪到授权范围外时保留待核状态，不能越界读取，也不能假装先前已经验收；路径识别保留合法特殊字符，文本送模出口统一脱敏。不声称能自动遮住图片或一切敏感信息。
- **目录卫生按用途辨认。** `promo/` 的海报、渲染源和对比图以及忽略的 `promo-video/` 历史成片/源稿不是运行依赖，也不是临时垃圾；发行白名单不带 `promo-video/`、2× 高清原图或 Git 配置。会话回放 fixture、具名回归与其注册模块保留；注册模块本身不伪装成单独测试。安装包在项目外生成。

- **sidecar 原子写与多 session 隔离**：早期临时文件 + rename 在 Windows 占用时回退原地写；2.35.0 改为独占临时文件写完刷新后再替换，失败保留原文件；按 session + goal 分文件，旧版跨 session 单文件仅只读回退，避免并发/重启写坏。
- **无新 session 事件类型**：插件状态走投影 + 自有 sidecar，不往 session append 未知事件（未知事件可能导致会话无法重开）。
- **诊断轮转**：`goal-iteration-diag.jsonl` 超过 `diagMaxBytes`（5MB）自动丢旧一半，每行带 session id。
- **目录清理**：删 `debug.log` / 一次性 `tools/assemble.mjs` / 死 key 与未用样式变量；发布前确保 `npm pack --dry-run` 列表与 `files` 一致，无临时文件、旧图床失效、调试中间产物。
- **插件包装配**：Host 入口 `index.js` 导出 `apply`、`inject`、`Config`；Client 入口 `client.js` 用 `window.__ModuleLoader__.load({ id:'dsh-goal-iteration', factory })`；`cordis.patch.yml` 插入 `goal-iteration` 行；`package.json` `dsh.bundle.patch`、`dsh.client.platform = 'web'` 与 `inject` 声明宿主包激活顺序。
- **测试与回放**：`npm test` 覆盖 logic / artifacts / host / verdict / projection / client / questions 等基线用例及 2.35 新增的专项用例；`npm run replay` 跑脱敏四轮 fixture；真实用户会话 zip 用来还原时间线回归（如 2.34.6 的 round 0 落地后跨下一轮仍显示）；发布前 `node --check`、`git diff --check`、`npm pack --dry-run` 必跑。

### 2.9 发布与宣传图

- 宣传图必须与版本同步：2.30.1 / 2.34.0 / 2.34.x 各更新一次；README 与插件市场图床使用 GitHub 固定 tag 的 `raw.githubusercontent.com`，避免 jsDelivr 被市场当站外图过滤。
- `promo/compare-234/compare@2x.png` 只进 GitHub 仓库，npm `files` 排除以控制包体；`promo/` 下其余图与说明进 npm，让插件市场、README、npm 读同一组资产。
- 宣传图中的版本号 / 测试数字应与当前包一致：四张 2.34 竖向图在 2.34.6 更新为 `v2.34.6`、`349 TESTS`；`compare-234` 是 2.33→2.34.0 的历史对比图，保留 `v2.34.0` 文案与 tag 链接，不改写历史。
- GitHub 发布三件套必须齐：commit / annotated tag、GitHub Release、Release 上传同名 `.tgz`（与 npm 包一致）；本机 `github.com` 的 git 端口常不通，仓库推送走 REST API，发布后轮询核对 npm latest、GitHub latest release、tag 与 asset 大小一致。
- 只有用户明确要求「发布最新版 / 发布 x.y.z」才发布；未明确要求只整理、验证、提交或准备，不擅自发版。


### 2.10 按版本索引（至 2.37.0）

| 版本 | 主题 |
| --- | --- |
| 2.18.2 | 分隔行落点：补 `anchorSeq`、`groupTree`，修正 `start` 取 seq |
| 2.18.3 | 落地只认本轮自己的审计 |
| 2.19.0 | 停机 edit 不入停滞历史；主题 token；按 agent 注册提示；诊断轮转；用户文档 |
| 2.20.0 | 恢复闭环；预算同源 |
| 2.21.0 | Host 投影 `goal-iteration`；每轮留一行；引用稳定与 schema 永不抛 |
| 2.22.0 | 判决段落与可展开的判决详情 |
| 2.23.0 / 2.23.1 | 判决点名文件；审查修复：首轮误判、预算停机死锁、投影收窄 |
| 2.24.0 / 2.24.1 / 2.24.3 | `anchorHits` 逐字核对；首轮恢复迭代行；收尾副标题配色 |
| 2.25–2.27 | 产物状态审计、当前磁盘 hash、真实工作区、只读产物工具、宣传图入发布物 |
| 2.28.0–2.28.9 | 双通道收口、closure 合并 readIds、shell 产物、headless maintenance、锚点优先预算、首轮单轮行、免环境变量加载、非目标会话隐藏 |
| 2.29.0 | 锚点回到用户原话 + 合同冻结与逐条验收 |
| 2.30.0 / 2.30.1 | 验收合同派生、判据记忆与回归、焦点门禁三路、缺口预警、双停滞；新宣传图 |
| 2.31.0 | `/goal` 防劫持、人工编辑锚点同步、澄清解死锁、视觉核验与变更快照 |
| 2.32.0–2.32.2 | PDF/Office 视觉核验、PPTX/XLSX 解析、手风琴抽屉、纯本色扫光、暂停态编辑同步、稳定性修复 |
| 2.33.0 | 验证器官方问答工具、完成权无空档、跳过轮必留原因、P1/P2 全量修复 |
| 2.34.0 | 提问优先于停车（四个 Host 停车口先问）、“同意但要改”不算接受、真实宿主事件形状修复 |
| 2.34.1 | DSH 0.3 模型目录迁移适配 |
| 2.34.2 | 合同校验失败自改一次、可读停车原因 |
| 2.34.3 | 已回答歧义不重问，仍重复时按回答执行 |
| 2.34.4 | 新歧义同轮接着问，暂停理由不再误报 |
| 2.34.5 | 回答不占补合同机会、中途失败保留确认、大文件不误超时、空回答归一、暂停时编辑不吞聊天回答 |
| 2.35.0 | 按合同选择核验材料、版本与范围；明确确认、可靠停车、持久状态失败保护、投影重放 |
| 2.36.0 | 基于实际增量决定续轮；单份 JSON 字段反证、有限视觉覆盖与授权变化隔离。历史回归 443/443（440 个具名用例、3 个注册模块加载） |
| 2.36.1 | 异步撤权及时中止、部分焦点暂不可测时不重复计量、证据范围恢复、敏感字段遮盖和合同歧义防误放行；不改变前端设计 |
| 2.37.0 | 适配 DSH 0.4.0-alpha.1：模型目录冒号服务键双拼写探测、轮次记录新旧注销路径双兼容、真实 0.4 宿主规则回放；不改变前端设计 |
| 2.34.6 | 新一轮上方迭代行不消失；首轮审计窗口保留行；抽屉展开收起柔和跟手；扫光字底不再截断 |

---

## 三、DSH 的规范与本插件怎么遵守

这一节以 DSH 插件参考（`host-plugin.md`、`ui-plugin.md`、`practices.md`、`configuration.md`、`plugin-details.md`）和宿主源码核对结果为准。宿主版本会变，原则不变：**会话日志是唯一事实来源；扩展点用最弱够用机制；注册即 effect，随上下文销毁；UI 是宿主 UI 的一部分；数据要有版本和兼容。**

### 3.1 一个插件包由什么组成

- 一个 **bundle** 是普通 npm 包，`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`，patch 用 `- insert:` 插入插件行（本插件行 id `goal-iteration`）。
- Host 入口 `index.js`：导出 `name`、`inject`、`Config`、`apply(ctx, config)`，不要混用默认导出的 Service class 形式。
- Client 入口 `client.js`：`package.json` 声明 `dsh.client`（本插件 `platform: 'web'`，`inject` 列出 `@deepseek-ai/dsh-client-ui-conversation` / `-chat` / `-session` / `-locale` / `-api-remotes`）。浏览器通过模块表加载懒工厂 `window.__ModuleLoader__.load({ id, factory(require) })`，React 从宿主模块表拿，不另装 React，不加载宿主 Client 内部包当运行时模块。
- `cordis.patch.yml` 只放行配置和插入项，不重复依赖 `dsh-base` 已挂载的 goal / agent / LLM / session 服务。
- 展示资源必须齐全：`locale/*.json` 里的 `meta.title` / `meta.description` / 可选 `meta.detail`、`./icon`（本插件 `icon.svg`，最大值内），并在 `files` 里包含 patch、locale、icon、详情文档及全部运行期模块。
- 详情文档（`meta.detail`）只做功能、用法与边界，不要塞安装指令；本插件指向 `docs/PLUGIN.md`，README 宣传图使用固定 tag 的 raw 链接。
- `package.json` 声明 `exports`、`files`、`engines.dsh`、peerDependencies（本插件仅 `@deepseek-ai/schemastery`）。本插件兼容区间：`>=0.3.0-rc.2 <0.5.0`；已按本机 0.4.0-alpha.1 源码逐项核对所用宿主/客户端 API，并用真实 0.4 宿主目标规则离线回放。

### 3.2 Host 侧规范与落点

| 规范 | 本插件做法 |
| --- | --- |
| 所有注册必须是 context 的 effect，卸载自动清理 | `apply` 内用 `ctx.effect` / `ctx.on` 注册投影、守卫、事件监听、按 agent 的提示段；`agent.ctx` 注册同时把 disposer 存在插件自己的 effect 台账里，agent 销毁或插件卸载都能拆干净。 |
| 可选服务用 `inject` 或 `ctx.inject([...])`，缺了不能抛 | `officeKit`、`attachments`、`userQuestions`、`workspaceChanges`、`agentDefaultModel` 都按可选服务注入或 `ctx.get`；缺失时降级：无视觉/officeKit 停人工，无 userQuestions 撤掉提问工具与提示。 |
| 禁止新增 session 事件类型 | 不写新事件；状态来自既有 `goal/change`、`turn/start`、`turn/end`、`user/message` 等的投影，和 `~/.dsh` 下自有 sidecar 缓存。 |
| 会话日志是唯一事实源，插件内存是派生缓存 | 锚点快照、合同、判据记忆、产物 manifest 都能从日志 + sidecar 重建；投影可 checkpoint 重放；sidecar 丢失时可回退 create objective / 重新扫描。 |
| 用最弱的扩展点 | 完成权用同步 `ctx.tools.guard`（拒绝 `update_goal` complete/pause），不做全量系统提示替换；提示段用 `agent.ctx.systemPrompt.section`，只对 active agent 输出文本，普通会话空串被宿主省略；不在 waterfall 里乱改请求。 |
| 会话派生状态放 `ctx.sessionProjections` | 注册 `goal-iteration` 投影：`stateVersion:2`、`stateSchema`、`init`、`apply` 纯同步折叠、`wire.viewSchema`/`view`、`summary:false`；无关事件返回原对象，view 引用稳定，视图解析容错；状态 schema 拒绝损坏缓存，让宿主重放。 |
| 等待耐久事件，不轮询 `agent/status` | 监听 `turn/end`、`agent/status` 的 idle 转换等；同步 `disarm` 在 `turn/end` 内完成；验证通过 `agent.runMaintenance` 运行，保证 headless `whenIdle` / flush 排在验证后。 |
| 定时器和异步任务归属 effect | 轮末评估与 pending 验证注册在插件 effect 内；`agent/disposed` 清 pending；诊断文件轮转避免无限增长。 |
| 配置尊重用户 patch 层 | 用 `Config` schema 声明可调项；配置页保存走宿主配置编辑器（`configEditor.edit`），不读/写 profile 的 `cordis.patch.yml`；密钥不写配置，不放日志。 |
| 不把秘密和无关数据送模型 | 产物读取做密钥 redact、有界摘录、越界与忽略目录跳过；验证器只看清单内相关产物。 |

**本插件实际使用/观察的宿主事件与 API：**

- 目标：`ctx.goals.get/edit/pause/resume/complete/block/disarm`，`goal/changed`（`goal/change` 的 op：create / edit / pause / resume / complete / block / clear）。
- 轮次：`turn/start`、`turn/end`（`reason.kind`：completed / interrupted / forked / aborted / max-tokens / error）、`user/message`（`source.kind === 'goal'` 时推进 `roundsStarted`，`round`、`source.revision`）。
- 工具与代理：`ctx.tools.guard`、`agent/created`、`agent/disposed`、`agent/status`、`agent.runMaintenance`、`session/event`、`sessions.flush` / 事件快照、`tool/call` / `tool/result`。
- 提问与产物：`ctx.userQuestions` / 官方 `ask_user_question` schema、`attachments`、`officeKit`、`workspaceChanges`。
- 模型调用：宿主 LLM/路由，配置路由失败回退会话模型，流式收集 + 工具往返。

### 3.3 Client 侧规范与落点

- **不替换应用根，不往 `document.body` 追加**。只在 slot 里注册组件；资源清理走 `ctx.effect` 或组件卸载。
- **对话流行走 Conversation 层提供的注册点**：`ctx.uiConversation.events.register(definition)` + `conversation.chat.node` slot（以 definition 的 `kind` 为 renderer key）。宿主负责分页、Turn/Step 布局与增量装配，插件不监听 `session/event` 自己重扫。
- **Definition 约束**：
  - 必须同时声明 `target` 和 `buildViewNode`；只记录的 Definition 两个都不写。
  - `start(context, match, reader)` 第三个参数才是 reader；context 快照只有 `{key,kind,id,matches,start,state,current}`，没有 projections，也没有 `startSeq`，seq 从 `context.start.event.seq` 取。
  - `start` 不能返回 `undefined`；无记录返回 `{ silent:true }`。
  - `buildViewNode` 写 `anchorSeq` 和 `groupTree`；本插件 `anchorSeq = turn/end.seq + 0.2`、`groupTree = 'turn'`，否则排序 NaN 或卷进过程折叠。
  - 组件 props 是 `node`，不是 `data`；行内容通过 `useProjection('goal')` / `useProjection('goal-iteration')` 读取，Client 不自己折叠 session 日志。
- **样式**：只用宿主 `--dsw-alias-*` 主题 token（如 `bg-layer-2`、`state-warn-primary`、`text-primary` 等）；裸色只留给宣传图 artwork；不写死亮/暗主题。风格、字号、行高、焦点与键盘交互跟宿主对话流一致。
- **本地化**：所有可见文案来自 Client locale service / 本地词典（中英两套）；`aria-label` 与可展开提示同样走词典。
- **插件配置页**：通过 slot 注册页面组件，保存调用宿主配置编辑通道；读不到模型目录时不崩、降级手动填写；兼容 DSH 0.3 的 `remote.models.catalog()` 与旧接口。

### 3.4 数据与状态规范

1. **投影**：`goal-iteration` 只下发当前目标轮次摘要（round、turn、ended、landed、verdict），不包含 objective 正文；历史目标走 `previous`；`summary:false` 让会话列表不付推送成本。
2. **sidecar**：`~/.dsh/goal-iteration-*.json` 只是派生态缓存；按 session + goal 分文件；原子写；先写同目录独占临时文件并刷新，再 rename；Windows 占用或写入失败时不截断现有文件。
3. **统一门禁**：完成权、预算 / 停机、恢复归一化、合同校验、问答、证据门、引用路径校验全部集中在 Host，不在 Client 或提示词里靠自觉。
4. **兼容旧状态**：objective 解析兼容三段 / 四段 / 五段 / 旧「锚点·逐字不改」标题；投影版本改变或持久状态损坏时由宿主从日志重建；展示层的坏输入安全降级，不能借它吞掉坏检查点。

### 3.5 验证、测试与发布规范

- **历史基线与本次签收口径。** 2.35.0 冻结基线 401/401（399 个具名用例 + 2 个模块加载）；2.36.0 为 443/443（440 个具名用例 + 3 个模块加载）；2.36.1 已发布记录为 453/453 个具名用例；2.37.0 实测 456/456 个具名用例全部通过、0 跳过（新增客户端服务名双拼写与新旧宿主轮次记录注销覆盖），并在真实 `0.4.0-alpha.1` 宿主上通过目标规则回放。结果不代表实际桌面已加载此版。

- **分开记证据层次。** `npm run replay` 是四轮展示样本；`npm run replay:host` 用本地官方 0.3.0-rc.4 / 0.4.0-alpha.1 的目标规则比对合法事件前缀并检查旧修订被拒，二者都不等于桌面实机。标准与受限 Windows 环境的 `npm test` 记录具名用例、跳过数；解包与工作树逐文件比对。没有真实模型或桌面数据时，不宣称真实价格、耗时或通用完成率。 目录链接型安装会直接指向已修改的源码，磁盘更新不代表正在运行的宿主已经重载；除非实际验证，不把“未执行安装或重启”写成“运行中的桌面已使用新版”。

- 每个修复先有复现：单元测试或真实事件流回放脚本；回归测试进对应测试文件，`npm test` 全绿才算完成。
- 前端纯逻辑（`resolveRow`、`foldRounds`、词典、主题 token、抽屉参数）尽量放 `logic.js` / `client.js` 可测部分，组件只负责渲染。
- 发布前清单：
  1. `npm test`、`npm run replay`、`node --check`、`git diff --check`；
  2. `npm pack --dry-run` 确认 `files` 包含全部运行文件、locale、icon、docs、promo、测试与工具，排除临时/中间产物；
  3. 更新 `package.json` 版本、`CHANGELOG.md` 用户向说明、README 最近更新与测试数量、宣传图版本 / 测试数字与 README 固定 tag 图床；
  4. 只有主人明确要求发布时才提交、打 tag、推 GitHub（本机 git 端口不通时走 REST API）、建 Release 并上传同名 `.tgz`、`npm publish`；
  5. 发布后核对 npm latest、GitHub Release / tag、asset 大小与本地 `.tgz` 一致，工作树干净。

---

## 四、维护约定

1. **先找真因，再补规则**。不为单个截图加条件分支：优先修正状态查询、折叠规则、门禁口径或 UI 生命周期，让同类问题一起消失。
2. **改语义先改表**。行状态在 `resolveRow` 的 `LOOK` 表，判决文案在 `VERDICT_LOOK`，停机标记在 `PARK` 表；改完同步表测试与 `docs/FLOW.md`。
3. **宿主行为以真实事件为准**。改轮次 / 位置 / 投影前读 `docs/FLOW.md`；不确定时用真实会话日志回放核对 seq 与事件形状，不靠猜。
4. **状态渲染等事件，不抢跑**。首轮用户目标执行中不画行；轮末审计开始才画「目标自迭代」；落地才切「目标已迭代」；暂停 / 受阻 / 完成按表替换；不为了看起来快而提前或硬编码特判。
5. **用户可见变更写人话**。更新日志写「你会看到什么」，少用内部术语；每条修复说明具体场景，避免只有内部实现名词。
6. **保留用户原话和用户文件**。锚点不可改；不删用户自己的文件；清理只删自己生成的临时/构建垃圾，并在发布前跑完整测试与包清单检查。
7. **诚实报告未验证项**。实机验证、测试、回放分别报告结果；未做过的 UI 肉眼检查、未覆盖的宿主版本不写成已验证。

---

## 五、相关文档

- [README.md](README.md) — 功能机制、完整配置、快速上手
- [docs/PLUGIN.md](docs/PLUGIN.md) — 用户使用说明（插件页「详情」）
- [docs/FLOW.md](docs/FLOW.md) — DSH 宿主目标 / 轮次 / 完成权真实流程
- [docs/DESIGN.md](docs/DESIGN.md) — 设计判据与已否决 / 已接受做法
- [docs/DETAIL.md](docs/DETAIL.md) — 代码落点、时序、维护者笔记
- [CHANGELOG.md](CHANGELOG.md) — 逐版本变更和测试计数
- [promo/README.md](promo/README.md) — 宣传图源文件与重渲染方法
