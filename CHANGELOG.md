# 变更记录

## 2.37.0 — 适配 DSH 0.4

**这次更新后，你会看到**

- **在 DSH 0.4 上照常使用。** 客户端读取模型目录时同时识别 0.4 的新服务名和旧版写法，设置页的模型选择不会因宿主升级而消失；旧版 DSH 仍走原来的回退路径。
- **插件重载后不会留下重复的轮次记录。** 新旧宿主注销轮次记录的方式不同，现在两种都支持；界面上的目标迭代行、判决明细与动画样式不变。
- **已用真实 0.4 宿主规则核对目标折叠结果。** 13 个事件前缀的轮数、阶段与目标身份全部一致，过期修订仍被拒绝。

验证：456/456 个具名用例通过，0 跳过；`tools/host-replay.mjs --require-host` 在真实 `0.4.0-alpha.1` 宿主上通过；未调用在线模型、未重启桌面宿主。

## 2.36.1 — 异步边界收紧与收尾修正

- `engines.dsh` 调整为 `>=0.3.0-rc.2 <0.5.0`（不再声明 0.2 系列兼容，放宽到 0.4 系列）。
- 人工暂停、修改目标或收紧权限后，原先挂起的审计不能再启动新的模型请求，迟到判决不能覆盖现场。
- 同一焦点组合中一份证据暂时不可测，不会让此前已计的覆盖被当作新进展；没有实际生产调用的方法分支已清除。看不到可核增量时依原合同保留欠项或停车，不重做有副作用的操作。
- 同版同表、多个实际渲染区域允许合并核对明确范围；有缺口、跨表或更换文件版本不能凑单，整表仍须整表回执。
- 对原话明确约束的 JSON，已确认的坏编码或坏语法不能由模型口头通过。受保护字段的值不返回，也不能充当已经核验的证据；读不到或超上限不谎称文件损坏。
- 目标更替后，历史停机与合同/验证故障仍显示原判词及其原因；不会误显示为“已迭代”。界面样式和动画不变。
- 候选合同的歧义记录结构不合法时不放行；归并测试注册辅助文件，避免把加载模块本身计作行为用例。未删除历史素材。

验证：453/453 个具名用例通过，0 跳过；本次发布未调用在线模型、未安装或重启桌面宿主。

## 2.36.0 — 真有推进才续轮

- 对限定范围的文档审阅，区分新查看的页/单元格与反复查看同一处。当前文件改变后不再继承旧版页面覆盖；查看不等于合格。
- 对原话中明确指定的一份 JSON 交付物和具体字段值，用当前文件的实际内容判断新增、倒退和原地踏步。更改顺序、排版或把已丢失的同一进展反复补回来不能反复换取续轮。原文没有明确定义的条件不升级为验收要求。
- 进展仅影响原定续轮或停滞判断，不提高轮数上限、不授权外部操作、不自动销账。最终提交遇到已明确且能直接核对的字段反证，就退回具体欠项；全部匹配仍不是自动通过。
- 目标被人工修订、授权范围或路由发生变化，不能复用旧的跨轮观察。即使把权限切回原值，也须重新核验；仍然有权限访问的材料可以重新读取、核验。
- 正常立约流程没有增加模型请求。空合同、破损的 JSON 等生成格式问题，先让验证器在限定次数内纠正，再按已有许可路由回退；全部失败时保留现场，不让用户为模型格式错误重写目标。
- 不增常驻工具或默认的模型往返；没有可信量尺或只读替代的方法，照原合同审理或明确停车，不代人重试发送、付款等操作。

验证：440 个具名测试 + 3 个模块加载检查，共 443/443 通过；未安装或启动桌面 DSH。

## 2.35.0 — 按证据验收，不替人同意

- 证据缺口里，“不能接受”“Not OK”“等我确认后再说”不再被当成接受。新问题不能单凭选项相同就复用旧答案，异常账本数据不能抹去之前的欠项。
- 锚点超出上限时先收回自动续轮权；审计中人工改过的目标，过期的错误与结果不能覆盖。
- 保存状态改为同目录独立临时文件写完、刷新后再替换。Windows 遇到占用时保留旧文件，返回失败，不再原地截断。
- 已登记产物不再因切换工作目录静默消失。材料按合同和版本关联，文档版式可指定页或表格范围；纯文字答复、实际工具结果和磁盘文件不再都按同一种文件来验。
- 对话流不再把人工改目标误当本轮审计判决；损坏的轮次检查点由宿主从原日志重建。界面样式和动画不变。
- 使用合成任务测试；Node 共 401/401 通过（399 个具名测试，加 2 个注册模块加载检查）。真实宿主规则离线回放 13 个合法事件前缀全部一致，过期 revision 被拒绝；未启动桌面 DSH，也未调用在线模型。

## 2.34.6 — 修复新一轮上方目标迭代行不显示

**这次更新后，你会看到**

* **上一轮结束、新的一轮已经开始，头上那行「目标已迭代」会稳定显示。** 之前用一句话建目标（`create_goal`）时，首轮结束后的审计和合同问答期间目标仍在进行，行被隐藏；问答填完开了正式迭代轮，首轮这一行又被直接抹掉，于是「继续执行目标」上方空着。现在这两个口子都堵上了。
* **首轮用户目标执行中仍不渲染。** 这一轮跑完、目标开始迭代时，行立刻出现在下一轮「继续执行目标」条正上方并开始扫光；需要问答时问题框出现期间行一直保留，落地后切「目标已迭代」，再开下一轮。
* **每一轮都有自己的一行。** 第 N 轮的行在第 N 轮内容末尾、第 N+1 轮条的正上方；首轮和后续轮走同一套规则。
* **判决明细展开、收起更柔和跟手，不再卡一下、闪一下、发黏或生硬。** 收起动画的结束帧会保持到面板真正卸载后再释放，不再提前取消导致面板瞬间弹回原高度；展开和收起都在点击当帧立即起播（不再先等一帧），并改用平缓加速、长尾滑入的柔和曲线（展开 400ms / 收起 320ms），不再有急冲急停。
* **「目标自迭代 / 目标已迭代」等字的底部不再被截断。** 扫光文字的背景只画在文字行框内，行高过紧时汉字下半截会落在框外而消失；现在给主标签和副标题留足行高，扫光时整字完整显示。
* **宣传图与文档同步到 2.34.6。** 四张竖版宣传图的版本号与测试数更新为 `v2.34.6` / `349 TESTS`；新增 [project.md](project.md)，完整记录插件目标、历次问题与 DSH 插件规范。

**验证**

* 349 条测试全部通过（2.34.6 新增 3 条回归：真实会话时间线里 round 0 落地后在 goal round 1 打开时仍显示「目标已迭代」、`create_goal` 审计中显示自迭代并落地保留、目标轮运行时不出行且轮末审计开始后出行；逐文件 `logic` 94 / `artifacts` 53 / `host` 11 / `verdict` 114 / `projection` 25 / `client` 39 / `questions` 13）。
* `node --check client.js index.js logic.js`、`git diff --check`、`npm run replay` 通过。

## 2.34.5 — 问答与收尾的边角漏洞补齐：回答不占补合同机会，中途失败不丢确认

**这次更新后，你会看到**

* **回答过合同问题，不会再用掉补合同的机会。** 补合同次数现在单独计数，不再和合同修订历史混在一起；之前你只要答过一次合同问题，真正第一次需要补合同时就会被误当成「已经补过」而直接停车，现在可以正常补一次。
* **问答问到一半出错，已经回答的确认不会丢。** 你答完第一条歧义、插件重立合同后接着问第二条时，如果这次合同生成失败而停车，停车里的目标说明仍保留你第一条的回答，恢复后不会让你重答。
* **收尾阶段读大文件、渲染文档不会再被误判超时。** 收口复验调用只读工具时暂停计时，读完重新计时，避免只是读得久就被当成证据不足要人工确认。
* **空回答和全空白回答按「没回答」处理。** 问题卡返回空列表、只点了空白选项或只填了空格时，不再被当成已回答并写出空的「你的回答：」，也不会让验证器拿着空答案反复重试。
* **暂停时只改目标说明，不会吞掉你在聊天里发的回答。** 之前暂停后如果先在聊天里回答、又改了一下目标说明再继续，聊天回答可能被跳过；现在仍会并回锚点一起作为你的确认。

**验证**

* 346 条测试全部通过（2.34.5 新增 2 条：回答合同歧义不消耗唯一一次补合同机会、问答中途失败保留已答确认；并扩展问答卡空白答案断言；逐文件 `logic` 94 / `artifacts` 53 / `host` 11 / `verdict` 114 / `projection` 24 / `client` 37 / `questions` 13）。
* `node --check index.js logic.js questions.js`、`git diff --check`、`npm run replay` 通过。

## 2.34.4 — 合同问答更稳：新歧义当场接着问，回答记在合同里，暂停理由不再误报

**这次更新后，你会看到**

* **回答后冒出的新歧义，当场接着问你。** 你答完问题卡、插件重立合同后如果又出现一条真正新的待确认歧义，会在同一轮问答里继续弹卡，不用先停车再点继续；你留空没答的问题不会被立刻重复追问，而是暂停并提示「你未回答的歧义仍待确认」。
* **没作答、超时、无法提问时理由说真话。** 暂停理由写成「合同歧义仍待确认」，不再误写成「重立合同后该歧义仍在」；只有重立后确实仍是同一个已答问题才这么写。
* **你的确认会跟着合同走。** 问答卡的回答随合同修订一起保存，后续补合同、合同重试、恢复验收都会明确带给你确认过的答案，验收时按它理解对应要求；模型就算把已答问题降级成「非阻塞歧义」，也会被纠正或清掉。
* **补合同补出阻塞歧义也先弹卡。** 验证器发现合同漏了锚点条款、重建合同时如果出现必须问你的问题，会先走问答卡，而不是直接停车。
* **一份合同最多 3 条阻塞歧义。** 和问答卡一次最多 3 题对齐，超过会让模型合并相关问题再交；文案里的【用户确认】不再被当成待确认问题。

**验证**

* 344 条测试全部通过（2.34.4 新增 5 条：确认随合同保存且验收可见、阻塞歧义上限校验、回答后新歧义当场追问、部分作答不重复追问并正确停车、补合同时阻塞歧义先问答；逐文件 `logic` 94 / `artifacts` 53 / `host` 11 / `verdict` 112 / `projection` 24 / `client` 37 / `questions` 13）。
* `node --check logic.js index.js`、`git diff --check`、`npm run replay` 通过。

## 2.34.3 — 回答过的歧义不再重问，目标不再卡在「重立合同后该歧义仍在」

**这次更新后，你会看到**

* **你回答过的问题不会被再问一遍。** 问题卡里的回答会明确作为「用户已确认」交回模型，要求它按回答消解对应歧义并改写合同说明；如果模型重立合同时仍把同一个问题（或等价问题）标成阻塞，插件会把「你已回答了什么」和上一版合同一起回喂，让它纠正一次。
* **模型改不过来时按你的回答执行。** 连续两次仍重复已答问题时，插件直接删掉这条已经解决的阻塞歧义并继续验证，不再暂停重复问你；真正新出现的阻塞问题仍照常暂停确认。

**验证**

* 339 条测试全部通过（2.34.3 新增 3 条：已答歧义的明确回传、重问识别与兜底删除；模型重复已答问题时回喂纠正成功；模型两次都重复时删掉旧歧义继续完成；逐文件 `logic` 92 / `artifacts` 53 / `host` 11 / `verdict` 109 / `projection` 24 / `client` 37 / `questions` 13）。
* `node --check logic.js index.js`、`git diff --check`、`npm run replay` 通过。

## 2.34.2 — 合同没通过校验时先让模型自己改一次，不再误报「验证器故障」

**这次更新后，你会看到**

* **合同写错时会先自动纠正一次。** 你回答完目标合同的提问后，插件带着你的确认重新生成合同；如果模型把你的确认或改写过的句子当成锚点原文引用，校验会拒绝它。现在第一次不通过时，插件把具体问题和上一版合同一起回喂给同一个模型，让它逐条改对再交；改对了就继续验证，不会暂停目标。
* **确实改不对才停车，理由说人话。** 连续两次不合格才暂停，判决写「合同未通过校验」并写明是哪条要求出错（例如「要求 r5 的 quote 不在锚点里」），不再显示「验证器故障 / 目标发生错误」。恢复后会自动重新生成合同。

**验证**

* 336 条测试全部通过（2.34.2 新增 3 条：合同校验失败回喂问题后重试成功、两次不合格按 `contract` 判决停车并给出可读理由、问题反馈块内容；逐文件 `logic` 91 / `artifacts` 53 / `host` 11 / `verdict` 107 / `projection` 24 / `client` 37 / `questions` 13）。
* `node --check logic.js index.js client.js`、`git diff --check`、`npm run replay` 通过。

## 2.34.1 — 修复 DSH 0.3 模型目录迁移后「指定模型」退化成输入框

**这次更新后，你会看到**

* **插件详情页的「指定模型」重新变回下拉选择框。** DSH 0.3.0-rc.4 把模型目录从 `remote.session.modelCatalog()` 迁到了 `remote.models.catalog()`（`models` namespace）。客户端此前仍读旧接口，读不到目录就按设计退化为手填 id；现在优先用 `ctx.get('remote.models').catalog()`，在 0.2.x 旧宿主上回退 `remote.session.modelCatalog()`。`remote.models` 不写进 `inject`（0.2.x 没有这个服务，写成必需依赖会让整页加载不了），兼容区间不变。

**验证**

* 333 条测试全部通过（2.34.0 的 331 条 + 2 条客户端回归测试：`models.catalog()` 优先、旧宿主 `session.modelCatalog()` 回退；`client` 35 → 37）。
* `node --check client.js`、`git diff --check` 通过。

**使用时注意**

* 桌面端 DSH 需完全退出再重启（点窗口关闭只会最小化到托盘），新的 `client.js` 才会加载。

## 2.34.0 — 提问优先于停车，并按真实宿主事件形状修复证据与门禁

**这次更新后，你会看到**

* **插件自己会先问你，不再只靠验证器「想起来」调用提问工具。** 原本四个会直接把目标暂停的地方，现在都先弹官方问答框：合同里必须由你确认的歧义（答案并入目标说明后重立合同，通常不用停）、验证器的 `criterionDispute`（答案带回同一轮重判）、验证器把疑问只写在理由里的空焦点停机、以及「目标已达成 · 证据待补」的产物缺口（明确接受即完成）。只有你跳过、超时，或宿主没有问答框 / 本轮提问次数用尽时才会停下，而且停下时一定写明是「问过没答」还是「无法提问」——不会再出现验证器自己有疑问却直接暂停、连问都没问的情况。
* **「同意但还要改」不会被当成放行。** 证据缺口的确认要求明确接受；回答里带「但」「还要改」「不过」等反对或修改要求时一律按未接受处理，目标照常停下等你补证据。
* **Host 的提问与验证器的工具调用共用一轮的提问额度。** `askUserMax` 现在是整轮的总预算；需要更多余量时在 profile 里调高。

**这一轮（结构化疑问、合同歧义选项与模块拆分）**

* **验证器可以直接写「要问你什么」。** 判决 JSON 新增可选 `question`：`DEFAULT_VERIFIER_SYSTEM` 说明只在 `nextFocus` 为空、唯一障碍是只有用户能回答的疑问时填写；`normalizeVerdict` 保留并清洗它（trim，上限 1000 字）。`questionFromVerdict` 优先用显式 `question`；没有时才从 `reason` / `left` / `missing` 做收紧的启发式回退——要有明确请人确认／决定／选择／告诉我的措辞，或同时带问号与选择／是否问句；光有问号或「这能算完成吗？」这类反问不再触发提问。空焦点停机前 Host 会用 `verdict-doubt` 先问一次，有回答就带着它重问同一轮，没回答才停车。
* **合同的 blocking 歧义可以带选项。** `CONTRACT_SYSTEM` 要求能枚举时给 2–4 个 `options`（`label` 必填、`description` 可选），不能枚举就不给；`normalizeContract` 保留并清洗（label ≤120 字、description ≤240 字、最多 4 项），`validateContract` 校验形状。`questionsFromAmbiguities` 把 options 原样映射进 `ask_user_question` 的选项；`resolveContractQuestions` 改为 `askSession.runQuestions(questionsFromAmbiguities(contract, 'contract'), signal)`：每条 blocking 歧义一张独立问题卡（id `contract-1`、`contract-2`…，最多 3 张），不再拼「问题1/2」文本，回答照旧并入目标说明后重立合同。
* **两个强制停车判决收进 `questionParkVerdict`。** `parkContractAmbiguity` / `parkCriterionDispute` 共用它（`forcePark: true`、空 `nextFocus`、带 `auditNotice` / `auditFocus`），不会因为 carried 账本被兜底焦点续轮；停车理由保持原样。
* **`askUserMax` 默认从 2 调到 3**（`index.js` Config `.default(3)` 与 `logic.js` `resolveConfig` fallback 3，两处一致）。
* **删掉 `createAskSession` 未用的 `lastOutcome` 状态与 accessor。**
* **模块拆分（行为不变）。** `createArtifactToolkit` 搬到 `artifact-toolkit.js`（564 行）；`streamVerifier` / `callVerifier` 搬进 `verifier-runtime.js` 的 `createVerifierRuntime` 工厂（191 行，宿主消息构造器由 `index.js` 注入）；`index.js` 只剩装配与判决落地；`package.json` 的 `exports` / `files` 加入这两个模块。

* **`git diff --check` 不再对 CRLF 改动行报警。** 新增 `.gitattributes`，对本来以 CRLF 存储的 `client.js`、`tests/client.test.mjs` 声明 `whitespace=cr-at-eol`；此前这两个文件的新增行被 git 的空白检查当成 17 处 trailing whitespace（只是行尾 CR，无功能影响）。

**修复**

* **停车出口收拢为一个 `parkGoal`。** 之前 `applyVerdict` 的 stopped 分支、`parkBrokenRound`、`parkObjectiveOverBudget`、验证器失败的 catch 各写各的 `composeObjective` + `editGoal` + `pause`；现在这四个直接停车点（以及经由 `applyVerdict` 的合同歧义、判据异议、证据缺口、未回答疑问）都走同一个 `parkGoal(agent, goal, spec)`：合成 objective、`parkPatch` 留一轮余量、CAS 编辑、仅在仍 active 时暂停。源码里 `ctx.goals.pause(` 只出现一处，`host.test.mjs` 加了结构断言。
* **闭包失败后的提问也被接上了。** 收口（closure）模型这一轮答坏时，原本即使你明确选了「接受当前产物，完成目标」，流程仍然会走到 `parkEvidenceGap` 把目标暂停（且 `decision.note` 是 undefined，停车理由不带提问结果）。现在 accepted 分支会像闭包正常失败/门拒绝两条路径一样设为通过并 `complete`；补了「闭包回答不可读 → 提问 → 用户接受 → 目标完成」的回归用例。
* **提问逻辑拆成独立模块。** 新增 `questions.js`（`ask_user_question` schema、问题/答案归一化、`createAskSession`、疑问识别与提问措辞）与 `sidecar.js`（每目标 JSON sidecar 存储）；`index.js` 不再内联这两块，模型工具调用与 Host 强制提问走同一个会话，预算与超时不会漂移。
* **未回答的疑问会停车而不是自己继续跑。** 验证器明确说需要人决定、而问题没得到回答时，Host 不再把账本当兜底焦点续轮（那等于替用户做了决定并烧掉一轮预算），而是带着账本停车，点播放从原处继续。
* **PTC 结果不再丢。** DSH 0.3.0-rc.4 的 PTC 结算事件是 `tool/ptc-dispatch`（载荷 `subCallId/name/content/isError`），不是 `tool/ptc-dispatch-end`。`turnResults` 与 `collectRoundEvidence` 两者都认（兼容旧日志）；失败的 PTC 调用不再被当成成功写入。
* **证据按 callId 关联。** 真实 `tool/result` 消息只有 `toolCallId`、没有工具名；`collectRoundEvidence` 改用 callId 关联 `tool/call` / `tool/ptc-dispatch-start`，修掉读 `.env` 的原始正文漏进验证器、以及同名调用互相覆盖的问题（旧的无 callId 日志保留按名回退）。
* **shell 非零退出不再当成功。** bash/pwsh 对失败命令保持 `isError:false` 且不持久化 `exitCode`，只在文本尾部写 `[exit code: N]`（以及 timeout / signal / still-running / sandbox 标记）。新增 `shellResultStatus`，`collectChecks`、回读、观察与删除判断统一使用；失败测试不再计为成功检查或回读，失败的 `rm`/`mv` 不再产生假 `missing`。
* **`enabled:false` 真正停用。** 完成权守卫、每 agent 提示段、`goal/changed` 的预算/锚点同步与 `turn/end` 审计全部尊重开关。
* **CAS 跳过不再卡死目标。** `applyVerdict` 在目标切换、revision 变化或 phase 非 active 时 `unsee` 该轮，避免 active+disarmed 永远不再被审。
* **门禁与展示一致。** `artifactSection` 与清单一样保留全部 relevant 行（元数据超长降级为紧凑行），不再出现门禁要求读、验证器却看不到的死结。
* **验证器问答走宿主超时协议。** `userQuestions.ask` 传入 `timeoutMs`（宿主显示倒计时并返回 `ASK_TIMED_OUT`，本地计时器仅作旧宿主兜底）；subagent 来源会话不再提供注定被 `DELEGATED_CALLER` 拒绝的提问工具。
* **浏览器半。** `finishClose` 先取消仍在 paused/fill:both 的 WAAPI 动画再丢引用；`aria-controls` 只在面板实际挂载时设置；`foldRounds` 的 turn 域统一为安全非负整数，避免异常事件让整张投影视图被 schema 归一为空。
* **测试。** 331 条通过（七个测试文件逐个 `node` 实测：`logic` 90 / `artifacts` 53 / `host` 11 / `verdict` 105 / `projection` 24 / `client` 35 / `questions` 13；2.34.0 新增 31 条 = 前一轮 24 + 本轮 7）。前一轮新增了 `tests/questions.test.mjs`，以及用真实 `tool/result` 形状（无 name / 无 exitCode）的回归测试，`tool/ptc-dispatch`、CAS unsee、`enabled:false`、`artifactSection` relevant 上限的用例，提问优先四个出口的端到端用例（合同歧义先问后停、判据异议先问后重判、理由里的疑问先问、未回答则停车并写明原因、证据缺口被明确接受后完成、拒绝或含糊回答则停车），旧宿主忽略 `timeoutMs` 时提问超时仍返回 `timeout` 而不是抛成「验证器故障」，以及提问会话共享预算 / 跳过 / 超时 / 失败、明确接受与「同意但要求修改」的区分、sidecar 作用域与原子读回的单元测试，以及「所有停车走同一个 parkGoal、`ctx.goals.pause` 只出现一处」的结构断言；本轮 7 条覆盖判决 `question` 字段的提示词与归一化、显式 `question` 优先与收紧的启发式回退、合同歧义 `options` 的提示词／保留／拒绝坏形状／映射进问题卡、`askUserMax` 默认 3（loader schema 与 `resolveConfig` 两处）、合同歧义与判据异议共用 `questionParkVerdict` 的结构断言，以及 blocking 歧义按独立问题卡提问的端到端用例；两条 mtime 依赖测试补了 `utimesSync` 以消除同刻重写的抖动。
* **宣传图更新到 2.34 版，新增 2.33.0 → 2.34.0 版本对比图。** 四张竖版宣传图与 README 图床链接同步到 `v2.34.0` / 331 条测试（`promo/douyin-234/`，旧的 `douyin-233` 套图已撤下）；新增 `promo/compare-234/compare.png`（1600×1600）与 `compare@2x.png`（3200×3200）版本对比图，一图说明 2.33.0 → 2.34.0 的六层进步（先问 / 问准 / 问完 / 证据 / 门禁 / 结构）与四个前后数字，并附 `render.ps1` 可重渲染。npm 包只带 `compare.png`，`@2x` 留在 GitHub 仓库。

**验证**

* `npm test`：**331 / 331 通过**（`logic` 90 / `artifacts` 53 / `host` 11 / `verdict` 105 / `projection` 24 / `client` 35 / `questions` 13）。
* `npm run replay`：`tests/fixtures/stream-park-resume.jsonl` 逐事件回放通过。
* `git diff --check` 通过（`.gitattributes` 只忽略这两个原以 CRLF 存储的文件的行尾 CR）。
* `npm pack`：46 个文件、7.0 MB（解压 8.0 MB），包内为 2.34 套图与 `compare.png`，不含旧版 `douyin-233` 与 `compare@2x.png`。

## 2.33.0 — 审判模型问答框与全量 P1/P2 修复

**这次更新后，你会看到**

* **验证器可以在审计中途向你提问。** 当某个疑问只有人能回答、且答案会改变本轮判决或下一轮方向时，主验证器可以调用官方问答框 `ask_user_question`；你的回答作为工具结果回到**同一轮**审计，不用等到下一轮才生效。如果锚点或合同明确说「由我确认」「等我确认」「经我同意」，而证据里还没有确认结果，验证器会**在本轮直接问**，不会只把确认清单写进下一轮焦点让执行模型去问。默认一轮最多问 2 次、单次最多等 3 分钟（`askUserMax: 0` 关闭）；跳过或超时按现有证据判决，相关条目记为 `unknown` 或留在账本（`left`）里，不会因此判通过。合同生成与闭包收口不提问；宿主没有问答服务时自动降级为不提供这个工具。
* **完成权不再有空档，被跳过的轮末一定留下原因。** 只要目标仍是 `active`，模型调用 `update_goal` 的 `complete` / `pause` 都会被守卫拒绝——会话恢复后 `active + disarmed` 的状态也不能再无审计收工。被用户停止、token 截断或上游报错的目标轮不再静默挂着：插件写回原因与账本后暂停，点播放从原处继续。
* **锚点不会再被自己正文里的区段标记截断。** 锚点里出现整行的 `【目标说明】` / `【上轮遗留】` / `【验收】` 等标记时（例如目标就是写一份目标文档样例），解析不再把锚点切半、把残余原话冒充成别的区段；确实无法判定区段时人工 `/goal edit` 会保留原锚点快照，而不是把截断结果写成新锚点。锚点条款引用同时收紧为「同一行、最小长度、词边界」，`100` 这样的半截不再算逐字命中。
* **交付物清单的三个盲区都补上了。** 超过 `maxArtifacts` 时 relevant 条目全部保留，其余行转成 `archived` 并保留路径与哈希（归档批次本身封顶）；`dist/`、`build/` 等本轮真正写入或 `present` 的目录不再整体隐身；跨轮 relevant 产物被显式删除后保留 `missing` 让门禁拒绝，只有「本轮创建又本轮删除」才会移出。密钥过滤补齐 `credentials.json`、`secrets.yaml`、`.envrc`、证书/私钥族与 `.aws` / `.ssh` 等目录，diff、round evidence、产物摘录与 `read_artifact` 共用同一条过滤，密钥正文不再送进验证器。
* **验证器更稳、更省，判决更难被截断骗过。** `finish=max-tokens` 且 JSON 由截断修补而来时不再直接采纳，账本截断会触发 8192 扩容重问；工具读取（页面渲染、问答等待）各自独立计时，健康路由不会因为读得久而熔断 10 分钟，回退失败也只记实际尝试的路由；产物哈希按 `size + mtime` 短路，大清单不再每轮全量重算；OOXML 提取先做线性预剪，畸形文档不会冻结宿主；锚点超预算改为停车提示，而不是每轮把整段锚点塞进上下文。
* **更少有歧义的「人已确认」，以及更完整的界面与兼容性。** 视觉停车后只有明确的肯定回复（且产物哈希未变）才算人工确认，「继续 / ？」这类裸确认不再放行全部图片，`.zip` 等不可预览二进制也不再走视觉豁免；工作区文件、diff 与工具输出被验证器系统提示明确标成不可信数据（`read_artifact` 返回的文本、图像与 Office 渲染结果另加 `【不可信数据·仅作证据】` / `【数据结束】` 围栏）。同一会话创建第二个目标后，上一段目标的对话流行不再整段消失（Host 保留 `previous` 视图）；浅色主题对比度、状态 `aria-label`、`aria-controls` / Esc、`forced-colors` 焦点环与模型目录载荷形状校验一并补齐。`engines.dsh` 改为 `>=0.2.2-rc.5 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0`，已在 `0.3.0-rc.2` 上核实，市场安装与升级不会再被 `incompatible-version` 拦下。

* **宣传图更新到 2.33 版。** 插件市场、README 和 npm 包里的四张竖版宣传图，图内版本号与测试数换成 `v2.33.0` / 300 条，旧的 2.30 套图已撤下。

**修复**

* **P1-1 完成权守卫与轮末状态**：`completionLocked(goal)` 只看 `phase === 'active'`，守卫与提示段共用同一谓词；`turn/end` 的 `aborted` / `max-tokens` / `error` 三个跳过点与无法补审的修复轮统一走 `parkBrokenRound`，写 `PARK.verifier` 原因、保留焦点与账本并暂停（诊断 `round-parked`）。实测发现该 park 不能在 `session/event` 回调内同步写目标（宿主会以 `session append cannot reenter` 拒绝），已改为延迟一个宏任务并在执行前重读目标，兼容宿主已先暂停的情况；补了对应的回归测试。
* **P1-2 / P2-12 锚点解析与引用**：`composeObjective` 为正文中出现的空区段标记写占位，保证反向扫描找到真实空区段；`parseObjective(text, { strict: true })` 要求标记按 canonical 顺序出现且每个整行标记都能被解读，否则整篇当锚点；`quoteAnchor` 改为按行匹配、ASCII 最短 4 字符（中文 2 字符）、词边界对齐。
* **P1-3 / P2-5 / P2-6 / P2-13 清单与账本**：`capManifest` 保留全部 relevant 行，把超出的非 relevant 行转成 `archived`（路径/哈希不丢，归档批次封顶）；`IGNORED_SEGMENT` 收窄到依赖与缓存（`node_modules` / `.git` / `__pycache__` / `.cache` / `.next` / `.nuxt` 等），`dist` / `build` / `coverage` 的本轮写入不再隐身；删除只在本轮创建时移出；`normalizeVerdict` / `normalizeContract` 的安全上限统一为 100 条并显式报 `CONTRACT_TOO_MANY`，溢出计数由 composer 处理；账本短式溢出行的解包与 resume 不再缩水；清单 sidecar 写前轮转 `.bak`、解析失败回退备份；行寻址返回 `totalLinesExact: false` 表示截断文本的下界。
* **P1-4 密钥管道**：`SECRET_NAME` 扩到复数、证书/私钥族与 `.aws` / `.ssh` / `.gnupg` / `.docker` 路径段；`collectWorkspaceDiff`、`collectRoundEvidence`、`artifactSection` 与 `read_artifact` 共用同一套 redact，命中只留 basename 与原因。
* **P1-5 兼容区间**：`engines.dsh` 同时接受 0.2 系列与 0.3 的 RC；版本号 2.33.0。
* **P2-1 / P2-2 判决与路由稳定性**：截断修补出的判决强制扩容或重问；每次模型调用、工具阶段与问答等待分别计时，`onToolStart` 清空 attempt 窗口、`onToolExecuted` 从零重新计时；路由熔断只记实际尝试的 key，`afterTools` 的错误不算路由坏。
* **P2-3 / P2-4 / P2-7 / P2-8 性能与输入边界**：`snapshotFile` 先比 `size + mtime`，相同则复用旧 hash；OOXML 解析前做线性标签配平预检（`tagBalance` / `stripPairedBlocks`），不平衡的整段跳过；锚点超 `maxObjectiveChars` 直接 `parkObjectiveOverBudget`；验证器系统提示声明文件正文 / diff / 工具输出为不可信数据，`read_artifact` 的文本、图像与 Office 渲染结果用 `【不可信数据·仅作证据】` / `【数据结束】` 围栏包裹。
* **P2-9 / P2-10 / P2-11 人工确认与浏览器半**：视觉确认改为显式肯定语义（拒绝裸 ack / 否定词，只接受明确肯定且哈希未变的 `image`），人工确认不再覆盖 `.zip` 等不可预览二进制；补齐浅色对比度、`aria-label` 拼接 sub、`aria-controls` + Esc、`aria-live` 与 `forced-colors` outline；模型目录改用 `Array.isArray` 守卫并兜底手填；Host 的 `previous` 视图保留最多两个旧目标的轮次，创建第二个目标后历史行仍可画。

**验证**

* `npm test`：**300 / 300 通过**（在 2.32.2 / 260 条基线上新增 40 条回归，覆盖 active+disarmed 守卫、破轮末停车（含延迟到 append 发布结束后）、严格锚点解析、清单上限/忽略目录/跨轮删除、密钥三通道过滤、截断判决 8192 扩容、工具循环超时与路由熔断、`size+mtime` 哈希复用、OOXML 线性预剪、100 条上限与 `CONTRACT_TOO_MANY`、账本溢出保留、锚点超预算停车、不可信数据围栏、显式人工确认与仅 image、`previous` 历史行、目录载荷形状校验、`quoteAnchor` 同页与最小长度（含 PDF 这类三字 token）、manifest `.bak` 与行寻址、workspace diff 密钥过滤）。
* `npm run replay`：用 `tests/fixtures/stream-park-resume.jsonl` 逐事件回放，行文案与判决归属一致。
* `npm pack`：38 个文件、5.3 MB，包内只带 2.33 的四张新宣传图，旧的 2.30 横版与竖版图都不在包内；`package.json` 已用 `JSON.parse` 校验。

## 2.32.2 — 暂停态锚点编辑同步、纯本色逐字提亮扫光、丝滑判决抽屉与全项目稳定性修复

**这次更新后，你会看到**

* **暂停中修改 `【锚点】` / `【目标说明】` 立即传递到合同与验证器。** 目标因「目标合同待确认」或「合同判据待确认」暂停后，直接在目标卡片里编辑 `【锚点】` 再点播放，锚点快照会同步更新并触发合同重生成，不再沿用旧锚点反复停机；同时区分人工编辑与执行模型运行中 `update_goal(edit)`，防执行模型在 armed 轮内劫持锚点；编辑 `【目标说明】` 也会正确失效旧的 blocking 合同缓存，且不把编辑前的闲聊噪声重新拼回锚点。
* **纯本色逐字提亮扫光与丝滑判决抽屉。** 活跃行扫光改用单层 `background-clip: text` 逐字本色提亮（移除 `text-shadow` 蒙版光晕），`.hl` 复制层仅负责两侧细线柔光；判决面板展开/收起改用 `rAF` 同步首帧的平滑 S 曲线 Web Animations（`height: 0px ↔ scrollHeight`、`cubic-bezier(0.4, 0, 0.2, 1)`、`overflow-anchor: none`、`contain: layout style`），去除双层 Grid 嵌套重排与负 `margin-top` 反向拉扯，支持中途无缝折返与 `anim.onfinish` 精确卸载，并在 `prefers-reduced-motion: reduce` 与 `forced-colors: active` 下正常展示。
* **全项目逻辑、产物闸门、运行时与设置页深度加固。**
  * **核心状态机（`logic.js`）**：`gateContractVerdict` 强制用合同 `critical` 覆盖模型输出防降级绕过；重写 JSON 容错提取修复围栏内 Windows 路径（含 `\u`）与悬空键截断；`citedPaths` 支持中文/Unicode 目录、带空格引号路径与 `:line` / `#L` 行号及紧贴中文尾缀，排除 URL 与 HTTP 动词误判；`composeObjective` 在长 `brief` 下优先保留焦点、判决、验收与账本配额；`parseObjective` 独立行扫描避免锚点正文出现区段标题字样时被截断；修复停滞检测（准则推进豁免粗账本误判与震荡检测）、`goalHistory` 去噪、`lastGoalRound(events, goalId)` 隔离、跨轮 `removedTodos` 与 `resolveConfig` 空串/`null` 容错。
  * **产物审计与闸门（`artifacts.js`）**：修复删除早期产物后 ID 重复碰撞、`apply_patch` 删除误报未跟踪写入、未回读 `stale`/`unchecked` 状态跨轮被洗白、`withinRoot` 对不存在路径/悬空符号链接的边界校验；区分已删图片（`REF_MISSING`）与不可读视觉产物；支持 `humanConfirmedIds` 放行人工确认且哈希未变的视觉产物；0 字节文件返回明确空文件提示；修复 DOCX `<w:del>` 修订残留、PPTX `<a:br/>` 换行、XLSX `<si/>` 索引错位与 `<rPh>` 假名、ZIP 解析边界与多行/管道验证命令识别。
  * **宿主运行时（`index.js`）**：补审孤立轮次改用 `triggerTurn` 判断不再永跳过；锚点/合同/轮次 sidecar 按 `<sessionId>__<goalId>.json` 跨会话隔离（兼容旧文件只读回退）；对话澄清改按 `seq` 去重，短回复（如锚点子串 `"JSON"`）也能解锁合同；`UNREADABLE_VISUAL` 停车记录产物哈希并在用户对话确认后闭环完成；按路由隔离 `manifest` 克隆与重试标记；容错 `read_artifact` 空数值参数与 `contractGap: false` / 空对象；`toolsDegraded` 路由跳过无效重问并免于 `VERIFIER_NOT_READ` 死循环；收口通道继承 8192 预算并支持截断重试。
  * **前端交互（`client.js`）**：落地细线扫光改用独立 `scan-land` 关键帧确保长审计后重播；`stopped`/`broken` 轮次无论是否最新轮均保持琥珀色暂停；组件实例切换 `goalId:turn` 时重置抽屉与动效状态；历史行仅渲染单层标签无隐藏残留；设置页 `maxRounds` 支持清空重输与 `1..256` 整数校验、保存成功提示不被宿主确认瞬间冲掉、选完路由后模型占位符切换为「选择模型」。

**使用时注意**

* 桌面端 DSH 升级后需完全退出宿主进程并重启，以加载最新 `client.js` 与 `index.js`。
* 历史会话中未带 `sessionId` 前缀的旧 sidecar 文件仍可自动只读兼容，新写入统一按会话隔离。

**验证**

* 260 条测试全部通过（在 2.32.1 / 237 条基线上新增 23 组回归测试，覆盖暂停态锚点/说明编辑同步、防执行模型劫持锚点、孤立轮次补审、跨会话 sidecar 隔离、短澄清解死锁、视觉人工确认闭环、`critical` 防降级、Windows 路径 JSON 修复、中文路径引用、单调产物 ID、`stale` 持久化、OOXML 细节、WAAPI 可打断抽屉与设置页交互）；`npm run replay` 与 `npm pack --dry-run` 全部通过。

## 2.32.1 — 前端动效丝滑升级：手风琴判决抽屉、全结局交接与历史防重播

**这次更新后，你会看到**

* **判决面板展开与收起改用手风琴动画。** 点击对话流分隔行展开「判决 / 对应锚点 / 理由 / 路由」不再瞬间硬跳；通过外包层成对关键帧（`grid-template-rows` `0fr ↔ 1fr`、`opacity` 与 `margin-top: -6px` 平滑抵消）实现 240ms 展开与 200ms 合拢，收起播完后干净卸载 DOM；保持纯粹无箭头居中排版，仅在可点击行悬停时微弱提亮。
* **活跃扫光更聚焦文字，全结局统一平滑交接。** `iterating` 阶段预先在 DOM 保留 `.cur` 与 `.nxt` 双层节点并改用 32% 柔边光窗在文字区停顿聚光；无论从「目标自迭代」切入「目标已迭代」「目标已完成」，还是转入「目标已暂停」「目标受阻」「目标无需迭代」，都走双层平滑换字（`受阻` 附带一次克制的珊瑚红轻脉冲；`共 N 轮 · 账本已清` 延迟 120ms 随标题同步落定）。
* **回看历史对话不再重播交付动画，且全面走纯 GPU 合成。** 组件初次挂载即处于历史终态或已迭代状态时标记 `data-settled`，跳过最后扫光与 `.hl` 复制层渲染，滚动长列表更轻省；移除文字 `blur(2px)` 与 `drop-shadow` 重绘，改为 `opacity`、`transform` 与 `text-shadow`；设置页切回指定路由双栏与保存状态提示补齐微动画，并在 `prefers-reduced-motion` 下全面关闭。

**使用时注意**

* 行为与后端验证机制与 2.32.0 完全一致；本次改动仅作用于前端呈现与交互体验。
* 桌面端 DSH 更新后需完全退出宿主进程并重启，以加载最新 `client.js`。

**验证**

* 237 条测试全部通过（在 2.32.0 / 236 条基线上新增前端动效契约测试，校验历史静态行 `data-settled` 防重播、实时跃迁 `data-from-live` 双层节点、手风琴抽屉开关卸载时序与纯 GPU 样式约束）；`npm run replay` 与 `npm pack --dry-run` 通过。

## 2.32.0 — PDF/Office 逐页视觉核验、PPTX/XLSX 解析与校验脚本回读修复

**这次更新后，你会看到**

* **PDF 与 Office 文档正式接入视觉核验通道。** 可选注入 DSH 原生 `ctx.officeKit` 渲染引擎（兼容 `ctx.get('officeKit')`）；当验证器模型声明支持 `image` 模态且宿主具备 `officeKit` + `attachments` 时，`read_artifact` 可对 `.pdf` / `.pptx` / `.ppt` / `.docx` / `.doc` / `.xlsx` / `.xls` 按页或工作表渲染 PNG 图像并返回 `ImageBlock`（支持 `mode` / `pages` / `sheet` / `range` / `dpi`），真正审阅幻灯片与 PDF 排版、文字和图表质量。对 `.pptx` 默认同时返回渲染图与提取文本；大页数或单页超大 PDF 自动分批/降 DPI 重试并提示翻页，渲染失败对 `.pptx` 自动降级回纯文本；缺少视觉能力、宿主未提供 `officeKit` 或遇到不支持的图片格式（如 `.bmp`/`.tiff`）时，门禁明确区分原因并直接停车交人工确认，不再空转收口。
* **零依赖支持 `.pptx` 与 `.xlsx` 结构化文本解析。** 抽象带大小与解包上限保护的通用 `readZipEntries`（按 Central Directory 读真实压缩长度，容忍 `<a:t/>` / `<a:p/>` / `<row/>` / `<t/>` 等自闭合空标签），`.pptx` 按 `presentation.xml` 真实页序提取页数、画布尺寸（16:9 / 4:3）、每页文案与演讲者备注，`.xlsx` 提取表名、共享字符串与单元格值；纯文本验证器也能直接核验内容。
* **不再误杀自写校验脚本，中文文件名不再漏检。** 写入脚本后直接以 `python` / `node` / `pwsh` / `bash` 成功执行该脚本本身（exit 0，如 `python verify_ppt.py`）计为对该脚本的有效回读（不误标命令行参数文件，且拒绝 `-c`/`-e` 内联执行与非零退出码）；shell 输出扫描升级为 Unicode 匹配，裸中文相对文件名可正常入账。
* **全插件深度审查与状态修复。** 路由回退/重试按路由重建 `toolkit`（避免视觉能力串用或读取预算跨重试不重置）；合同歧义、判据异议与待人工确认暂停正确归类为 `stopped`、在 UI 最新行显示琥珀色「目标已暂停」（故障时正确展示「目标发生错误」副标题，不再被 `landed` 误显为绿色「目标已迭代」），并在点播放恢复后自动剥离旧暂停提示；首轮即暂停的 `create_goal` 同样展示暂停行；`tools/replay.mjs` 对齐 `client.js` 全参数；锚点 sidecar 记录 `resolvedQuestionSeq` 防止后续对话重复拼接 `【用户补充确认】`；空锚点不再先 `disarm` 再跳过或写空 sidecar；`read_artifact` 读回状态在各路径持久化回 manifest；诊断日志遵循 `DSH_GOAL_ITERATION_HOME` 并自动建目录。

**使用时注意**

* 图片与 PDF/Office 视觉核验需要验证器模型声明 `image` 输入模态（PDF/Office 逐页渲染还需宿主提供 `officeKit`）；未满足时门禁会明确提示缺失项并保持「目标已达成 · 待人工确认」停车行为。
* `officeKit` 与 `attachments`、`workspaceChanges` 一样为可选宿主注入，旧宿主与纯单测环境自动降级，无破坏性变更。
* 本次修改包含 `client.js`，桌面端 DSH 升级后需完全退出宿主进程再重启以加载新前端脚本。

**验证**

* 236 条测试全部通过（在 2.31.0 / 226 条基线上新增 10 条单元测试与端到端集成测试，覆盖 `.pptx`/`.xlsx` OOXML 解析与自闭合 XML 标签容错、自写校验脚本运行回读与非零退出拒绝、裸中文文件名识别、`officeKit` PDF/PPTX 多模态视觉渲染、大文档与单页超大 PDF 自动降级、不支持 `.bmp` 图片防空转收口、路由回退重建 `toolkit`、合同/证据停车归一化及暂停/故障行 UI 状态）；`npm run replay` 回放测试通过；`npm pack --dry-run` 打包检查通过。

## 2.31.0 — 锚点防劫持与澄清解死锁，迭代反馈升级，接入宿主变更快照与视觉核验

**这次更新后，你会看到**

* **在已有对话里敲 `/goal` 不会再跑偏成旧聊天。** 区分 `/goal` 命令建目标与 turn 内 `create_goal`，非首轮会话创建目标时不再把更早的普通聊天劫持成锚点；人工执行 `/goal edit` 修改目标时，锚点快照会同步更新，下轮审计不再静默覆盖回旧目标。
* **合同歧义或判据异议暂停后，回复即可继续。** 暂停后用户在对话里补充答复再点播放，插件会把最新澄清并入锚点快照并重生成合同，不再因复用旧的 blocking 合同反复停车死锁。
* **执行模型下一轮看得更清楚、收敛更快。** `【验收】` 每条附带实时进度标记（`[已通过]` / `[未通过]` / `[回归!]` / `[待核验]`）；`【上轮判决】` 上限从 200 字提升到 480 字，不再把具体缺陷理由截成半句；预算紧张时 `nextFocus` 支持用 `criterionIds` 合并推进多条未满足的关键要求，并要求写清“现状差距 + 具体动作 + 轮末自检方式”。
* **验证器看得更全，大文件和图片也能核验。** 本轮证据截断改为头 35% + 尾 60%（保住轮末最终改动与测试输出），同时采集 PTC 内部调用与检查命令输出尾部；接入 DSH 原生 `workspaceChanges`（可选）捕获静默脚本改动并把 unified diff 摘要送给验证器；`read_artifact` 支持 `lineStart`/`lineEnd` 行号读取与 `query` 关键词检索；当验证器模型支持图像输入且宿主提供 `attachments` 服务时，可直接视觉核验图片产物（纯文本模型仍保守停车交人工确认）。
* **更少误判与卡顿。** `str_replace_editor` 的 `view` 改为计入回读而非写入；显式删除非锚点临时脚本/重命名草稿不再把目标永久锁死在 `ARTIFACT_MISSING`；粗粒度大条款在“产物有真实改动且账本持续缩小”时不再被 `criteria` 规则误判停滞；`runMaintenance` 透传宿主中止信号，用户取消或插话不再卡死到验证器超时；主验证器调用统一加 `temperature: 0`、`sessionId` 与 `max-tokens` 8192 扩容重试；收口（closure）通道补齐合同门禁、`quoteAnchor` 后置校验与路径核验。
* **两轮 `create_goal` 完成行补齐轮次副标题。** round 0 人类首轮 + 1 个 goal round 完成时正确显示 `共 2 轮 · 账本已清`。

**使用时注意**

* 多模态图片核验需要验证器模型声明 `image` 输入模态；未声明时保持 2.30 的「目标已达成 · 待人工确认」停车行为。
* `workspaceChanges` 与 `attachments` 均为可选宿主注入，缺失时自动回退到原有扫描与文本通道，不影响兼容性。
* 本次修改包含 `client.js`，桌面端 DSH 升级后需完全退出宿主进程再重启以加载新前端脚本。

**验证**

* 226 条测试全部通过（原 209 条 + 新增 17 条回归测试，覆盖 `/goal` 防劫持、多轮回指续写、合同澄清解死锁、`/goal edit` 同步、closure 合同与引文防穿透、`runMaintenance` 取消、`str_replace_editor(view)`、临时文件清理、`workspaceChanges`、多模态视觉核验、`max-tokens` 8192 扩容、多条款焦点合并、进度标记与大条款停滞豁免）；`npm run replay` 回放测试通过。

## 2.30.1 — 宣传图换成 2.30 版

**这次更新后，你会看到**

* 插件市场、README 和 npm 包里的宣传图，换成 2.30 的一套四张竖版；旧的四张横版已撤下。
* 四张图只讲更新后的变化：验收同源、暂停不丢、跨轮记得、空转早停；功能没有改。
* 竖版是 1200×1500（4:5），适合抖音图文和手机阅读。

**使用时注意**

* 功能和 2.30.0 完全一样，不需要重建目标。
* npm 上 2.30.0 仍保留；2.30.1 是当前最新版。

**验证**

* 209 条测试全部通过，回放测试通过；发布包检查通过。

## 2.30.0 — 验收更一致，暂停不丢活，跑偏会更早提醒

**这次更新后，你会看到**

* **执行时看到的【验收】和最后检查用的清单，是同一份。** 不会出现你按 A 做、收尾却按 B 判；关键要求（必须全部满足才能完成）会全部保留，不会被“最多 8 条”截掉。
* **让你继续做时，指的一定是真没做完的那条。** 如果收尾检查指错，会尽量改到真正未完成的关键要求；改不了，就按未完成清单继续，清单也空了才停。不会嘴上说停、实际又开一轮。
* **从第二轮开始，会记得上一轮做过什么。** 上一轮已经通过的验收，这一轮会重新核对；如果这轮把上一轮做好的东西弄坏了，会在理由里点名。关键要求被弄坏会阻止完成，普通要求只提醒，不单独卡住。
* **连续几轮没有实质进展时，会更早停。** 不再只看“待办文字有没有变”，而是看有没有任何要求真正变成“已完成”；一直没有，就暂停，避免空转烧轮数。
* **剩余轮数不够做完关键要求时，会提前说。** 会提示哪些能合并做、哪些要先做，不会到最后一轮才发现做不完。
* **判断不了的验收会停下来问你。** 如果某条要求从目标原话里根本没法判断，收尾检查会暂停问人，不硬猜、不耗光预算；暂停时原来没做完的清单会保留，回答后同一轮可以重新检查。
* **两轮目标的记录不会再少一轮。** 之前可能只记住后一轮，上一轮的验收状态被覆盖；现在按实际那一轮分别记录，第二轮能正确看到第一轮做过什么。

**使用时注意**

* 暂停不是失败，是让你确认；确认后继续，之前没做完的清单还在，暂停也不会自己又跑起来。
* 关键要求未满足会阻止完成；普通要求被弄坏只会在理由里提醒，不会单独阻止完成。
* 这次只改插件本身，不动 DSH；界面显示也不变，已有目标不用重建。
* 真机测试时遇到过一次收尾检查 60 秒没响应，目标按设计暂停；等一会重跑后两轮完成。遇到突然暂停，先看提示，不一定是任务失败。

**验证**

* 209 条测试全部通过，回放测试通过。
* 在真实 DSH `0.2.2-rc.5` 上跑了两轮目标：第一轮只写第一个文件，第二轮写第二个文件并读回核对，最终完成；首跑因收尾检查超时暂停，退避后复跑通过。

**清理**

* 删掉了一些没人用的旧代码、测试里的残留变量，以及一份没人引用的旧设计稿；功能没有变化。

## 2.29.0 — 锚点回到用户原话，验证器先立合同再逐条验收

**改动**

* 锚点不再从 `create_goal.objective` 的第一段取。`create` 时从该 goal 之前的人类 `user/message` 固化 `AnchorSnapshot`（`segments` / `anchorHash` / `source` / `contextIncomplete`），连续「继续 / 按这个 / 就按这个做」会向前回溯成「上一条真实目标 + 当前续写」，`source: user-message-thread`；写进 sidecar `~/.dsh/goal-iteration-anchors/<goalId>.json`，之后任何 `edit` 都不改它。sidecar 丢失时从 create objective 回退，旧目标第一次审计时补建。
* `create_goal.objective` 里执行模型写的摘要不再冒充锚点，退为 `【目标说明】`（`MARK.brief`），与锚点冲突时以锚点为准；目标从五段变六段：锚点 / 目标说明 / 上轮遗留 / 本轮焦点 / 上轮判决 / 验收。`parseObjective` / `composeObjective` / `unparkObjective` 全链路带 `brief`，旧三段、四段、五段目标仍兼容。
* 验证器第一次审计先独立生成 `GoalContract`：只输入锚点 +【目标说明】（可选 `contractGap` 补漏），不输入本轮证据或执行模型自述；合同包含 `goalReading` / `requirements`（逐字 `quote`、`critical`、`evidenceNeeded`）/ `doneDefinition` / `blocking` 歧义，冻结在 `~/.dsh/goal-iteration-contracts/<goalId>.json`。
* 判决阶段按合同逐条验收：`criteria` 必须覆盖所有 critical、id 必须来自合同；`passed:true` 必须关键项全 `met`、账本为空、无 blocking 歧义；任何 iterate 的 `nextFocus` 必须绑定一条 unmet critical（`nextFocusCriterion`，只有一个 unmet 时自动绑定），绑不上就清空焦点停车；`ledger` 项必须绑定合同 criterion，不能凭空加账。
* 验证器发现合同漏项只能返回 `{"contractGap": {...}}`，`quote` 必须逐字命中锚点；Host 作废本轮判决并重生成一次合同（`revision + 1`，保留最近 3 版 history），每个锚点最多补一次，再漏就停车。合同有 blocking 歧义时在验证器判决前直接 `pause`，不猜、不迭代；恢复后同一轮会重新可审。
* 合同调用被 token 预算截断时（首 token 为空，或输出半截 JSON），同路由用 8192 预算和**新的完整超时窗口**重试一次，再失败才换路由/停车；避免 reasoning 路由把预算花在思考上后把一次正常的合同生成误判成验证器故障，也避免重试继承第一次已耗掉的时间。
* `DEFAULT_VERIFIER_SYSTEM` 改为「十样东西」：第零步先读目标合同；`criteria` / `ledger` 在合同存在时不再可选；输出示例增加 `contractGap`。
* `client.js` 未改目标行显示逻辑，投影字段结构不变；本轮只改插件侧，DSH 宿主源码一行未动。

**测试**

* 190 条测试通过（`npm test`），`npm run replay` 通过。新增覆盖：`create_goal` objective 从用户消息重建、连续「继续」回溯、headless 启动词不进入锚点、锚点快照 hash、`【目标说明】` 往返与旧五段兼容、合同字段 / quote / critical / blocking 校验、合同输入不含本轮证据、contractGap quote 校验与重生成一次、同一锚点合同跨轮最多补一次、blocking 歧义在验证器前 park、合同门禁降级 / 未绑定焦点丢弃 / blocking ledger 必须绑定合同；原有路由回退测试同步改为「合同调用 + 判决调用」各一次。
* 真实 DSH `0.2.2-rc.5`、不设 `DSH_INSTALL_DIR`、一个临时 profile 安装 2.29.0 tarball：单轮 `create_goal` 会话 `session-…` 的 `create_goal.objective` 只有摘要「执行 omega 文件的创建与校验任务」，插件从 create 前人类消息固化锚点并把 objective 改成六段式（锚点 / 目标说明 / 焦点 / 判决 / 验收），合同 4 条 critical 全部由验证器按锚点逐字引用，最终 `passed:true`、`phase=complete`、`roundsStarted=0`、round 0 `landed:true`，`goal-2290c.txt` 内容 `omega`；锚点里没有 `headless` 启动词。
* 真实 DSH 多轮指代：第一轮只让模型记住目标并回复 `ready`，不建目标；同一会话第二轮只说「继续」，模型才调用 `create_goal`。锚点快照 `source:user-message-thread`、2 段，正文是「上一条完整目标 + 继续」，目标说明仍是模型摘要；合同 4 条（3 条 critical，无 blocking），`passed:true`、`phase=complete`，`goal-anchor2.txt` 内容 `omega`。第一次同场景在合同回复 350 字符处被 `max-tokens` 截断，目标被误停车；补上「截断也重试 8192」后复跑通过。
* 真实 DSH 两轮迭代：第一轮只写 `omega`，合同 6 条 critical；验证器在判决前发现合同漏了「当前轮只做第一轮」的锚点要求，报 `contractGap`，Host 作废判决并重生成合同（`revision 2`，7 条 critical）；判决为 `iterate`，`nextFocusCriterion` 绑定未满足的「第二轮追加 done」，自动开第二轮；第二轮写入并读回 `omega / done`，`passed:true`、`phase=complete`、`roundsStarted=1`。真实日志覆盖了 `contract-gap → contract-regenerated → iterate → 第二轮 complete` 全链路。
* 最终包复跑两轮：合同 7 条 critical 一次生成、无 gap，round 0 `failed` / round 1 `passed`，`phase=complete`；日志 `contract-loaded revision=1` 确认合同加载保留 revision，合同重试使用新的完整超时窗口，不再继承第一次调用已耗掉的时间。
* 真实 DSH 合同阻塞路径：会话 `session-…` 的合同生成 3 条 blocking 歧义后，验证器尚未被调用就 `pause`，目标写回「目标合同待确认」；确认后同一轮可重审（`unsee`）。非目标会话 `session-…` 为 `no-goal`，正常回复 `ok`，不出现目标行。
* web profile 回归：2.29.0 装入 `dsh-goal-2287-web3`，`dsh --profile dsh-goal-2287-web3 --no-open --port 4173` 启动成功；带 token 的根页面 200（41.5 KB），bootstrap 含 `"id":"dsh-goal-iteration"` 和 client.js 入口，client bundle 200（49.4 KB）；`--dump-config` 含 `goal-iteration / dsh-goal-iteration`；停止后端口关闭。

## 2.28.9 — headless 免环境变量，非目标会话不出目标行

**修复**

* Host 包解析不再只认 `DSH_INSTALL_DIR || process.cwd()`。现在按 CLI 入口（`process.argv[1]`，真实 headless 的 `.../app.asar/dsh/node_modules/.../cli.js`）、Electron `process.resourcesPath`、`process.execPath` 旁安装目录、当前目录、插件自身依次尝试解析 `@deepseek-ai/dsh-llm` / `cosmokit` / `schemastery`；显式 `DSH_INSTALL_DIR` 仍保留为第一优先兜底。真实 headless 不设该变量也能加载。
* 前端在 `goal` 投影存在但 `phase` 缺失/非法时直接不画；`goal === null`、`goalId === ''`、rounds 投影不属于当前 goal 时同样不画。「目标已迭代 / 目标无需迭代」只可能来自真实目标行，非目标会话即使残留旧 round 数据也不会出现。

**测试**

* 173 条测试通过（`npm test`）。新增 2 条：Host 侧用假 CLI 入口、删除 `DSH_INSTALL_DIR` 后仍能加载；客户端侧非目标/半加载 goal 面（含 `cleared` / `archived` 相位） + 旧 round 数据不画行，且真实 goal 行仍正常。
* 真实 DSH `0.2.2-rc.5` 不设 `DSH_INSTALL_DIR`：非目标会话 `session-…` 的 `goal.current=null`、`goal-iteration` 为空，正常回复 `ok`；单轮 `create_goal` 会话 `session-…` 仍为 `phase=complete`、`roundsStarted=0`、round 0 passed/landed，产物 `goal-2289.txt` 内容 `omega`。
* 最终包重新打包后复核：非目标 `session-…` 的 `goal` 行为 `null`、`goal-iteration` 为 `goalId:""` 空轮，回复 `ok`；单轮 `session-…` 仍为 `phase=complete`、`roundsStarted=0`、round 0 passed/landed。web profile 无 `DSH_INSTALL_DIR` 启动成功，`client.js` HTTP 200 且包含相位守卫。

## 2.28.8 — create_goal 单轮也显示「目标无需迭代」

**修复**

* `create_goal` 的人类初始 turn 发生在目标创建之前，真实事件流里没有 goal round 记录；单轮目标直接 `complete` 后 `roundsStarted = 0`、`rounds = []`，前端没有行可画。投影现在在 `goal/change create` 时标记 `initial`，`turn/start` 已有目标则清掉标记，`turn/end` 仅在「初始 turn 尚未开 goal round」时登记 `round: 0`；`/目标` 命令先 create 再开 turn，因此不会被误加 round 0。`roundsStateSchema` 持久化 `initial`，旧 checkpoint 缺省 false。
* 前端行选择只在「当前 turn 没有 goal round、目标 `phase=complete`、`roundsStarted=0`、没有任何 goal round」时使用当前 turn 的 round 0；多轮 `create_goal` 的人类首轮仍然隐藏。`resolveRow` 增加 `iterated`：有 round 0 时 `roundsStarted ≥ 1` 即算迭代过，没有 round 0 时仍按 `roundsStarted ≥ 2`，避免把「1 个人类 turn + 1 个 goal round」误判成「无需迭代」。

**测试**

* 171 条测试通过（`npm test`）。新增 4 条：投影侧覆盖 `create_goal` 单轮 round 0、`/目标` 不造 round 0、多轮 `create_goal` 的 round 0/1/2 编号与视图；客户端覆盖单轮「无需迭代」、一轮 goal round「已完成」、多轮人类首轮不画行。
* 真实 DSH `0.2.2-rc.5` 单轮 `create_goal`：1 个 turn、`phase=complete`、`roundsStarted=0`，投影 `rounds=[{round:0,turn:1,ended:"completed",verdict.kind:"passed",landed:true}]`，判决 `passed:true`，产物 `single-2288.txt` 内容 `omega`；预期前端显示「目标无需迭代」。
* 真实 DSH 两轮 `create_goal`：`roundsStarted=1`，投影含 round 0 failed 与 round 1 passed，`phase=complete`；预期只画 round 1 并显示「目标已完成」，不误判「无需迭代」。

## 2.28.7 — 锚点标题只留「锚点」

**改动**

* 目标段首标题从 `【锚点·逐字不改】` 缩成 `【锚点】`，五段结构其余不动。`parseObjective` 同时认旧标题，已在会话日志里的旧目标不会整段掉进锚点；新写入、README、DESIGN / DETAIL、宣传图和前端样例统一用新标题。

**测试**

* 167 条测试通过（`npm test`），`npm run replay` 通过；覆盖率 all files 97.24% line / 86.53% branch / 92.24% funcs，旧标题兼容由原有的三段目标回归继续覆盖。

## 2.28.6 — 锚点预算把段标记和截断点都算进去

**修复**

* 2.28.5 的「锚点超预算才整体保留」只看锚点正文长度，没把锚点标题行算进 cap。锚点 280–289 字、cap 300 时，原始切片会在标题后留下半截焦点标记，尾部 `…` 会粘在锚点最后一个字或半个 `【` 上；`parseObjective` 读出来的锚点已经不是用户原文。现在按锚点块（标题 + 换行 + 正文）计费，并对截断候选再解析一次：只要锚点不等于原文，就整份返回，绝不让省略号接在用户原话上。回归覆盖 280 / 287 / 288 / 289 / 295 / 900 六个边界。

**测试**

* 167 条测试通过（`npm test`），`npm run replay` 通过；覆盖率 all files 97.25% line / 86.60% branch / 92.23% funcs，产物门回归保持全绿。

## 2.28.5 — 锚点优先于预算，扫描失败不再有第二条保存路径

**修复**

* `composeObjective` 不再在锚点本身超过 `maxObjectiveChars` 时截断整份目标。锚点是用户原话，全文保留；目标整体因此可以超过插件预算，由宿主自己的上限决定是否接受。只有锚点未超预算时，才按 cap 截断可选尾部。原「硬上限优先」测试拆成两条：锚点超预算必须逐字完整；锚点放得下时仍守住 cap。

* 删除审计成功后 gate 后面的第二次 `saveManifest`：扫描成功块已经写过一次，重复写只会无谓刷新 sidecar。现在 sidecar 只有扫描成功后的一个写入口，扫描失败保持原文件。补上此前缺失的回归：用一次性 getter 让 `scanArtifacts` 抛错，断言目标不会 complete、原 sidecar 逐字不变——此前只靠代码路径保证，测试没有钉住它。

**测试**

* 167 条测试通过（`npm test`），`npm run replay` 通过；覆盖率与产物门回归保持全绿。

## 2.28.4 — 扫光文字不再被白字盖住，目标完成改说「已完成」

> 2.28.3
>
> 真机上看到两件事
>
> ：扫光经过「目标自迭代」时，字被一层白光盖住，不像两侧细线那样自然被照亮；目标通过后最新轮仍说「目标已迭代」，没有「目标已完成」。两处都在前端状态行。

**修复**

* 扫光叠层不再用不透明白字。复制行现在沿用底行的 `--gi-ink`，文字只加青色 `text-shadow` bloom 和轻微 `brightness`，字形颜色不变；线仍是原来的 `--gi-lit` 渐变。叠层与原行同字、同宽、同位置，才不会再出现「白字盖住原字」。

* 交叉淡入的选择器同时命中底层和高亮层：`data-done` / `data-complete` 不仅切底层文字，也切叠层的 `cur` / `nxt`，扫光最后一趟不会再把旧词打在新词上。

* 有副标题的行（例如「共 N 轮・账本已清」）在高亮层放一份 `visibility:hidden` 的等宽占位；此前复制行少了副标题，flex 宽度不同，标签会横向漂移，白字正好压在原字上。

* 新增 `data-complete`：最新轮 `phase === 'complete'` 且目标真的迭代过（`roundsStarted ≥ 2`）时，显示「目标已完成」并带「共 N 轮・账本已清」，更早的落地轮保持「目标已迭代」。单轮目标首轮直接收口、没有开下一轮（`roundsStarted = 1`）仍显示「目标无需迭代」，不把一次没有发生过的迭代说成完成。

* `resolveRow` 增加 `roundsStarted`，最新轮的 `complete` 优先于 `landed`；`LOOK` 增加 `complete`，`label()` 让「已完成」也走自迭代 → 完成的双层交叉淡入，测试状态表与皮肤断言同步。

**测试**

* 165 条测试通过（`npm test`），`npm run replay` 通过；新增三条回归断言，分别锁住「锚点正文里的段标记不被当成新段」「目标文本回环后早先轮的 landed 不丢」「回放能打印完成态」；原有的扫光 ink、幽灵占位断言保留。

**卫生**

* 发布前清理：删除 `callVerifier` 循环之后不可达的 `return`；审计扫描失败时不再把空/半截 manifest 写回 sidecar；段标记只认行首，锚点正文里出现「【本轮焦点】」不会被切成新段；`landed` 在审计落地时记到轮上，目标文本回环后早先轮不再误判为未落地；产物路径键按平台处理大小写，短读文件不再返回部分 hash；`tools/replay.mjs` 补 `complete` 词条并把 `roundsStarted` 传进 `resolveRow`。

* 前端清理：删掉 paused/blocked 永远匹配不到的 `.cur` / `.nxt` 规则与重复 fade；`prefers-reduced-motion` 下同时关掉文字 bloom；bloom 改用 `--gi-done` 的 `color-mix`，浅色主题跟随宿主而不是写死薄荷绿。

* 发布物清理：README 的固定版本 CDN、`promo/src`、`promo/README.md`、四张 PNG 与 DESIGN 的现行版本统一到 2.28.4 / 165；删除旧 `dsh-goal-iteration-2.28.3.tgz`、运行期 `debug.log`，未跟踪的预览页不再留在插件目录。

## 2.28.3 — headless 轮末验证改 maintenance，消除 inactive context

2.28.0/2.28.2 的 `dsh headless` 一次性运行里，`turn/end` 后启动的 fire-and-forget 验证器会在进程退出后访问 `ctx.llm` / `ctx.goals`，报 `cannot get required service ... in inactive context`。2.27 的 active context 寿命窗口约 5.4 秒，2.28 验证器更重时直接掉出；同一时期 web/SDK 长驻进程能通过，问题集中在 headless runner 的退出生命周期。

**修复**



* `maybeVerify` 不再直接启动异步 IIFE：同步预检完成后把验证登记为 pending，由 `agent/status` 的 idle 转换（`prepend`）在 agent 真正空闲时用 `agent.runMaintenance` 启动。maintenance 会让 `agent.whenIdle()` 继续等待，headless 的 `whenIdle` 循环、`sessions.flush`、`io.exit` 因此都会等验证结束；web/SDK 走同一路径，验证先于下一轮 reservation。

* 如果 idle 转换被其他 maintenance 占住，pending 保留，在该 maintenance 的 `whenIdle` 结束或下一次 idle 时重试；`agent/disposed` 清理 pending，避免对已销毁 agent 无限重试。

* 判决为 iterate 后，验证器在 maintenance 内等到 round driver 把下一轮 goal message 放进 `inbox.nextTurn` 再返回；否则 headless 会在 `resume` 与 reservation 之间的空隙退出，第一轮判决虽已落地，第二轮却永远不跑。

* 新增回归用例「a running agent defers its verdict to maintenance at the idle transition」：`turn/end` 时 agent 仍 running，不启动验证；idle 转换才启动 maintenance，判决完整落地。新增「an iterating verdict waits for the next goal round to enter the inbox」：判决 iterate 后 maintenance 必须等下一轮进 inbox 才结束。

**实机**



* headless probe（flash）：`session-…`，`verify-start` → `verdict` 约 3.1 秒，`passed:true`，目标完成。

* headless probe（reasoner，另在 probe 副本注入 8 秒验证延迟以跨过旧 5 秒窗口）：`session-…`，`verify-start` 23:37:48.627 → `verdict` 23:37:59.834，11.2 秒，目标完成，进程 `EXIT=0`；旧实现会在窗口外报 `inactive context`。延迟只存在于临时 probe 副本，源码与交付包未包含。

* headless probe 多轮：`session-…`，第 1 轮验证 23:41:19.800 → 23:41:27.303（7.5 秒，已越过旧 5 秒窗口）判未通过并 iterate；第 2 轮在 23:41:33.941 自动开始，验证 8.3 秒后 `passed:true`，目标完成，进程 `EXIT=0`。

* 全套 161 条测试通过（`npm test`），`npm run replay` 通过。

**卫生**



* 发布前清理：移除 `index.js` 未使用的 `resolve` 导入、测试里三个未使用变量、`tools/replay.mjs` 中无人引用的 `loadRowRule` 导出；`.gitignore` 补 `*.tgz`；删除 2.28.1/2.28.2 旧包。

* 宣传图与 README 统一到 2.28.3 / 161 条测试：图内版本号与测试数、`promo/README.md`、四张 PNG 全部重渲染，README 的固定版本 CDN 链接同步指向 `@2.28.3`。

## 2.28.2 — shell 产物取证与显式轮次上限

2.28.1 之后的两条边界项：shell 写文件时如果只输出 `written`、不在 stdout 点名路径，产物不会进 manifest；`create_goal` 显式传 `max_goal_rounds: 4` 时会被 profile 的 `maxRounds: 8` 立刻改写。

**修复**



* `collectObserved` 对成功的 shell 结果新增一条来源：命令本身是 PowerShell 写入器（`Set-Content` / `Add-Content` / `Out-File` / `New-Item` / `Copy-Item` 等）时，从命令文本里提取它点名的文件，作为 observed 候选。候选仍不是 `writes`，必须由验证器 `read_artifact` 回读才能过闸；静默 shell 不再漏出产物清单。

* `pathsInCommand` 增加裸相对文件名识别（`Set-Content -Path c1.txt` 这种没有分隔符的形式），只接受可识别的文件扩展名，不会把 `budget-one` 之类的值当路径。

* `budgetPatch` 的语义改为「显式值优先、配置做默认与上限」：`create_goal` 显式给的 `max_goal_rounds` 保留，不再被 `cfg.maxRounds` 覆盖；宿主默认 256 仍对齐到配置；配置调低仍可下压但永远不低于已用轮数；预算停机后调大再 `resume`，才会把上限抬到新配置。

* 新增回归用例：静默 shell 写入 `Set-Content -Path silent.txt` 仍进入 manifest 且状态为 `unchecked`；显式 `maxGoalRounds: 4` 在 `create` 时不被配置 8 改写。

**实机**



* 真实 DSH web（`dsh-goal-228-web`，`maxArtifactToolCalls: 3`）显式 4 轮目标：`goal/change` 的 create /edit/complete 三个版本都是 `maxGoalRounds: 4`，没有 `budget-synced`。

* 同一运行时的静默 shell 目标：`pwsh` 只执行 `Set-Content -Path c1.txt ...; 'written'`，`artifact-scan` 记录 `writes:0, artifacts:1`；验证器 `read_artifact` 读到正文本，判 `passed:true`，目标完成。

* 全套 159 条测试通过（`npm test`）。

## 2.28.1 — 实机 closure 保留首轮审计已读产物

2.28.0 的真实 DSH web 验证暴露：closure 的 `gateVerdict` 只拿到 closure 自己工具的 `readIds`，首轮审计已经读过的产物会被当成未读；多产物目标因此反复 park 在「证据待补」，closure 成功路径走不到。

**修复**



* closure 的证据门改为合并集合：首轮审计 `toolkit.readIds` ∪ closure `closureToolkit.readIds`。首轮已读的产物继续算证据，closure 只需补读真正缺失的部分。

* `closure` 诊断的 `readIds` 同步记录合并后的集合，不再只显示 closure 自己读过的 id。

* 新增回归用例「a closure keeps the reads the first audit already proved」：两产物目标，首轮审计读 a1，closure 只补读 a2，必须完成且不 `resume`。

**实机**



* 真实 DSH web 运行时（`dsh-goal-228-web` profile，`maxArtifactToolCalls: 3`）四产物目标：首轮审计读 a1/a2/a3，closure 补读 a4/a1/a2；合并后 `closure ok:true`，goal `phase:complete`，`roundsStarted:0`，事件只有 `turn/start:1`，没有第二轮。

* 全套 158 条测试通过（`npm test`）。

## 2.28.0 — 双通道收口：目标达成与证据合规分开判

2.27 的 `passed` 同时承担了三件事：目标是否达成、产物证据是否充分、流程是否合规。结果是「目标已经做完，只差一次产物补读」也会被当成未完成，写 `nextFocus` + `resume`，白开一轮；账本 / 验收漂移又把这类轮次拖到预算耗尽。2.28 把判决拆成三层：语义 `outcome`、证据 `proof`、流程 `process`。只有语义 `UNMET` 才允许新开 goal round；`MET + EVIDENCE_GAP` 只做一次同快照 closure。

**修复**



* `gateVerdict` 返回结构化 `gate`：`failureClass`（`NONE` / `EVIDENCE_GAP` / `PROCESS_GAP` / `UNREADABLE_VISUAL`）、`blocking`、`repairable`、`allowPass`、`outcomeMet`、`review`、`problems[]`、`affectedArtifacts[]`。旧的 `passed:false` 与中文 `reason` 保留，旧调用不受影响。

* 新增问题码：`WRITE_NOT_TRACKED`、`WRITE_NO_READBACK`、`ARTIFACT_MISSING`、`ARTIFACT_UNREADABLE`、`ARTIFACT_UNREADABLE_VISUAL`、`ARTIFACT_STALE`、`ARTIFACT_UNCHECKED`、`ARTIFACT_NO_READBACK`、`VERIFIER_NOT_READ`、`REFS_MISSING`、`REF_UNKNOWN`、`REF_UNREADABLE`、`REF_UNREADABLE_VISUAL`、`REF_HASH_MISMATCH`、`REF_NOT_FRESH`、`REF_NOT_RELEVANT`。

* **目标已达成、仅证据不足**：`maybeVerify` 在 `passed:true` 被 gate 拒绝后，只允许一次 `CLOSE_EVIDENCE`。closure 复用同一个 `input`、同一份 manifest 和新的只读工具包，只允许补读缺失产物、核对 `artifactRefs`、对同一目标重判；不写文件、不改验收、不提出新工作。closure 成功直接完成；失败 / 超时则 park「目标已达成・证据待补」，不 `resume`、不占新 goal round。

* **视觉 / 二进制缺口**：图片、二进制或 `REF_UNREADABLE_VISUAL` 归 `UNREADABLE_VISUAL`，直接 park「目标已达成・待人工确认」；只要存在一个视觉缺口，即使同时缺 `artifactRefs` 也走人工复核，不混成普通证据缺口。

* **未结账本 / 关键验收不得被收口抹掉**：`semanticMet` 要求 `passed:true` 且没有未结账本项、没有未 met 的关键 criterion；否则走正常账本路径。`parkEvidenceGap` 只在真正的语义 MET 上使用，不会把旧账清空。

* `applyVerdict` 支持结构化 `criteria` / `ledger`：绑定到已 `met` criterion 的账本项由 Host 自动销账；`ledger` 与 `left` 同时出现时取并集，不让一个字段静默抹掉另一个；全部关键 criterion 已 met 时不再接受新的迭代焦点。

* `nextFocus` 支持对象 `{criterionId, instruction}`；焦点指向的 criterion 不在未满足集合时丢弃，避免「再润色一下」空轮。关键 criterion 未 met 且验证器没给焦点时，用 criterion 原文作为下一轮焦点，不再直接停死。

* `unchecked` 旧产物可由 closure 的 `read_artifact` 证明：`readIds` 视为已读，hash 用当前文件，`REF_NOT_FRESH` 不再拦；`ARTIFACT_STALE` 仍保守 park（文件被外部改过，不能用一次读假装没发生）。

* 验证器已经 `passed:true` 时，不再先做一次「未读产物」重问再进 closure：`gateWillClose` 直接把证据缺口交给 Host 的收口通道，少一次同义调用。

* `DEFAULT_VERIFIER_SYSTEM` 明确 `passed` 只回答锚点目标是否满足；目标已满足但产物没读全时仍给 `passed:true`，证据缺口写 `missing`，由 Host 收口；有未结账本或关键 criterion 未 met 时必须 `passed:false`。

* 新增 `closure` / `closure-failed` / `closure-parked` / `gate-parked` 诊断；`gate-parked` 带 `failureClass`、`repairable` 和问题码，便于区分「目标没做完」与「证据没补齐」。

**测试**



* 新增 11 条收口与语义门用例：通过但未读产物 → 一次 closure 后完成、无 `resume`；closure 仍不读 → park 且不新开轮；视觉缺口 → 人工确认且不调用 closure；结构化账本绑定 met criterion → 自动销账完成；焦点指向已 met criterion → 不开新轮；关键 criterion 未 met 的 `passed:true` → 改判并继续；未结账本 + 证据缺口 → 保留账本、不被 park 抹掉；`unchecked` 旧产物经 closure 读取可通过；视觉缺口 + 缺 `artifactRefs` 仍归人工复核；closure 补读后判定目标未达成 → 走正常续轮，不 park 成「已达成」；closure 省略旧账本 → 旧账仍保留，不能完成。

* 全套 157 条测试通过（`npm test`）。

## 2.27.1 — 宣传图进入发布物



* 四张 3200×1800 宣传图（主视觉 / 机制 / 前端 / 为什么）与 `promo/README.md` 纳入 npm `files`。

* README 增加宣传图区，使用固定版本 CDN 引用；同一组 PNG 随 GitHub 仓库同步，npm 包和 GitHub 读同一份资产。

* 运行时代码不变，146 条测试仍全绿。

## 2.27.0 — 验证器看真实工作区，逐个读产物再判决

2.26.1 在桌面目标里遇到一个真实误判：会话工作目录本来是一个真实工作区，`artifact-scan` 却把 root 落成了桌面进程的 profile 目录，于是 `write` 写的 Markdown、生成脚本全被当成越界文件，python-docx 生成的 DOCX 也没有登记；验证器只看到空清单，就以「没有 id/hash」判未通过。文件其实都在，失败的是审计链，不是内容。

**修复**



* `resolveSessionWorkspace` 优先取会话 `header.cwd`，其次最新的 `working-directory/change`，再退回 durable session event；`process.cwd()` 只作最后兜底。桌面进程从 profile 启动时，不再把会话工作区错认成 profile。

* 新增「观察到的产物」：`present` / `present_files` 等显式交付，以及成功 shell 结果里点名的现有文件（python-docx 的 `saved ...docx`、PDF 复制等）会进入清单候选；它们仍不是写入自证，必须有回读或验证结果才能支撑通过。

* `.docx` 不再按不透明二进制处理：内置 ZIP + `word/document.xml` 提取，`read_artifact` 可以读到正文；`.doc` / 图片 / PDF 仍按原规则标 `unreadable`。

* `read_artifact` 成功的 id 记入本轮 `readIds`；`gateVerdict` 在 `passed:true` 时要求所有 relevant 的文本 / HTML/DOCX 产物都已被验证器实际读过。只调用 `list_artifacts`、只看摘录或只信执行模型的自述都不算。

* 验证器第一次给出的判决若还有 relevant 产物没读，同路由带补充要求再跑一次（已经读过的 id 不再要求）；仍不读则 Host 门拒绝，并把下一焦点写成「逐个 read\_artifact 读取…」而不是直接停死。

* 系统提示同步收紧：判通过前必须逐个读正文；判不通过也必须先读，reason 要引用正文里实际成立 / 不成立的点，不能只拿「清单没有 id/hash/ 状态」当内容结论。

* 通过时先把 `passed` 判决（reason /anchorHits/route）写回 objective，再 `complete`；投影从 objective 读回通过理由，不再沿用上一轮的失败理由。`verdictOf('complete')` 只把带 `kind:'passed'` 的段当通过理由，旧目标没有这段时保持空理由。

**配置**



* `maxArtifactToolCalls` 默认从 6 提到 12，上限 24；`maxArtifacts` 仍为 24。

**测试**



* 新增 3 条：session header 与进程 cwd 不同时取会话工作区；`present` 的 DOCX 进入清单且可抽取正文；成功 shell 输出点名的文件被观察。全套 146 条全绿。

* 实际会话重扫：root 取到真实会话工作区，清单包含 Markdown、DOCX 和生成脚本；`read_artifact` 抽取 DOCX 正文后逐项读取，`gateVerdict` 通过。

## 2.26.1 — 明确销账才能清空账本

2.26.0 的验证器在最后一轮已经判 `passed:true` 时，仍会因为 `left` 的处理被改判失败：`normalizeVerdict` 把「验证器显式写了 `left: []`」和「验证器完全没有写 `left`」都归一成空数组，`applyVerdict` 无法区分两者，于是无论验证器是否明确销账都回退到上一轮的 carried 账本。结果是只要前几轮留下过未结项，后续轮次即使已把每项做完，也永远不能通过，最终在预算处分歧停机。真机两轮验收复现：第二轮产物已齐、验证器判通过，但 `left` 仍是上一轮的 5 条，目标停在 `budget reached`。

**修复**



* `normalizeVerdict` 保留 `leftSpecified`：只有验证器真的写了 `left`（包括空数组）才视为一次账本更新；缺字段才沿用旧账本。

* `applyVerdict` 用 `leftSpecified` 决定是否清空 carried；显式空账本可以通过，漏写账本仍然保守保留旧账。

* 补两条行为测试：显式空 `left` 能完成；省略 `left` 仍不能抹掉旧账。全套 143 条全绿。

## 2.26.0 — 产物状态审计：通过看当前磁盘，不看本轮自述

2.24 的验证器只读本轮文本证据：`write` 调用参数只说明「写了什么」，上一轮产物如果本轮没被重新读，验证器不知道它现在是什么样。于是 `passed` 的口径是全局的，证据却是局部的 —— 改 B 弄坏 A、删掉上一轮已销账的文件、写一半没跑测试，都能因为账本看起来清空而过审。这个版本把「上一轮判断」和「当前产物状态」分开，并把通过门移到 Host。

**改动**



* 新增 `artifacts.js`：从 `tool/call` 提取写入 / 编辑 / 补丁目标，从读工具和读 / 验证命令提取回读（失败的读结果、`echo` / `test -f` 不算），从 shell 结果记录 `isError` / 可选 `exitCode` / 输出 hash；按当前磁盘重新 hash 生成 `fresh` / `stale` / `missing` / `unreadable` / `unchecked` 清单，跨轮原子写 `~/.dsh/goal-iteration-artifacts/<session>.json`（带 `goalId`，换目标不继承旧清单；`DSH_GOAL_ITERATION_HOME` 可改根，最多 64 条）。

* 验证器输入新增「产物现状」：已登记产物按锚点 / 账本 / 焦点相关与本轮写入优先排序，带 hash、大小、轮次、是否回读和有界文本摘录；不做全量工作区扫描，跳过 `node_modules`、`.git`、二进制、密钥和越界路径。

* Host 侧 `gateVerdict`：`passed:true` 必须满足「本轮每个写入都有回读或成功的 test/build/lint/render 命令 + relevant 产物全部 fresh 且有过回读 / 验证结果 + `artifactRefs` 至少一项指向相关产物、id/hash/status 与当前文件一致」。门在裁决前再次按当前文件重算 hash，扫描之后被改掉的文件同样拒绝；缺一项直接降 `false`，reason 追加「产物检查：…」。`applyVerdict` 原有的「passed + 账本非空降级」保留，两道门串联。

* 只读产物工具 `list_artifacts` / `read_artifact`：验证器最多 4 次模型往返、`maxArtifactToolCalls` 次工具调用；单次 ≤8 KB、整轮 ≤48 KB；只读清单内、工作区内、非密钥、非二进制的文本 / HTML。读取刷新该条 hash / 状态；不支持工具的路由第一次请求失败后降级为纯文本；预算用尽撤掉工具逼最终 JSON。每个往返走 `ctx.llm.stream`，`prepareCall` 只做路由校验 —— 它的一次性 dispatch 不允许工具循环复用。

* 最后一轮和倒数第二轮 `forceRefresh` 重新核对所有锚点相关文本 / HTML 产物（重算 hash、刷新摘录），防止收口轮漏检「改 B 弄坏 A」。

* 验证器空回复诊断补 `finish` / `provider` / `model`，与「JSON 不可读」分开看。

* 图片 / 二进制产物只登记 hash / 大小，标 `unreadable`；没有视觉通道时不能支撑 `passed:true`，不做主观审美评分，也不自行起浏览器。

**配置**



* 新增 `artifactCheck`（默认开）、`artifactTools`（默认开）、`maxArtifacts`（24）、`maxArtifactTotalChars`（8000）、`maxArtifactToolCalls`（6）、`writeTools` / `readTools` / `shellTools`（逗号分隔，换工具名不用改代码；`shellTools` 默认含 `pwsh` / `powershell` / `cmd`）。

**测试**



* 新增 `tests/artifacts.test.mjs` 23 条；`verdict` 补两条真实的工具循环（`read_artifact` 回填、4 次往返后强制收口）；全套 141 条全绿。覆盖只写不读拒绝、测试必须在写入之后才算验证、shell 读 / 验证命令算回读、`echo` 不算、无结果 / 非零退出的命令不算、`echo test` 不算验证、后一轮重写丢失旧回读、stale/missing、扫描后又被改的文件、图片 / 密钥 / 忽略目录 / 越界、命令检查输出 hash、sidecar 往返与上限、`artifactRefs` 8 位前缀与无关产物拒绝、最终轮强制刷新、verifier 输入与配置钳位。

## 2.24.3 — 收尾行的轮数副标题并入薄荷绿

2.24.2 清掉的 `[data-finish]` 规则本来是想给「共 N 轮・账本已清」这截副标题上色，但没有任何状态会写 `data-finish`，所以它从来没生效，收尾行的副标题一直是灰的（DESIGN 里写的是整行薄荷绿）。现在把同一份颜色挂到真正会出现的 `[data-noop]` 上。

**修复**



* `.dsh-gi-sub` 的收尾色改由 `[data-noop] .dsh-gi-sub{color:var(--gi-done);opacity:.72}` 提供：只命中「目标无需迭代」行；暂停 / 受阻行的副标题是 `dsh-gi-why`，颜色仍走 `--gi-warn`，不受影响。116 条测试仍全绿。

## 2.24.2 — 结构整理

只动结构与注释，不改运行时行为：116 条测试全绿，fixture 回放与 2.24.1 逐行一致。

**卫生**



* 删 `debug.log`（882 B）：Electron crashpad 的 `TransactNamedPipe` 日志，DSH 运行期落在插件目录里的垃圾，不参与打包也不被任何代码读取。

* 删 `tools/assemble.mjs`：离线复现宿主 `presentationPosition` / `groupTree` / 过程折叠的调试脚本，是 2.18.2 核对落点的一次性工具。它复制了一份宿主排序实现（宿主一改就失真），不参与 `npm test` / `npm run replay`，跑项目自带的 fixture 也会因为「开头输入上浮」这条设计而打出 `!! ORDER REGRESSION` 假警报。`tools/` 现在只剩 `replay.mjs`，文档里的文件表同步。

* 删 `logic.js` 的 `lastAssistantText`：只有测试在调，生产路径统一用 `lastAssistantMessage(...)`（它同时给出事件本身，证据收集要用来排除自述）；对应断言改读 `?.text`。

* 收掉三个没有任何 import 的 `export`：`VERDICT`（判决段标签表）、`findTurnOf`、`blocksText` 都是 `logic.js` 内部用的，`./logic` 的对外面收窄。

* 删测试里的死件：`client.test.mjs` 的 `goalMessage`（2.21 起浏览器不再解析开轮消息）、`captured.round` 与 `goal-iteration-round` 分支（该 Definition 2.21 已删）、「两个 Definition」的过期注释、文件头「由 goal-sourced 消息驱动」的过期描述。

* 删 CSS 里三条 `[data-finish]` 规则：没有任何状态会写这个属性（收尾统一走 `data-noop`），规则永远不会命中；`dsh-gi-sub`（轮数副标题）的字号与布局规则保留。

* 合并重复注释：`Divider` 里重新解释 `landed` / `phase` 的九行删掉（表就在 `LOOK` 上方）；`apply()` 里「过去有过一个 Definition、还带 mirror」的六行历史压成两句（来龙去脉在 DETAIL）。

* 清掉核对后的结论：`logic.js` / `index.js` 的顶层声明与配置字段无孤儿，`logic.js` 的导出全部有真实调用方（45 → 41），CSS 类与词典键无死键，代码里没有注释掉的旧实现、没有 TODO/FIXME。

## 2.24.1 — 首轮也走迭代行

真机测试（2.24.0，qijue 目标）主人看到：第 1 轮内容末尾与第 2 轮「继续执行目标」条之间**没有任何行**，第 3 轮条上面才有「目标已迭代」——「第一轮结束了，要开始目标迭代呀？你要显示目标自迭代呀？然后目标自迭代完成，然后开始第二轮呢？… 你怎么少了一轮啊？第二轮也该显示啊？」。根因是 2.23.1 按当时原话「首轮就有那一行 → 不对」把首轮的两种迭代字样都禁了（`resolveRow` 对 `round.mode === 'first'` 一律返回 `none`）。可实际上第 N 轮的行就画在第 N 轮内容末尾、第 N+1 轮条的正上方，所以第 2 轮条上面那一行本来就是首轮的 —— 禁掉它，第 2 轮条就裸着，每一行看上去都像属于它下面那一轮，整体像少了一轮。现在首轮和别的轮一样走表。

**修复**



* `resolveRow(phase, landed, newest)`：去掉 `first` 分支。首轮结束 → 「目标自迭代」（审计进行中，扫光）→ 落地「目标已迭代」→ 才开第 2 轮；第 2 轮条正上方就是首轮那一行。`目标无需迭代`（单轮目标首轮即 complete）本来就画，不变。

**改动**



* 投影删 `mode` 字段：客户端不再读它，留着就是死数据。`foldRounds` 开轮记录、`roundsView`、`isRoundsView`、`roundsStateSchema.parse` 同步；旧 checkpoint 行里的 `mode` 被 parse 自然丢弃，不需要 `stateVersion` 升级。`tools/replay.mjs` 同步新签名。

* 测试：文案表从 `first ×` 四列改三列，另加「首轮两态」断言；fixture 回放里 r1 从 `·` 变成 `自迭代 → 已迭代`（seq 12 / 31），其余三条断言随 r1 改字；投影测试里「首轮按轮号」改为「预算 edit 不是改写、round 1 记录与无 edit 时一致」。

* 文档：README 状态表与「首轮和别的轮一样走这张表」一条、FLOW 状态表（三输入）与首轮说明、DETAIL 判据表、DESIGN 状态表 / 否决项注记 / 版本行。

**主人原话**：「怪不得我看第二轮没有，第三轮才有呢。」

## 2.24.0 — 判决点名锚点

针对「目标一轮轮迭代会不会偏离最初愿景」加的第一道硬保证。锚点本身一直是逐字不改、每轮注入、验证器 schema 碰不到的（2.6 起的硬保证），但此前没有任何东西要求验证器**说自己对照了锚点的哪一句**—— 判决理由可以写得很像样，却和锚点一字不沾。现在验证器必须输出 `anchorHits`：逐字引用锚点原文中本轮证据对照过的条款片段（1–6 条），运行时逐条核对，一条都对不上就当这次判决没有发生。

**改动**



* 验证器输出多一个字段 `anchorHits`（系统提示第二步加了三行定义：逐字引用锚点原文片段；运行时逐条核对、一条都对不上当没有判决；**本轮焦点对不上锚点任何一条就是漂了**——`passed:false`、`nextFocus:''` 停机交人、`anchorHits` 写锚点里仍没人做的那几条）。JSON 模板同步。

* 可读性闸门收紧：回复可用 = JSON 可解析 **且** `quoteAnchor(normalizeVerdict(parsed).anchorHits, anchor).length > 0`。不满足走既有「同路由再问一次 → 仍不行 → 抛 → 验证器故障停机」路径（`retried` 单标志，总共只重试一次，不可读时不走回退路由）。再问时同一份输入末尾追加 `ANCHOR_RETRY_NOTE`（只有「没点名锚点」这类失败附注，JSON 不可读不附）；超时按追加后的长度算。诊断 `verify-retry` 多一个 `why`（`verifier reply was unreadable` / `verifier reply quoted no clause of the anchor`），停机理由同一句。

* `quoteAnchor(hits, anchor)`：两侧去所有空白后 `includes`，丢非字符串 / 空 / 重复 / 非逐字；锚点为空返回 `[]`。**最终写进目标的&#x20;**`anchorHits`**&#x20;只保留逐字命中的项**—— 记录天然只含用户自己的话。

* 目标第五段 `【上轮判决】` 从三行变四行：`kind` / `对应锚点：a｜b`（超 `ANCHOR_LINE_MAX_CHARS = 80` 截 `…`）/ 理由 / `[路由]`。`composeVerdict` 的 room 公式：`fixed = kind + anchor?+1 + route?+1`，`room = cap − fixed − 1`，理由仍是先让位的那个。`parseVerdict` 返回 `{kind, anchorHits, reason, route}`，旧的三行判决段读成 `anchorHits: []`。

* 写回：失败续轮与停机两条路径的 verdict 带 `anchorHits`；验证器故障停机无（自然 `[]`）；`complete` 不改目标，投影从操作合成的「通过」固定 `anchorHits: []`（否则最终轮行会带着上一轮的锚点条款）。

* 投影：`roundsView` 的 verdict 多 `anchorHits`（非数组 → `[]`，过滤非字符串）；`roundsStateSchema.parse` 为 2.24 之前的 checkpoint 行补 `anchorHits: []`（不补则视图整体判空、所有行消失）；`isRoundsView` 接受 verdict 缺 `anchorHits` 或全为字符串。

* 对话流那一行展开多一行「对应锚点」（判决之后、理由之前），没有条款不显示。词典 `label.anchorHits`：`对应锚点` / `Anchor clauses`。

**⚠ 自定义&#x20;**`system`**&#x20;提示的注意**：配置页若填了自己的验证器系统提示，**必须要求输出&#x20;**`anchorHits`（逐字引用锚点片段，至少一条），否则 2.24.0 会把每次判决都当成不可读判决 —— 重试一次后停机（「验证器本轮没能给出可读判决」）。

**卫生**



* 116 条测试（2.23.1 为 111）。新增：`quoteAnchor` 单元（空白差异、非字符串、重复、空锚点、非数组）；四行判决段往返与 80 字符截断；`normalizeVerdict` 的 `anchorHits` 上限 6 与默认 `[]`；系统提示含三条新规则；旧 checkpoint 行补 `anchorHits`、非字符串项过滤、缺字段的视图仍是合法视图；验证器没点名锚点 → 再问时附补充要求 → 第二次点名了续轮、写入的只有逐字命中的条款；一直改写锚点 → 两次后停机并说明 `quoted no clause of the anchor`；空白不同的引用仍算引用；展开面板显示 / 不显示「对应锚点」。

## 2.23.1 — 审查修复

对 2.20–2.23 的全部实现做了一遍代码审查（对照宿主源码 `dsh-goal` / `dsh-goal-round-driver` / `dsh-session-projection`），2.23.0 还没上过真机，两处回归在这里修掉。

**修复**



* 首轮不再被标成迭代行。2.20 的预算对齐在 `/goal` 建目标后立刻 `edit({maxGoalRounds})`，目标 revision 变成 2，而折叠按「revision ≥ 2 就是改写过」判 `mode`，首轮被当成迭代轮，行上出现「目标自迭代」扫光 —— 主人原话「首轮就有那一行 → 不对」。改成按轮号：第 1 轮就是首轮，不管它跑在哪个 revision 上（插件只在审计过一轮之后才改写目标，那最早也是第 2 轮；轮号在一个目标内不重复，宿主 fold 自己也这么校验）。**2.24.1 撤回**：真机上禁掉首轮那一行让第 2 轮条裸着、整体像少了一轮，首轮照样走自迭代 → 已迭代。

* 预算用尽后不再停死。宿主的 `resume` 在 `roundsStarted >= maxGoalRounds` 时直接抛 `GOAL_INVALID_TRANSITION`，活体和回放两处都抛，而 UI 没有任何改目标上限的出口。2.20 之前目标上限是宿主默认 256，用满 8 轮停机后点播放能恢复；2.20 对齐后上限就是 8，一停就再也点不动。现在：**停机时若轮数已用满，同一次&#x20;**`edit`**&#x20;里把&#x20;**`maxGoalRounds`**&#x20;留一轮余量**（`roundsStarted + 1`，正常停机与验证器崩溃两条停机路径都走 `parkPatch`）；`resume` 与每次审计时把目标上限向配置的 `maxRounds` 跟进，但**永远不低于已用轮数**。结果：把数字调大再点播放 → 立刻按新预算续跑；不调数字直接点播放 → 恰好多跑一轮再停；运行中调大 → 下一次审计起生效（验证器看到的上限和目标里的预算提示同步更新，不会一轮里两个 M）。

* 无目标会话的 `turn/start` 不再让投影换新对象。此前每个会话每一轮 `turn/start` 都 `{...state, turn}` 一份，宿主 `drive()` 就推一次视图到浏览器；现在 `goalId === ''` 时原样返回，宿主靠 `Object.is` 判「没动」。

* `turn/end` 缺 `reason.kind` 时不写空串、不换对象（防御，宿主总带 reason）。

**卫生**



* 111 条测试（2.23.0 为 108）。`projection` 新增三条：预算停机留余量（用满 8/8 停机 → `edit` 带 `maxGoalRounds: 9`，早期停机不带）、停机后 `resume` 的一次 `edit` 同时跟进调大的预算与归一化目标（不调不带、调低到已用轮数以下不写）、运行中调大在审计前落地（验证器输入与目标提示都是新 M，该轮续跑而不是停机）。

## 2.23.0 — 验证器提质

**改动**



* 判决里点名的文件得真的在。`citedPaths` 只读三种不可能误读的形态（`D:\…` 盘符路径、以扩展名结尾的 POSIX 绝对路径、显式 `./`/`../` 相对路径），`verifyCitedPaths` 只核对 `reason` 里**绝对**路径是否存在 —— 账本（`left`）是「还欠」的清单，路径不存在本来就对，相对路径按宿主 cwd 解析会冤判，都故意不查。缺了就强制 `passed: false`，理由后附「引用路径不存在：…」，诊断记 `cited-path-missing`。

* 验证器系统提示第二句补一句硬要求：证据里引用的路径必须真实存在，指向不存在的路径直接判未通过。

* 验证器输入按轮裁剪：第一轮（无历次改写、无账本）整段省略「历次改写」；没有 TODO 也没有被移除的待办时整段省略，不再用三行占位说明「没有」。

## 2.22.0 — 判决展开

**改动**



* 目标多第五段 `【上轮判决】`（位置在【本轮焦点】之后、【验收】之前），由 `composeVerdict` 写三行以内：`通过/未通过/停机/验证器故障` + 理由（超 `VERDICT_MAX_CHARS` 截断加 `…`）+ `[路由] provider/model`；`parseVerdict` 反向解析，旧的三段 / 四段目标照旧读。所有写回目标的路径都带这一段（失败续轮、停机、验证器崩了、验证器没回话），`complete` 不改目标，投影从操作合成「通过」。

* 对话流那一行整行可聚焦、可点、可 `Enter`/ 空格展开：展开出「判决 / 理由 / 路由」三行（理由空则写明验证器没留理由）；没有判决的行仍是不可展开的分隔符。「目标发生错误」改由 `verdict.kind === 'broken'` 判定，不再 grep 目标文本。

* 中英词典各加 8 个键（`label.verdict`、`label.verdict.passed/failed/stopped/broken`、`label.reason`、`label.route`、`label.noReason`、`label.expand`/`label.collapse`）。

## 2.21.0 — 投影架构

**改动**



* 新增 Host 侧投影单元 `goal-iteration`（`stateVersion: 1`、`wire.summary: false`）：`foldRounds` 折叠出 `{goalId, objective, roundsStarted, turn, rounds[]}`，`roundsView` 只下发当前目标的轮序号、所属 turn、mode、结束原因、是否落地、判决 ——**不下发目标正文**。派生的 `landed` 在折叠里算死：本轮结束被审计过、且目标的 objective 确实被改写，才算这一轮落地。

* 折叠 **引用稳定**：无关事件返回原对象（宿主靠 `Object.is` 判断「没动」），视图再用 `WeakMap` 缓存，同一份 state 永远是同一个 view 对象。两个 schema 的 `parse` 都是宽容归一化器、**永不抛**—— 一个抛在 `restore()` 里（无 try/catch）会让整个会话恢复崩掉，另一个抛在每次视图读取里。

* 浏览器侧整段收窄：删掉 `goal-iteration-round` Definition、`lastRound` 镜像、`objectiveOf` 正则（原来靠正则从宿主注入的目标文本里抠轮号）。现在只剩 `goal-iteration-end` 一个 Definition（`match: 'turn/end'`，节点只写 `{turn}`），行完全由 `useProjection('goal')` + `useProjection('goal-iteration')` 画出来。

* Host 侧审计改读投影：`roundFacts` 给出「最新一轮」「这个 turn 是不是目标轮」「这一轮怎么结束的」，`maybeVerify` 与 `applyVerdict` 都走它；`sessionProjections` 缺失或投影不可用时逐项退回事件扫描，插件在旧宿主上照旧工作。

## 2.20.0 — 恢复闭环

**修复**



* 恢复后第一轮不再空转。人点播放（`goal/changed` 的 `resume`）时，若目标里还留着停机标记，插件把它归一化：`stalled`/`budget` 回到真实的焦点，`stopped`/`error` 把账本变成焦点（`逐条销账：…`），并丢掉已经展示过的【上轮判决】段。人自己改写过的目标（无标记）一个字都不动。

* 预算同源。`create` 时把宿主的 `maxGoalRounds` 对齐成插件配置的 `maxRounds`：宿主注入的 `Round: n/M` 与本插件的「预算用尽」从此是同一个 M（此前宿主默认 256，插件按 8 收敛，两边会在不同时刻收工）。`edit` 对 `activation` 中性，不会把 armed 打成 disarmed。

**卫生**



* 108 条测试（2.19.0 为 95）。新增 `tests/projection.test.mjs`：折叠、落地、判决归属、视图缓存与 schema 宽容、真实四轮流折叠、恢复归一化与预算对齐、审计读投影。

## 2.19.0 — 卫生与正确性

**修复**



* 停机 edit 不再计入停滞窗口。插件停下目标时写的那次 `edit`（预算用尽 / 停滞 / 验证器失败）此前被 `goalHistory` 当成一次判决，人提高预算点播放后第一轮判决就会撞上停滞。`parkedObjective` 认四种停机标记（`PARK`），写入与读取共用一张表。

* 配置页「已保存」的绿字此前从未生效：`--gi-done` 只定义在行上，配置页拿不到。状态三色提到 row/cfg 共用规则。

* 两个主题别名拼错（`--dsw-alias-bg-l2`、`--dsw-alias-state-warning-primary`，宿主里不存在），一直在吃 fallback；改为 `bg-layer-2`、`state-warn-primary`。`client.test.mjs` 现在把别名全集钉在宿主清单上，并禁止 fallback 之外的裸 hex（仅 `#fff`/`#000` 这种 artwork 留下）。

* 落地判据里「审计过」与宿主同一谓词：`interrupted`（宿主重启截断）和 `forked` 的轮是**被审计**的，此前按 `ended === 'completed'` 会把它们误判为未审计。六种结束原因各自的归宿钉在测试表里。

**改动**



* 系统提示段按 agent 注册（`agent.ctx.systemPrompt.section`，`text` 为函数），有 active 目标才出现，否则空串省略 —— 没有目标的普通会话不再带「目标模式」规则。`apply` 时补注册已存活的 agent，`agent/created` 增、`agent/disposed` 删，disposer 两头都留。

* 验证器输入去双写：每次工具调用只从 `tool/call` 事件来（assistant 消息里的 tool-call 块不再渲染；真实会话 44 块对 44 事件零孤儿）；轮末自述单独成段，从证据里剔除（`lastAssistantMessage` 给出 seq）。

* 诊断文件轮转：超过 `diagMaxBytes`（默认 5 MB）丢掉旧的一半；每行带 `session`。

* `engines.dsh: ">=0.2.2-rc.5 <0.3.0"`。

* 新增用户向 [docs/PLUGIN.md](docs/PLUGIN.md)，插件页的「详情」指向它（此前指向维护者的 DETAIL.md）。

**卫生**



* 删 `label.finished`（死 key）、round state 的 `seq`（没人读）、`--gi-strong`（没人用）、`blocksText` 的 tool-call 分支。

* README「那一行」节重写（位置 `turn/end.seq + 0.2`、每轮一行、已迭代的两个事实），client.js 头注释同步。

* `tools/replay.mjs`、`tools/assemble.mjs` 脱敏入库；`tests/fixtures/stream-park-resume.jsonl` 脱敏样例，fixture 回放进测试。

* 95 条测试（2.18.3 为 83）。

## 2.18.3 — 落地判据收紧



* `landed` 只认本轮自己的审计：`turn/end` 的 `reason.kind` 随 record 存进 `data.ended`，被人停下的轮不再和下一轮一起显示「已迭代」。

* 文档 FLOW / DESIGN / DETAIL 同步；83 条测试。

## 2.18.2 — 分隔行落点



* 根因：`ConversationViewNode` 缺 `anchorSeq`（NaN 排序）和 `groupTree`（被折进过程成员）。修复：`anchorSeq: turn/end.seq + 0.2`、`groupTree: 'turn'`；`contextSnapshot` 没有 `startSeq`，seq 从 `context.start.event.seq` 取。真实 DSH 窗口操控屏幕验证通过。
