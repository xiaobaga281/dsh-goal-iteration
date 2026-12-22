# dsh-goal-iteration

给 DSH 原生目标模式装上目标自迭代：锚点不动、账本只靠证据销、焦点逐轮锐化、轮末独立验证，未通过自动续轮，通过才收工；预算尽或方向停滞前先收口，绝不留半截工程。

解决的不是「判完成」，而是「目标指导性逐轮衰减」——用户给了总目标，每轮只完成一小块，几轮之后目标已经没人记得原来要什么了。

## 最近更新

**2.34.6**

- **上一轮结束、下一轮开始后，头顶那一行不会再消失。** 修复了两个漏画点：`create_goal` 人类首轮在「目标还在迭代 / 合同问答」期间被阶段条件挡住不显示；以及开了正式迭代轮后首轮那一行被查表条件抹掉，导致新一轮「继续执行目标」上方空白。首轮用户目标执行中仍不渲染；轮一结束立刻显示「目标自迭代」并扫光，问答期间保留，落地切「目标已迭代」，下一轮从它下面开始。
- **判决明细展开、收起更柔和跟手。** 收起动画保持到面板卸载后再释放，展开/收起都点击当帧起播并改用平缓加速、长尾滑入的柔和曲线（400ms / 320ms），不再卡一下、闪一下、发黏或生硬。
- **迭代状态文字不再被截掉底部。** 给主标签和副标题留足行高，扫光渐变能覆盖完整汉字，不会只显示上半截。

**2.34.5**

- **问答与收尾边角漏洞补齐。** 补合同次数改为单独计数，回答过合同问题不再误占唯一一次补合同机会；合同问答中途生成失败停车时保留已经给出的确认；收口复验读文件/渲染期间暂停计时，避免读得久被误判证据不足；问题卡返回空批次或全空白答案按「未回答」处理；暂停时只改目标说明不再跳过你在聊天里给出的回答。

**2.34.4**

- **合同问答细节打磨。** 回答后重立合同若出现真正的新阻塞歧义，会在同一轮继续弹卡追问；留空没答的问题不重复追问并如实提示；没作答/超时/无法提问时暂停理由改为「合同歧义仍待确认」；你的确认随合同修订保存并在验收输入中明确展示（模型把已答问题降级成非阻塞歧义也会被清掉）；补合同补出阻塞歧义同样先走问答卡；单份合同最多列 3 条阻塞歧义。

**2.34.3**

- **回答过的歧义不再重问。** 问题卡的回答会明确交回模型并用于消解对应歧义；模型重立合同时若仍把同一个问题标成阻塞，会先带着「你已回答的内容」纠正一次，仍改不过来就删掉这条已解决的歧义继续验证，不再停车重复提问。

**2.34.2**

- **合同写错时先自动纠正一次，不再误报「验证器故障」。** 模型重立合同时若引用了锚点之外的文字（例如你的确认回答），插件会把具体问题和上一版合同回喂给同一模型改一次；连续两次不合格才停车，判决显示「合同未通过校验」并写明出错的要求，恢复后重新生成合同。

**2.34.1**

- **修复「指定模型」退化成手填输入框。** DSH 0.3.0-rc.4 把模型目录迁到 `remote.models.catalog()`，客户端改读新接口并保留 0.2.x 旧接口回退；完全重启 DSH 后，路由和模型恢复下拉选择。

**2.34.0**

- **提问优先于停车。** 插件自己也会问，不再只靠验证器「想起来」调用工具。四个原本会直接暂停的地方现在都**先弹问答框**：合同里的 blocking 歧义（答案并入目标说明后重立合同）、验证器的 `criterionDispute`（答案带回同一轮重判）、验证器把疑问只写在理由里的空焦点停机、以及「目标已达成 · 证据待补」的产物缺口（明确接受即完成，「可以，但还要改」不算）。只有你跳过、超时，或宿主没有问答框 / 本轮提问次数用尽时才会停下，而且停下时一定写明是「问过没答」还是「无法提问」——不会再出现验证器自己有疑问却直接把目标暂停、连问都没问的情况。Host 的提问与验证器的工具调用共用 `askUserMax`，需要更多余量时在 profile 里调高。
- **疑问写进 `question` 字段，歧义带上 `options`。** 验证器判决 JSON 新增可选 `question` 字段（`nextFocus` 为空、且唯一障碍是只有用户能回答的疑问时填写）；Host 优先用这个字段，没有时才走收紧过的启发式回退——光有问号或「这能算完成吗？」这类反问不再弹框，要有明确请人确认／决定／选择的措辞，或带选择／是否的问句。合同的 blocking 歧义可带 2–4 个 `options`（`label` 必填、`description` 可选），每条歧义生成一张独立问题卡（`contract-1`、`contract-2`…）一次问全，不再拼成一段长文本。`askUserMax` 默认从 2 调到 3。

**2.33.0**

- **验证器可以向你提问了。** 主验证器遇到只有人能回答、且会改变本轮判决或下一轮方向的问题时，可以调用官方问答框 `ask_user_question`；答案作为工具结果回到**同一轮**审计，不用等到下一轮。如果锚点/合同明确说「由我确认」「等我确认」「经我同意」而证据里还没有确认结果，验证器会**在本轮直接问**，不会只把清单写进下一轮焦点让执行模型去问。默认一轮最多问 2 次（2.34.0 起默认 3 次）、单次最多等 3 分钟（`askUserMax: 0` 关闭）；跳过或超时按现有证据判，相关条目记 `unknown` 或留在账本里，绝不因此判通过。宿主没有问答服务时自动降级为不提供这个工具。
- **完成权与「被跳过的轮末」补上。** 只要目标还是 `active`，模型调 `update_goal` 的 `complete` / `pause` 一律被拒——恢复会话后那种「active 但已 disarmed」的空档不再能无审计收工。被用户停止、token 截断或上游报错的目标轮不再静默挂着：写回原因与账本后暂停，点播放接着做，而不是永远显示「进行中」。
- **锚点真正逐字。** 锚点正文里出现整行的六段标记（例如目标就是写一份目标文档样例）不再把锚点截断、把残余原话冒充成别的区段；确实无法判定区段时，人工 `/goal edit` 会保留原锚点快照，而不是把半截结果写成新锚点。引用锚点条款也收紧到「同一行、最小长度、词边界」，`100` 这种半截不再算逐字命中。
- **交付物清单不再有盲区。** 超过清单上限时 relevant 条目全部保留，其余行转成 `archived` 并保留路径与哈希（下一轮还能报 stale；归档批次本身也封顶，sidecar 不会无限长）；`dist/`、`build/` 这类本轮真正写入或交付的目录不再整体隐身；跨轮产物被显式删除会留下 `missing` 让门禁拒绝。密钥识别补齐 `credentials.json`、`secrets.yaml`、证书/私钥族与 `.aws` / `.ssh` 等目录，diff、证据与产物摘录走同一条过滤，密钥正文不再送进验证器。
- **验证器更稳、更省。** 被 token 截断的判决不会再被「修补后的 JSON」直接采纳——截断的账本会触发 8192 扩容重问；工具读取（含页面渲染与问答等待）单独计时，健康路由不会因为读得久被熔断 10 分钟；产物哈希按 `size + mtime` 短路，大清单不再每轮全量重算；OOXML 提取先做线性预剪，畸形文档不会冻结宿主。账本与合同的安全上限抬到 100 条（合同超限显式报 `CONTRACT_TOO_MANY`），账本溢出继续由 composer 写「另有 N 条」计数，不再让第 25 条静默消失。
- **更少有歧义的「人已确认」，以及兼容性。** 视觉停车后，只有明确的肯定回复（且产物哈希未变）才算人工确认，「继续 / ？」这类裸确认不再放行全部图片；`.zip` 等不可预览二进制不再走视觉豁免。工作区文件、diff 与工具输出在验证器输入里被明确标成不可信数据。创建第二个目标后，上一段目标的对话流历史不再整段消失（Host 保留 `previous` 视图）；浅色主题对比度、`aria` 名称、`aria-controls` / Esc、`forced-colors` 焦点环与模型目录形状校验一并补齐。`engines.dsh` 改为 `>=0.2.2-rc.5 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0`，已在 0.3.0-rc.2 上核实。

**2.32.1**

- 前端对话流分隔行与设置页动效升级：判决明细抽屉改为 `grid-template-rows` 成对关键帧平滑展开与合拢，保持无箭头极简排版；活跃态预置 `.cur`/`.nxt` 双层并用 32% 柔边光窗在文字区停顿聚光。
- 统一非完成结局（`目标已暂停` / `目标受阻` / `目标无需迭代`）的平滑交接与 `共 N 轮` 副标题同步落定；历史重挂载自动标记 `data-settled` 跳过重复扫光；移除 `blur(2px)` 与 `drop-shadow` 重绘，设置页补齐双栏微动画。

**2.32.0**

- 接入 DSH 原生 `ctx.officeKit` 逐页视觉渲染通道：支持图像输入的验证器可通过 `read_artifact` 对 `.pdf` / `.pptx` / `.ppt` / `.docx` / `.doc` / `.xlsx` / `.xls` 按页/工作表渲染 PNG 图像做多模态排版与图表核验（大页数与单页超大 PDF 自动分批降级，`.pptx` 默认同时返回渲染图与提取文本）。
- 零依赖补齐 `.pptx` / `.xlsx` OOXML 结构化文本提取（容忍自闭合空标签）；修复写入后成功执行校验脚本（如 `python verify_ppt.py`）误报未回读，以及 shell 输出裸中文文件名漏检问题。
- 修复路由回退复用旧 `toolkit`、暂停/故障行在 UI 误显为「目标已迭代」、合同/证据停车恢复未清旧提示、澄清重复拼接、`read_artifact` 读回状态未持久化回 manifest 与离线回放脚本参数脱节等边界问题。

**2.31.0**

- 修复非首轮会话 `/goal` 被旧聊天劫持锚点、人工 `/goal edit` 被旧快照覆盖、以及合同歧义/判据异议回复后死锁三类高影响问题。
- 强化每轮迭代反馈：`【验收】` 附带 `[已通过]` / `[未通过]` / `[回归!]` 实时进度，`【上轮判决】` 预算扩至 480 字，`nextFocus` 支持 `criterionIds` 多条款合并与可执行三要素。
- 证据截断改为尾优先并覆盖 PTC 调用与检查命令输出尾部；可选接入 DSH 原生 `workspaceChanges`（真实变更清单 + diff 摘要）与多模态视觉通道（支持图像输入的验证器可直接核验图片）；`read_artifact` 新增按行号与关键词检索。
- 修复 `str_replace_editor(view)` 误判为写入、显式清理临时文件锁死通过门、closure 绕过合同门禁、`runMaintenance` 忽略取消信号、主验证器缺少 `max-tokens` 扩容重试及两轮 `create_goal` 完成副标题缺失等问题。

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

四张 2.34.6 竖版宣传图同时收进 npm 包（`promo/douyin-234/*.png`）和 GitHub 仓库；下面用 GitHub 固定版本图床引用，避免插件市场把 jsDelivr 图当成站外图过滤。图源说明见 `promo/README.md`。

| 迭代不失忆 | 上一轮，这一轮算数 |
| --- | --- |
| ![迭代不失忆](https://raw.githubusercontent.com/xiaobaga281/dsh-goal-iteration/v2.34.6/promo/douyin-234/01-cover.png) | ![上一轮，这一轮算数](https://raw.githubusercontent.com/xiaobaga281/dsh-goal-iteration/v2.34.6/promo/douyin-234/02-mechanism.png) |

| 暂停，不是失败 | 不是多跑，是少错 |
| --- | --- |
| ![暂停，不是失败](https://raw.githubusercontent.com/xiaobaga281/dsh-goal-iteration/v2.34.6/promo/douyin-234/03-ui.png) | ![不是多跑，是少错](https://raw.githubusercontent.com/xiaobaga281/dsh-goal-iteration/v2.34.6/promo/douyin-234/04-contrast.png) |

**2.33.0 → 2.34.0 版本对比图（历史对比）**：

![2.33.0 → 2.34.0 版本对比](https://raw.githubusercontent.com/xiaobaga281/dsh-goal-iteration/v2.34.0/promo/compare-234/compare.png)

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

- 锚点从该 goal 首个 `create` 之前的人类消息取（2.29；旧目标回退到 create objective 首段；2.31 起区分 `/goal` 命令与 turn 内 `create_goal`，非首轮会话的 `/goal` 不会被旧聊天劫持，人工 `/goal edit` 会同步刷新锚点快照，合同歧义/判据异议暂停后的用户补充答复也会并入锚点触发合同重建），之后插件自身的任何 `edit` 都不会改写用户原话；`composeObjective` 写回时锚点全文写入，**永不截断**。若按预算截断会改到锚点，整份目标会保留并可能超出这个预算，由宿主自己的上限决定是否接受；锚点本身超过 `maxObjectiveChars` 时，审计会停车并提示缩短锚点或提高上限（2.33），不再每轮把整段锚点塞进上下文；插件不会为了凑预算偷偷改掉用户的话。旧目标里已有的 `【锚点·逐字不改】` 仍兼容读取，新写入一律用 `【锚点】`。
- **锚点来自人，不来自模型摘要**（2.29 / 2.31）：`create_goal` 前最近的人类消息（短续写及 ≤48 字带「刚才 / 上面 / 前面」回指的续写会向前回溯到上一条真实目标）会写成 `AnchorSnapshot` sidecar；`create_goal.objective` 里模型原来那段摘要退为 `【目标说明】`，只在理解指代时参考，与锚点冲突时以锚点为准。sidecar 丢失时从 create objective 回退，旧目标第一次审计时补建。
- **账本只增不减**：验证器每轮逐条结算上轮遗留，只有证据能销一条；验证器漏写账本时代码退回目标上原有的那份，绝不凭空销账。账本放不下时溢出条目压成一行「另有 N 条未逐条列出」，计数不会丢。
- **【验收】由合同派生并带实时进度**（2.30 / 2.31）：执行模型看不到合同，它只读得到这一段，所以这一段不能由验证器自己维护——两边各看一份判据，就会出现「执行模型朝 A 干、验证器按 B 判」的假失败。验证器写的 `rN｜措辞` 保留它更精确的措辞，合同外的 id 一律丢弃，验证器漏写的条目由 Host 用合同原文补齐；顺序是 critical 优先、组内按合同顺序，并附带 `[已通过]` / `[未通过]` / `[回归!]` / `[待核验]` 状态标记，让执行模型直观看到全局进度。
- 焦点段上面可以有一行提示（预算、停滞），宿主每轮把目标全文念给执行模型，所以执行模型和验证器看到的是同一份预算。
- **缺口比预算宽时提前说、支持多条款合并**（2.30 / 2.31）：`maxRounds` 是个常数，与合同有多少条 critical 无关——10 条 critical 配 8 轮结构上做不完，而「收口」提示只在剩 2 轮才出现。现在只要未满足的 critical 条数**多于**剩余轮数，执行模型的目标里就多一行「合同还有 N 条关键要求未满足…能一起做的合并做」，验证器输入里对应多一段【缺口与预算】，并支持用 `nextFocus.criterionIds` 一次绑定多条耦合的未满足关键要求。
- 判决段记录**上一轮**的判决（通过 / 未通过 / 停机 / 验证器故障 + 对照过的锚点条款 + 理由 + 路由，四行以内，2.31 起上限 480 字以保留完整缺陷定位），既供人点开对话流行阅读，也让下一轮执行模型看到具体失败原因。
- **判决必须点名锚点条款**（2.24）：验证器输出 `anchorHits`，逐字引用锚点原文中本轮证据对照过的片段；运行时逐条核对，**一条都对不上就当这次判决没有发生**（同路由再问一次，仍不行则按验证器故障停机）。写进目标的只保留逐字命中的条款——记录里只会有用户自己的话。本轮焦点对不上锚点任何一条，提示词要求验证器判 `passed:false`、留空焦点停机交人。
- 旧的三段式、四段式、五段式目标照样能解析（`parseObjective` 兼容）。

**2. 完成权从模型手里收回**

- 目标 `phase === 'active'` 时（armed 与恢复会话后的 disarmed 都算），`ctx.tools.guard` 拒绝 `update_goal` 的 `complete` / `pause`，模型看到失败原因后继续干活。`blocked` 放行——它本来就是「我卡住了」的诚实信号。
- `ctx.systemPrompt.section` 在开工前就声明这条规则，模型不会白试。这一段**按 agent 注册**（`agent.ctx.systemPrompt.section`），拼提示词时才决定文字：该会话有 active 目标才出现全文，否则为空串——宿主会自动省略空段，所以没有目标的普通会话一个字都不带。
- 因此 durable phase 一直是 `active`，goal id 与 revision 稳定，锚点不会因为「模型自己完成 → 只能 create 新 goal」而丢失。

**3. 轮末独立验证**

- 目标轮次 `turn/end` 时同步 `disarm`，抢在轮次驱动器看到 `idle` 之前，避免它带着旧目标排下一轮。
- **先立合同，再验收**（2.29）：第一次审计先用独立模型只读锚点和 `【目标说明】`，把目标拆成可逐条验收的 `GoalContract`——`goalReading`、`requirements`（每条带锚点逐字 `quote`、`critical`、需要什么证据）、`doneDefinition`、`blocking` 歧义。合同冻结在 `~/.dsh/goal-iteration-contracts/<goalId>.json`，后续轮复用，不在判决阶段边判边改。合同只收交付要求：锚点里关于 `create_goal` / `objective` / `max_goal_rounds` 的建目标机制说明不算验收项，也不会因为插件把 objective 改成六段式而判失败；文件覆盖、末尾换行、回答是否逐字这类实现细节，除非锚点明确要求，不当作 blocking 歧义。
- 独立验证器调用（默认带 `list_artifacts` / `read_artifact` 只读工具；路由不支持工具时降级为纯文本证据）拿到：锚点、目标说明、**目标合同**、上轮遗留、历次改写、执行模型自述、预算状态、本轮焦点、验收判据、TODO、**本轮中途被移除的待办**、本轮真实证据。
- 验证器按合同走：第零步读合同 → 结算遗留 → 按 requirement 逐条给 `criteria`（`met` / `unmet` / `unknown` + 证据）→ 判 `passed` → 写 `nextFocus` → 看预算 → 看方向。合同有 blocking 歧义时不猜、不迭代：先弹问答框问人（每条歧义一张独立问题卡，可带 options），没回答才停车。
- 返回严格 JSON（合同存在时 `criteria` / `ledger` 必填）：

```json
{"passed":false,"reason":"...","anchorHits":["逐字引用的锚点片段"],"criteria":[{"id":"r1","status":"met","evidence":"..."},{"id":"r2","status":"unmet","evidence":"..."}],"ledger":[{"text":"r2 还没做","criterionId":"r2","blocking":true}],"nextFocus":"...","nextFocusCriterion":"r2","acceptance":["..."],"missing":["..."]}
```

- 发现合同漏了锚点里的硬要求，验证器不能自己加要求续轮，只能返回 `{"contractGap":{"quote":"锚点原话","statement":"漏项","evidenceNeeded":"..."}}`；Host 作废本轮判决、重生成一次合同再问。每个锚点最多补一次，再漏就停车等人。合同有 blocking 歧义时先弹问答框问人（每条歧义一张独立问题卡，可带 options），没回答才停车；停车会保留已有账本，回答后按播放继续。
- **判据无法核验时停车问人**（2.30）：某条要求按锚点根本无法核验（锚点没给判据、要求的是无法用产物证明的事）时，验证器返回 `{"criterionDispute":{"id":"r3","quote":"锚点原话","why":"..."}}`，Host 核对 id 在合同里、quote 逐字命中锚点、且这条要求**在完整跨轮轨迹里至少有一次被判过 `unmet`**（`unknown` 不算；最近一轮没写这条也不会丢掉更早的 `unmet`）后先弹问答框问人（答案带回同一轮重判），没回答才停车，并 `unsee` 让同一轮在回答后可以重审。停车会保留原账本，回答后不会把之前欠的活弄丢。没有这道出口，一条永远判不成立的要求会把预算耗光、账本永远不空。
- 判定规则：证据要能指到具体产物，「已完成」这类自述不算；TODO 未清不算通过；被移除但没标完成的待办视同未完成；**`left` 非空一律不算通过，代码层强制**，验证器写 `passed:true` 也会被改读为 fail。
- **合同门禁**（2.29）：`passed:true` 必须所有 `critical` requirement 都是 `met`、账本为空、没有 blocking 歧义；任何 `iterate` 的 `nextFocus` 必须绑定合同中一条 `unmet` 的 critical requirement，绑不上就清空焦点停车，避免「瞎指挥」。`ledger` 项必须绑定合同 criterion，不能凭空加账。
- **被门禁撤回的焦点不会谎报停机**（2.30）：门禁撤回焦点时给判决打上 `focusWithheld`，Host 据此分三种去向——只有一条 unmet critical 时改绑到它、账本非空时按账本兜底、都没有才真的停机。判决理由写的是实际发生的事（旧实现会在理由里说「已停下」然后照样续轮）。
- **跨轮 criterion 记忆与回归复查**（2.30）：每轮判决的 `criteria`（含 `evidence`）写进 `~/.dsh/goal-iteration-rounds/<goalId>.json`（按 `goalId` + `anchorHash` 校验，最多留 8 轮，**按被审的 turn 去重**——同一轮重审替换自己的条目，不同 turn 的两条都保留；`create_goal` 目标的人类轮与首个 goal round 的 round 号相同，按 round 去重会吞掉一整轮）。下一轮验证器输入新增「上一轮验收状态」，并被要求：本轮有产物写入时，上轮 `met` 的条目必须重读正文确认没被改坏。Host 侧同时比对：上轮 `met`、本轮不再 `met` 的条目在理由里点名「回归：rN」，诊断记 `regression`；**critical 回归会因该条未 met 被现有通过条件挡住，非 critical 回归只点名、不单独阻断通过**（合同只把 critical 当 pass 条件）。这比「最后两轮重读全部相关产物」更早、也更便宜地抓住「改 B 弄坏 A」。
- **判决里点名的文件得真的在**：仅在 `passed:true` 时核验 `reason` 里的绝对路径（`D:\…`、以扩展名结尾的 `/…`，自动排除中文引号与方括号），逐个 `existsSync`，缺一个就强制未通过，理由后附「引用路径不存在：…」；未通过理由里提到尚未生成的缺失路径不会被误伤。账本里的路径与 `./` 相对路径不查。
- **判决里点名的锚点条款得真的是锚点里的话**：`anchorHits` 逐条去空白后与锚点核对，改写的、编的都不算；全部对不上视同不可读判决——同一路由带着补充要求再问一次，还不行就停机，理由写明 `quoted no clause of the anchor`。
- 验证器输入按轮裁剪：第一轮没有「历次改写」段，没有待办时也没有 TODO 段，不留占位。
- **验证器可以向你提问**（2.33）：主验证器遇到锚点 / 合同 / 判据里只有人能给答案、且会改变本轮判决或下一轮方向的疑问时，可以调用官方问答框 `ask_user_question`（与执行模型的工具同名同形）。插件自己执行这次调用，并把答案作为工具结果放回**同一轮**审计，不会把用户消息塞进下一轮。锚点/合同明确要求「由我确认」而证据里没有确认结果时，验证器必须在本轮直接问，不能只把确认清单交给执行模型。默认一轮最多 2 次（2.34 起 3 次）、单次最多等 3 分钟，`askUser: false` 或 `askUserMax: 0` 关闭。用户跳过或超时，验证器按现有证据判决，把该点记为 `unknown` 或留在账本（`left`）里，不允许因此判通过。只有主验证器有这个工具（合同生成与闭包收口的 `callVerifier` 不挂工具），但 Host 会在四个原本直接停车的出口自己先问（见上）。2.34 起：判决 JSON 新增可选 `question` 字段，验证器在 `nextFocus` 为空、且唯一障碍是只有用户能回答的疑问时填写；`questionFromVerdict` 优先用显式 `question`，没有时才走收紧过的启发式回退（光有问号或「这能算完成吗？」这类反问不再触发，必须有请人确认／决定／选择的措辞，或带明确选择／是否的问句）。合同的 blocking 歧义可带 2–4 个 `options`（`label` 必填、`description` 可选），每条歧义是一张独立问题卡（id `contract-1`、`contract-2`…），不再拼成「问题1/2」长文本；`askUserMax` 默认从 2 调到 3。宿主没有 `userQuestions` 服务时，工具与提示一起消失。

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
- **判据停滞**（2.30 / 2.31）：账本逐字相等是个很脆的信号——验证器把「链条没有齿形」改写成「链条齿形仍缺失」就绕过去了，账本「变了」却没有任何一条要求真正成立。所以 `detectStall` 增加了第二条判据：同一个窗口内**没有任何 requirement 从 unmet/unknown 变成 `met`**、且仍有 critical 未满足 → 同样判停滞（`kind: 'criteria'`），停机文案写明是判据没推进；2.31 起若本轮同时满足“产物有真实改动且账本条目数持续缩减”，则豁免粗粒度大条款的误杀停机。验证器输入里对应新增【进展停滞】警告，比硬停机早一轮。
- 验证器输入里带「历次改写」，账本连续两次没变时会提前一轮出现【停滞警告】，要求 nextFocus 换方向或返回空。

**7. 重启补审计**

- 宿主重启会把验证器连根拔掉，留下 active+disarmed 的僵尸目标。下一次 `turn/end` 时若发现最后一个 goal 轮从未被审过，就补审它。
- 补审只审**拿得出证据**的轮：`aborted` / `max-tokens` / `error` 的轮不审。`interrupted`（宿主重启时被截断）和 `forked` 照审——这正是目标在重启后能自己接上、而不是永远 disarmed 挂着的原因。六种结束原因各自的归宿钉在 `logic.test.mjs` 的表里。
- 2.33 起，不审的那几种轮末不再静默留在 active：插件写回原因与账本后暂停，点播放接着做，而不是永远显示「进行中」。

**8. 产物状态：通过 = 当前磁盘成立，不是本轮说过**

- 每轮结束从 `tool/call` 与 PTC 内部调用（`tool/ptc-dispatch-start` / `tool/ptc-dispatch`）提取写入/编辑/补丁目标（`str_replace_editor` 按 `command` 区分 `view` 读与写），从读工具、读/验证命令以及写入后直接成功执行（exit 0）的脚本本身（如 `python verify_ppt.py`、`node check.mjs`）提取回读。DSH 的 `tool/result` 消息不带工具名，回读按 `toolCallId` 关联调用；shell 结果除 `isError` 外还解析文本尾部的 `[exit code: N]` / `[timed out after …]` / `[killed by signal: …]` / `[still running after …]` / sandbox 标记（真实 bash/pwsh 非零退出 `isError:false` 且不持久化 `exitCode`）。再把 `present` / `deliverables/presented` 交付、成功 shell 结果点名的文件（支持裸中文文件名）以及 DSH 原生 `workspaceChanges` 捕获的真实变更文件纳入清单（并把本轮精简 diff 摘要注入验证器）。显式删除的非锚点临时脚本只有「本轮创建又本轮删除」才移出清单；跨轮 relevant 产物被删会保留 `missing` 让门禁拒绝。其余按当前磁盘重新 hash 对账：`fresh` / `stale` / `missing` / `unreadable`。工作区根取会话 `header.cwd`。
- 清单原子写 `~/.dsh/goal-iteration-artifacts/<session>.json`（写前轮转 `.bak`），带 `goalId`，同一会话换目标不会继承旧清单；跨轮保留。超过 `maxArtifacts` 时 relevant 行一条不删，其余行移入 `archived`（保留路径与哈希，归档批次以 `maxArtifacts` 封顶）；验证器输入的「产物现状」段同样保留全部 relevant 行（元数据过长时降级为紧凑行），不会出现「门禁要求读、验证器却看不到」的死结。带 hash 与有界摘录。DOCX / PPTX / XLSX 通过零依赖有界 ZIP 解析抽取正文、页数尺寸与工作表结构，不再当成不可读二进制。
- **通过门在 Host**：`passed:true` 必须同时满足「锚点每一项有当前证据 + 账本为空 + 关键验收项全 met + TODO 无未完成 + removed 为空 + 本轮写入都有回读/成功验证命令或脚本运行 + relevant 产物全部 fresh 且已有回读/验证结果 + relevant 的文本/HTML/OOXML 文档（以及具备视觉通道时的图片/PDF/PPTX）都已被验证器实际 `read_artifact` 核验过 + `artifactRefs` 至少一项指向相关产物、id/hash/status 与当前文件一致」。门在裁决前会再算一次 relevant 产物的 hash，扫描后被改掉的文件同样按 stale 拒绝。验证器可以在判决里说通过，Host 不认就会降成未通过并写明原因。
- **2.28 / 2.31 双通道收口**：门拒绝时先分三件事——目标是否达成（`outcome`）、证据是否充分（`proof`）、流程是否合规（`process`）。只有 `UNMET` 才允许新开 goal round；`MET + EVIDENCE_GAP` 只做一次同快照 closure：补读缺失产物、核对 `artifactRefs`、对同一目标重判，不写文件、不改验收、不提出新工作（2.31 起 closure 同样强制过 `quoteAnchor` 后置校验、`gateContractVerdict` 合同门禁与 `verifyCitedPaths`）。closure 成功直接完成；失败/超时 park「目标已达成 · 证据待补」，不 `resume`、不占新轮。缺乏视觉能力、缺少 `officeKit` 或遇到不支持的二进制/图片格式时直接 park「目标已达成 · 待人工确认」并说明具体缺口原因；`WRITE_NOT_TRACKED` 这类流程缺口也 park。
- **未结账本不会被收口抹掉**：`semanticMet` 要求 `passed:true` 且没有未结账本项、没有未 met 的关键 criterion；有欠账时走正常账本路径。结构化 `criteria` / `ledger` 绑定到已 met criterion 的账本项由 Host 自动销账；`ledger` 与 `left` 同时出现取并集；全部关键 criterion 已 met 后，指向已 met criterion 的 `nextFocus` 会被丢弃，不再为「再润色一下」开新轮。关键 criterion 未 met 且没给焦点时，用 criterion 原文作为下一轮焦点。
- 验证器还能用两个只读工具：`list_artifacts`（清单元数据）和 `read_artifact`（按 id 读文本/HTML/DOCX/PPTX/XLSX 片段，支持 `offset`/`limit`、`lineStart`/`lineEnd` 行号定位和 `query` 关键词检索，单次 ≤8 KB、整轮 ≤48 KB、最多 12 次；2.31 起若当前验证器模型声明 `image` 输入模态且宿主提供 `attachments` 服务，`read_artifact` 可直接读取图片并随附 `ImageBlock`，若宿主同时提供 `officeKit` 服务，还可对 `.pdf` / `.pptx` / `.ppt` / `.docx` / `.doc` / `.xlsx` / `.xls` 按页/工作表渲染图像做视觉核验）。只能读清单内、工作区内、非密钥的产物。验证器已经 `passed:true` 时，不再先做一次「未读产物」重问再进 closure；证据缺口直接交给 Host 收口。不支持工具的路由自动降级为预加载文本。2.33 起，入清单、diff、证据与产物摘录共用同一条密钥过滤：命中即只留 basename 与原因，`credentials.json`、`secrets.yaml`、证书/私钥族与 `.aws`/`.ssh` 等目录都算命中。
- 通过时先把带 reason/anchorHits/route 的通过判决写回 objective，再结束目标；展开行读到的通过理由就是这一轮实际审查的理由，不会是上一轮的失败理由。旧目标没有这段时显示空理由，不借用失败段。
- 最后一轮和倒数第二轮会强制重新核对所有锚点相关文本/HTML/OOXML 产物（重算 hash，并把新鲜摘录放进验证器输入），防止「改 B 弄坏 A」在收口轮漏检。纯文本验证器没有视觉通道时图片/PDF 仍按 `unreadable` 保守处理，不能默认通过；支持视觉模态（及 `officeKit`）的路由需经 `read_artifact` 实际读图/渲染后才可放行。`unchecked` 的旧文本产物可以由 closure 的 `read_artifact` 证明；`stale` 仍保守 park。

## 对话流里的那一行

首轮用户目标运行时不渲染，等这一轮执行完、目标开始迭代（审计）时，迭代行才出现。运行时每轮结束都会触发 `turn/end`，这一行就挂在**那一轮的 `turn/end` 上**（锚点取 `turn/end.seq + 0.2`，宿主给一轮留的 seq 邻域：条 `start−0.1`、max-tokens `+0.05`、页脚 `+0.1`、本行 `+0.2`，`groupTree: 'turn'`）：轮刚结束就出现在下一轮「继续执行目标」条的正上方并亮起「目标自迭代」，不需要等整轮结束才挂节点；审计期内需要合同问答时，问题框出现期间这一行继续保留，用户填完后审计落地切「目标已迭代」。完整流程见 [docs/FLOW.md](docs/FLOW.md)。

| 状态 | 判据 | 表现 |
| --- | --- | --- |
| 目标自迭代 | 本轮是最新一轮，判决还没落地 | 扫光循环，线与字自身亮起 |
| 目标已迭代 | 本轮结束被审计过（不是 aborted / max-tokens / error 结束）**且**目标已不再说本轮开轮时的话——只有审计会改写 objective | 最后扫一遍到右端退出，字交叉换位，落成薄荷绿；之后目标暂停不改口，但目标完成时最新轮会再改成「已完成」 |
| 目标已完成 | 最新轮、phase=complete、这个目标真的迭代过（`/目标` 看 `roundsStarted ≥ 2`；`create_goal` 有 round 0 后看 `roundsStarted ≥ 1`） | 薄荷绿，最后一次扫光收束，字落到「已完成」，带「共 N 轮 · 账本已清」 |
| 目标已暂停 | phase=paused，且本轮是最新一轮 | 琥珀黄，扫光原地淡出 |
| 目标受阻 | phase=blocked，同上 | 红，执行模型自己说走不下去 |
| 目标已归档 | 这一轮属于本会话更早的一个目标（Host 的 `previous` 视图），不是当前目标 | 淡色，按该轮自己的判决说「已完成 / 已迭代」，不再整段消失 |
| 目标无需迭代 | 单轮目标没有开启 goal round：`/目标` 的 `roundsStarted = 1`，或 `create_goal` 的人类首轮 round 0 且 `roundsStarted = 0` | 薄荷绿，无扫光；单轮不写轮次 |
| （不画） | 本轮还没结束（没有 `turn/end` 节点）；非最新、未落地且无停机判决的旧轮；没有轮记录的人类 turn | 无 |

「已迭代」要两个事实同时成立，缺一不可：轮被审计过，objective 确实变了。少了前者，被人中途停下的 r2 会把 r3 的落地冒认成自己的；少了后者，审计停了目标却没改写的轮会谎称迭代。revision 不用作判据——它在每次 durable 变更时都动，说不出是谁动的。

「已完成」只写在**最新那一轮**上：更早的落地轮仍然是「目标已迭代」，那是它们真实做过的事；最新轮不再重复说「已迭代」，而是把整个目标的结束说出来。它不另起一行——一行回答里只留一个目标信息。单轮目标没有迭代史：`/目标` 的首轮直接收口仍说「目标无需迭代」；`create_goal` 则把人类的初始 turn 记为 round 0，单轮直接收口时在那一轮说「目标无需迭代」；一旦开了 goal round，round 0 这一行仍然保留在下一轮「继续执行目标」条的正上方（审计落地后说「目标已迭代」），不会消失。

- **每一轮执行时都不画自己的行，轮结束、目标开始迭代时才画。** `/目标` 的首轮和别的轮一样：第 1 轮跑完立刻出现「目标自迭代」并开始扫光，审计落地切「目标已迭代」，然后第 2 轮才开始——第 2 轮「继续执行目标」条上面那一行就是首轮的。第 N 轮的行永远在第 N 轮内容末尾、第 N+1 轮条的正上方；每一轮都有自己的一行。若目标在最新轮收口，最新轮就从「自迭代」直接落到「已完成」。`create_goal` 的人类初始 turn 不是 goal round，但同样在 `turn/end` 后以 round 0 画行：审计窗口（包括合同问答）显示「目标自迭代」，落地后即使进入正式 goal round 也继续保留为「目标已迭代」；该行曾因 active 窗口被排除、以及开了 goal round 后被条件屏蔽而消失，2.34.6 已修。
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

其余字段在 profile 的 `cordis.patch.yml` 里微调：`enabled`、`system`（验证器系统提示——**自定义时必须要求输出 `anchorHits`**，逐字引用锚点片段至少一条，否则 2.24 起每次判决都会被当成不可读判决而停机）、`stallRounds`（停滞阈值，默认 3）、`maxEvidenceChars`（默认 14000）、`maxObjectiveChars`（默认 4000）、`verifierMaxTokens`（默认 2400）、`verifierTimeoutMs`（默认 60000，基础值）、`artifactCheck`（默认开）、`artifactTools`（只读产物工具，默认开）、`maxArtifacts`（清单上限，默认 24）、`maxArtifactTotalChars`（「产物现状」总字符上限，默认 8000）、`maxArtifactToolCalls`（验证器工具调用上限，默认 12）、`askUser`（能用问答框，默认开；Host 的先问与验证器工具都看它）、`askUserMax`（每轮最多提问次数，默认 3，Host 的强制提问与验证器工具调用共用这一预算，`0` 关闭）、`askUserTimeoutMs`（单次等待上限，默认 180000 毫秒）、`writeTools` / `readTools` / `shellTools`（逗号分隔的工具名；`shellTools` 默认含 `pwsh` / `powershell` / `cmd`，换 profile 工具名时改这里，不在代码里硬编码）、`diagMaxBytes`（诊断文件上限，默认 5 MB）。配置页只放三个 volatile 字段，schema 与页面的对应关系由 `host.test.mjs` 钉死。

## 诊断

`~\.dsh\goal-iteration-diag.jsonl` 每次决策追加一行，每行带 `session`：`skip`（含原因）、`verify-start`、`verify-route`（含 fallback 标记、超时、`maxTokens`、`vision`、`officeRender` 与 `ask`）、`verify-retry`（含 `why`：回复不可读 / 没点名任何锚点条款 / 未读产物，含 `finish` / `provider` / `model` / `budgetRaised`）、`verify-aborted`（宿主取消 maintenance 时安静退出）、`route-broken`、`verdict`（含 `anchorHits`）、`cited-path-missing`（通过判决点名的文件不存在）、`artifact-scan`（本轮写入数、清单数、stale/missing/unreadable 数）、`artifact-tool-call` / `artifact-tool-denied` / `artifact-tool-cap`（验证器读了什么、被拒原因、预算耗尽）、`ask-user`（本轮问了哪些 id、用户答了什么）/ `ask-user-timeout`（等待超时）/ `ask-user-failed`（问答服务报错）、`round-parked`（被跳过或无法补审的轮末写回原因并暂停）、`anchor-over-budget`（锚点超出 `maxObjectiveChars` 停车）、`gate-parked` / `closure` / `closure-parked` / `closure-reject` / `closure-failed`（Host 门禁与收口结果）、`anchor-user-edited`（人工 `/goal edit` 同步更新锚点快照）、`anchor-clarified`（合同歧义/判据异议暂停后并入用户澄清）、`verify-failed`、`parked`、`budget-synced`（目标上限向配置跟进，`operation` 标明是建目标、点播放还是审计时）、`resume-normalized`（点播放时把停机标记归一化成真实焦点）、`acceptance-normalized`（【验收】被合同补齐 / 丢掉了合同外的 id）、`regression`（上轮 met 本轮不再成立的条目）、`focus-withheld`（合同门禁撤回了验证器的焦点，记 `rebound` / `ledgerFallback` / `stopped` 三种去向）、`criterion-dispute-parked` / `dispute-retry`（判据异议停车与重问）、`round-state-write-failed`。文件超过 `diagMaxBytes` 时丢掉旧的一半再写，不会无限长。测试里用 `DSH_GOAL_ITERATION_DIAG=0` 关闭。

## 测试

```sh
npm test      # node --test tests/{logic,artifacts,host,verdict,projection,client,questions}.test.mjs
npm run replay  # node tools/replay.mjs tests/fixtures/stream-park-resume.jsonl，按真实日志逐事件打印每行说什么
```

349 条（2.34.0 在 2.33.0 的 300 条上新增 31 条，其中本轮 7 条；2.34.1 新增 2 条；2.34.2 新增 3 条；2.34.3 新增 3 条；2.34.4 新增 5 条；2.34.5 新增 2 条；2.34.6 新增 3 条；逐文件 `node` 实测：`logic` 94 / `artifacts` 53 / `host` 11 / `verdict` 114 / `projection` 25 / `client` 39 / `questions` 13，全部通过 / 0 失败）：前一轮 24 条覆盖真实宿主事件形状的 shell 退出标记、callId 证据关联与密钥过滤、PTC `tool/ptc-dispatch` 结果、CAS 跳过交回轮次、`enabled:false` 完整停用、提问优先的四个出口（合同歧义先问、判据异议先问、理由里的疑问先问、未回答则停车并写明）、证据缺口被明确接受后完成、拒绝或含糊回答则停车、旧宿主忽略 `timeoutMs` 时超时仍按「问过没答」处理、`questions.js` / `sidecar.js` 的单元测试、停车出口结构断言（`ctx.goals.pause` 只出现一处且位于 `parkGoal` 内）；本轮 7 条覆盖判决 `question` 字段的提示词与归一化、显式 `question` 优先与收紧的启发式回退、合同歧义 `options` 的提示词／保留／拒绝坏形状／映射进问题卡、`askUserMax` 默认 3（loader schema 与 `resolveConfig` 两处）、合同歧义与判据异议共用 `questionParkVerdict` 的结构断言，以及 blocking 歧义按独立问题卡提问的端到端用例：`logic` 纯函数（含 2.31 新增：非首轮 `/goal` 不劫持旧聊天、多轮回指续写与 `findHumanMessagesAfter`、证据尾优先截断与 PTC 采集、`citedPaths` 排除中文引号/方括号、`nextFocus.criterionIds` 多条款合并、`contractAcceptance` 实时状态标记、大条款产物改动且账本缩减时的停滞豁免，以及原有全套六段式/锚点/合同/门禁/回归/停滞测试）、`artifacts` 产物审计（含 2.31 新增：`str_replace_editor(view)` 归读、写入后执行校验脚本回读与非零退出拒绝、裸中文文件名识别、`.pptx`/`.xlsx` OOXML 解析与自闭合 XML 标签容错、显式删除临时脚本解绑 `relevant`、`workspaceChangedFiles` 静默脚本追踪、`readArtifactSlice` 行号与关键词定位、`visionCapable` / `officeRenderCapable` 视觉读取通过门，以及原有全套写入/回读/stale/missing/DOCX/sidecar 测试）、`host` 装配与守卫、`verdict` 判决全分支（含 2.31 新增：合同阻塞歧义澄清解死锁、人工 `/goal edit` 锚点同步、closure 合同与引文防穿透、`runMaintenance` 中止信号联动、主验证器 `max-tokens` 8192 扩容重试、未通过理由缺失路径不误报、多模态图片与 `officeKit` PDF/PPTX 视觉渲染端到端链路、大文档与单页超大 PDF 自动降级、不支持图片格式防空转收口、路由回退重建 `toolkit`，以及原有全套回退/收口/合同/回归/停滞测试）、`projection` 投影（含 480 字判决上限、显式 200 上限及合同/证据停车归一化验证）、`client` 浏览器半契约（含 2.32.1 新增：历史静态行 `data-settled` 防重播、实时多状态双层节点与手风琴抽屉开关卸载、纯 GPU 样式校验，及两轮 `create_goal` 完成行 `共 2 轮` 副标题、暂停/故障行 `目标已暂停` 与 `create_goal` 首轮暂停展示验证）。2.33.0 新增覆盖：`active+disarmed` 守卫与破轮末停车、`parseObjective` 严格模式与锚点内标记、清单上限只裁摘录 / 忽略目录收窄 / 跨轮删除、密钥正则与 diff/证据/摘录统一过滤、截断判决 8192 扩容、工具循环超时不计入路由熔断、`size+mtime` 哈希复用、OOXML 线性预剪、100 条上限与 `CONTRACT_TOO_MANY`、账本溢出保留、锚点超预算停车、不可信数据围栏、显式人工确认与仅 image、`previous` 历史行、目录载荷形状校验、`quoteAnchor` 同页与最小长度、manifest `.bak` 与行寻址。2.34.2 新增覆盖：合同校验失败回喂问题后同路由重试一次并成功、连续两次不合格按 `contract` 判决停车并给出可读理由、`buildContractInput` 的问题反馈块，以及 `contract` 判决词的往返与投影。2.34.3 新增覆盖：问题卡回答作为显式「用户已确认」块传入重立合同、重立合同重复已答 blocking 歧义会被识别并回喂纠正、模型两次都重复时删掉该已解决歧义继续验证，以及真正的新阻塞歧义不被误删。2.34.4 新增覆盖：确认随合同版本保存并在验收输入中展示、阻塞歧义上限 3 条校验、回答后出现的新阻塞歧义在同一轮追问、部分作答（留空）不重复追问并正确提示「你未回答的歧义仍待确认」、补合同（contractGap）补出的阻塞歧义先走问答卡；同时已答问题被模型降级为非阻塞歧义也会在兜底时清掉。2.34.5 新增覆盖：回答合同歧义不消耗唯一一次补合同机会（合同显式 `gapRepairs` 计数）、合同问答中途第二次生成失败时停车目标与磁盘合同仍保留第一条已答确认；并扩展问答卡空批次/全空白答案按跳过处理、`normalizeAskAnswers` 裁剪空白答案的断言。2.34.6 新增覆盖：`create_goal` 审计期显示「目标自迭代」并落地保留、目标轮运行时不出行且轮末审计开始后出行、以及按真实会话事件回放的 round 0 在 goal round 1 打开后仍命中并显示「目标已迭代」。

## 兼容

`engines.dsh: ">=0.2.2-rc.5 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0"`——0.3 收紧 prerelease 比较规则后，只写 `<0.3.0` 会把 `0.3.0-rc.2` 判成不兼容；现在两段区间分别覆盖 0.2 系列与 0.3 的 RC 系列。本插件依赖的宿主能力（按 agent 注册的提示段、`sessionProjections`、`goals.edit` 的 `maxGoalRounds`、`agent/created` 载荷、`userQuestions`）已在 `0.3.0-rc.2` 上核实，市场与插件管理器的新装 / 升级不会再被 `incompatible-version` 拦下。0.4 起尚未核实。

宿主包（`@deepseek-ai/dsh-llm`、`@deepseek-ai/cosmokit`、`@deepseek-ai/schemastery`）会从 CLI 入口、Electron `resourcesPath`、`process.execPath` 旁的安装目录和 profile 依次解析；**headless 不再需要手动设置 `DSH_INSTALL_DIR`**。只有宿主安装路径完全不在这些锚点里时，才用 `DSH_INSTALL_DIR` 显式兜底。

## 文档

- [docs/PLUGIN.md](docs/PLUGIN.md) — 用法：会看到什么、为什么会停、配置、诊断（插件页「详情」指向这里）
- [docs/FLOW.md](docs/FLOW.md) — 宿主目标 / 轮次 / 完成权的完整流程与本插件的介入点
- [docs/DESIGN.md](docs/DESIGN.md) — 判决表、位置的机制、被否决与已接受的做法
- [docs/DETAIL.md](docs/DETAIL.md) — 代码落点、时序、踩过的坑（维护者）
- [project.md](project.md) — 项目志：插件目标、历史问题全录、DSH 规范与本插件遵循方式
- [CHANGELOG.md](CHANGELOG.md) — 从 2.18.2 起
