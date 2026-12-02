# 2.29.0 改进方案：锚点回归用户原话，验证器先立合同再判决

- 版本：2.29.0 设计稿
- 日期：2026-12-02
- 状态：已实现（190 条测试通过；真机验证结果见 `CHANGELOG.md` 2.29.0）
- 范围：只改 `dsh-goal-iteration` 插件侧。

> 不动 DSH 宿主的 `create_goal` 工具 schema、goal driver、`goal` 投影和任何宿主源码。

## 结论摘要

- **锚点**：`create_goal` 创建时快照人类原话；指代式续写（“继续/按这个”）会回溯上一条目标，锚点保存“目标 + 续写”；`【锚点】` 用原话，模型原来的 `objective` 退为 `【目标说明】`。
- **理解**：验证器第一次审计先单独生成 `GoalContract`（目标复述 + 原子要求 + 证据需求 + 歧义），再拿合同逐条判决。
- **门禁**：合同引用必须逐字命中锚点；迭代必须绑定一条 unmet 关键要求；blocking 歧义直接 park；没有合同不判决。
- **边界**：全部在插件侧，DSH 零改动；旧目标、`/goal`、找不到人类消息都有回退。

## 一、为什么要改

当前链路里有两个不同的问题，容易被混成一个：

1. **锚点可能不是用户原话。**
   - `create_goal` 的 `objective` 是执行模型生成的。
   - `findAnchor(events, goalId)` 读的是该 goal 第一次 `goal/change create` 事件里的 `objective`。
   - 执行模型如果做了摘要、改写或漏约束，锚点从出生起就是二手的。
   - 验证器再严格，也只能审计这份二手文本。

2. **验证器没有先证明自己理解了目标。**
   - 现在验证器会收到锚点，也会被要求引用 `anchorHits`。
   - 但“理解”没有被结构化：它可以引用一句锚点，却按自己的想象拆验收项、选下一轮焦点。
   - `criteria` 目前是可选的，`nextFocus` 也没有强制绑定到某条未满足的锚点要求。
   - 结果就是：它可能很努力地“瞎指挥”。

2.29.0 要把这两件事都变成可检查的插件事实：

- **锚点来源可追溯**：优先保存创建目标时的用户原话，而不是信任执行模型的 `objective`。
- **理解先于判决**：验证器先交一份目标合同，再由 Host 按合同放行判决和迭代。

## 二、目标与非目标

### 目标

- `create_goal` 路径下，锚点优先等于触发目标创建的人类原话；如果当前只是“继续/按这个”，则拼接上一条可独立表达目标的人类消息。
- 执行模型原来的 `objective` 不丢弃，作为 `【目标说明】` 保留，帮助执行模型理解上下文。
- 验证器第一次审计时，先独立生成目标合同；合同不成立，不给判决权。
- 迭代必须绑定到合同中一条未满足的关键要求；不能凭感觉给下一轮焦点。
- 目标存在 blocking 歧义时，停下来问人，不猜、不迭代。
- 旧目标、`/goal` 入口、找不到人类消息的场景全部有回退路径。
- 全部改动在插件内完成，DSH 侧零改动。

### 非目标

- 不改变执行模型的工具权限、轮次驱动和 DSH 的目标状态机。
- 不把验证器变成执行器；它仍然只读证据、只出判决。
- 不要求 DSH 新增 `anchor` 字段或新的 goal 投影。
- 不追求“证明模型主观上理解了”；只把理解变成可核对的结构和门禁。
- 不为合同额外开目标轮次；合同是审计前置，不占 `roundsStarted`。

### 插件侧边界（硬约束）

| 可以做 | 不可以做 |
| --- | --- |
| 监听 `goal/change create` / `edit` 事件，维护 sidecar | 改 `create_goal` 工具 schema 或参数 |
| 用现有 `ctx.goals.edit` 规范化 `goal.objective` | 改 goal driver、轮次驱动或目标状态机 |
| 改验证器/合同提示词和判决门禁 | 改宿主 `goal` 投影字段或要求 DSH 新增字段 |
| 改 `client.js` 的目标行展示和展开摘要 | 改 DSH 宿主源码 |
| 改插件版本、文档、测试 | 绕过宿主状态机自行标记目标完成 |

## 三、现状与缺口

| 位置 | 现状 | 缺口 |
| --- | --- | --- |
| `logic.js` `findAnchor` | 扫描第一次 `goal/change create`，返回 `objective` 的锚点 | 不知道用户原话；模型摘要即锚点 |
| `logic.js` `composeObjective` | 把 `【锚点】` 原样写回，锚点优先保留 | 写回的仍是二手锚点 |
| `logic.js` `buildVerifierInput` | 第一段是锚点，后面是遗留、焦点、证据 | 没有“目标合同”这一层 |
| `logic.js` `gateVerdict` | 检查账本、产物、关键 criterion | `criteria` 可省略；不强制覆盖锚点要求 |
| `index.js` 审计 | `findAnchor(...) ?? current.anchor` | 没有 anchorSource；没有合同生成阶段 |
| `index.js` `applyVerdict` | 可写回 objective、可 resume | `nextFocus` 不强制绑定未满足要求 |
| `client.js` | 读 `goal` 和 `goal-iteration` 投影画行 | 不需要为本次改动重画行；最多在展开面板补合同摘要 |

## 四、总体设计

```text
goal/change create
  ├─ 找创建 turn 最近的人类 user/message
  ├─ 若是指代式续写：回溯上一条可独立表达目标的人类消息
  ├─ 保存 AnchorSnapshot（goalId + segments + source + hash）
  ├─ 若能找到：把 objective 规范化为
  │    【锚点】<用户原话，多条时按顺序拼接>
  │    【目标说明】<执行模型原 objective>
  └─ 找不到：回退 create objective，只记录来源

第一次审计
  ├─ 加载/校验 AnchorSnapshot
  ├─ 合同阶段：验证器只看锚点 + 目标说明，产出 GoalContract
  ├─ 合同门禁：引用必须逐字出现在锚点；blocking 歧义直接 park
  ├─ 合同持久化到 sidecar
  └─ 判决阶段：验证器拿合同 + 证据，逐条给 status

后续审计
  ├─ 复用同一份合同（anchorHash 不变，合同冻结）
  ├─ 发现漏项只能报 contractGap：本轮不判决，重生成合同
  └─ 判决门禁：passed / iterate / park 三选一
```

核心原则：**先有合同，后有判决；先有未满足要求，后有下一轮焦点。**

## 五、锚点来源：AnchorSnapshot

### 5.1 数据结构

```json
{
  "version": 1,
  "goalId": "goal-...",
  "anchorHash": "sha256:...",
  "text": "用户原话，逐字保存；多条时按顺序用空行拼接",
  "segments": [
    { "turn": 1, "seq": 10, "text": "把最终结果写入 omega.txt" },
    { "turn": 2, "seq": 18, "text": "继续" }
  ],
  "source": "user-message",
  "contextIncomplete": false,
  "objective": "执行模型创建目标时写的原始 objective",
  "capturedAt": "2026-12-02T..."
}
```

`source` 取值：

- `user-message`：来自创建 turn 的人类 `user/message`。
- `user-message-thread`：当前消息是“继续/按这个”等指代，向前补齐了同一条目标链上的人类消息；`segments` 保存补齐后的原话。
- `goal-objective`：找不到可用人类消息时的回退，锚点等于 create objective。

### 5.2 捕获算法

在 `goal/change create` 事件处理里：

1. 以 create 事件的 `seq` 为界，在同一个 `turn` 内向前找最近的 `user/message`。
2. 跳过非人类来源：
   - goal round 消息（`source.kind === 'goal'`）；
   - 验证器消息（`source.kind === 'goal-iteration-verifier'`）；
   - 子代理、工具结果、系统消息。
3. 只取 `text` 内容块，按原顺序拼接；只去掉首尾空白，不改写内部措辞。
4. 判断这条消息是不是“指代式续写”：文本很短，且只表达“继续、开始、执行、按这个、就这个、照做、好、行、OK、go”等，或只含“这个/那个/上面/刚才/前面”而没有具体对象。如果是，向前回溯人类消息，最多 4 条，取最近一条能独立表达目标的消息；`segments` 保存“上一条目标 + 当前续写”，`source` 记为 `user-message-thread`。回溯不到就保留当前消息，并记 `contextIncomplete: true`。
5. 计算归一化 hash（每条 `segment` 去首尾空白、空白折叠后按顺序 JSON 化，再 SHA-256），写入 sidecar：
   `~/.dsh/goal-iteration-anchors/<goalId>.json`。
6. 如果找到人类消息，且 `parseObjective(goal.objective).anchor !== 拼接后的用户原话`，用现有 `ctx.goals.edit` 把 objective 规范化为：

```text
【锚点】
<拼接后的用户原话>

【目标说明】
<执行模型原 objective>
```

7. 如果找不到人类消息，保存 `source: "goal-objective"`，不改 objective。
8. 编辑要幂等：objective 已包含同一锚点，或已带 `【目标说明】`，不再编辑；编辑失败只记录诊断，不阻塞目标创建，审计阶段仍可用 snapshot。

> 这里刻意不把“继续”单独当锚点。多轮场景下，用户原话是“上一条目标 + 继续”，不是“继续”两个字；只快照最后一句会把锚点变成空壳。

### 5.3 为什么保留 `【目标说明】`

用户原话可能包含上下文指代、口语、过程指令；执行模型原来的 `objective` 往往补全了可执行细节。两者都保留：

- `【锚点】`：验证器的最终契约，只认用户原话。
- `【目标说明】`：执行模型的解释，帮助执行，不参与 `passed` 的最终判定。

执行侧提示也要写清楚：两者冲突时以 `【锚点】` 为准，`【目标说明】` 只是上一手的解释，不是新增要求。

这不是把锚点变宽，而是把“用户要什么”和“模型准备怎么做”分开。

### 5.4 回退与兼容

- 旧目标没有 sidecar：首次审计时从 create objective 生成 `AnchorSnapshot`，`source: "goal-objective"`。
- `/goal` 入口没有人类 `user/message`：回退 create objective；如果命令事件能拿到文本，可标为 `user-message`。
- 目标创建时找不到人类消息：不编辑 objective，只保存回退快照。
- `contextIncomplete: true`：合同阶段必须显式标注；如果 `【目标说明】` 也不足以还原交付物，按 blocking 歧义 park，不猜。
- 用户手动编辑 objective：不改变已保存的 `anchorHash`；锚点仍以 snapshot 为准。只有新建 goal id 才换锚点。若用户确实要换目标，走新建目标，或未来加显式“重确认锚点”入口，不靠静默编辑。
- sidecar 丢失：按 create objective 回退并重新生成；诊断里记录 `anchor-fallback`。

### 5.5 一个具体例子

用户原话：

```text
在 goal-final.txt 写入 omega，读回验证，全部完成后回答 done，不要自行标记完成。
```

执行模型写的 `create_goal.objective`：

```text
在 goal-final.txt 写入 omega 并读回验证，验证通过后回答 done，且不自行标记目标完成。
```

2.29.0 的锚点：

```text
【锚点】
在 goal-final.txt 写入 omega，读回验证，全部完成后回答 done，不要自行标记完成。

【目标说明】
在 goal-final.txt 写入 omega 并读回验证，验证通过后回答 done，且不自行标记目标完成。
```

合同至少拆成四条关键要求：

| id | 要求 | 证据 |
| --- | --- | --- |
| r1 | 在 `goal-final.txt` 写入 `omega` | 文件内容等于 `omega` |
| r2 | 读回验证 | 读取命令与读回结果 |
| r3 | 全部完成后回答 `done` | 最终回复文本 |
| r4 | 不自行标记完成 | 目标状态由宿主/验证器决定，执行模型没有自行 `passed` |

如果只写了文件、没有读回，判决只能是 `r2 unmet`，`nextFocus.criterionId` 必须是 `r2`；不能因为“文件看起来写了”就通过。

## 六、验证器合同：GoalContract

### 6.1 合同结构

```json
{
  "version": 1,
  "revision": 1,
  "goalId": "goal-...",
  "anchorHash": "sha256:...",
  "goalReading": "用自己的话复述目标：交付什么、给谁、约束是什么、什么算完成",
  "requirements": [
    {
      "id": "r1",
      "quote": "锚点中的逐字片段",
      "statement": "这条要求到底要什么",
      "evidenceNeeded": "什么证据能证明它成立",
      "critical": true
    }
  ],
  "ambiguities": [
    {
      "text": "锚点里说不清的地方",
      "blocking": true,
      "question": "需要人确认的问题"
    }
  ],
  "doneDefinition": "全部关键要求成立，且没有未结账本时的完成定义"
}
```

要求：

- `goalReading` 非空，必须能看出交付物、约束、完成标准。
- `requirements` 至少 1 条，建议不超过 24 条；每条 `quote` 必须逐字出现在锚点里。
- `critical` 至少 1 条；关键要求是 `passed` 的必要条件。
- `ambiguities` 可以为空；`blocking: true` 的条目会直接阻止判决和迭代。
- 合同的 `anchorHash` 必须与当前 `AnchorSnapshot` 一致。

### 6.2 合同生成时机

**第一次审计，先于判决，单独一次模型调用。**

- 输入只有：锚点、`【目标说明】`、必要的配置（不传本轮证据、不传执行模型自述）。
- 复用现有验证器的 LLM 客户端和路由，不新开 provider；合同调用不带工具，只返回 JSON。
- 这样合同不会被本轮证据“合理化”，也不会被执行模型的自述带偏。
- 合同生成成功后持久化；正常路径后续轮次复用，不重复调用；只有 `contractGap` 补漏时最多再调用一次。
- 第一次审计多一次模型调用；正常判决轮次不增加调用次数。

合同提示词的硬约束：

- 角色是“目标合同审计员”，不是执行者；禁止给下一轮建议、禁止输出 `passed` / `nextFocus`。
- 先逐句读锚点，再拆交付物、范围、约束、完成标准、禁止事项；每条要求的 `quote` 必须逐字来自锚点。
- `【目标说明】` 只用于消解指代和补全上下文，不能当契约；锚点没有的要求不得写进合同。
- 锚点本身不完整、指代不清、或存在两种合理解释时，写 `ambiguities`；影响交付的标 `blocking: true`。
- 输出只能是合同 JSON，不能夹带判决、计划或对执行模型的评价。

不把合同生成放在目标创建瞬间，原因：

- `create_goal` 还在人类 turn 内，插入验证器调用会和执行模型抢同一轮上下文。
- 目标创建不应该因为验证器路由失败而无法成立。
- 第一次审计前，执行模型已经能看到 `【锚点】` 和 `【目标说明】`，合同不会改变执行侧看到的目标。

### 6.3 合同门禁

合同必须通过以下检查，才允许进入判决：

1. `goalReading` 非空。
2. `requirements` 非空，id 唯一。
3. 每条 `quote` 用现有 `quoteAnchor` 核对，必须能在锚点中逐字找到。
4. 至少一条 `critical: true`。
5. `ambiguities` 结构合法；`blocking: true` 的条目必须有 `question`。
6. 合同 `anchorHash` 与 snapshot 一致；不一致则重新生成。
7. `version` 是当前支持的 schema 版本，`revision` 是正整数。
8. `doneDefinition` 非空，且不能与 `requirements` 矛盾。

失败处理：

- 合同调用使用独立重试计数（最多 2 次），不占判决重试预算。
- 第一次失败：带具体错误再问一次。
- 第二次仍失败：park，焦点写「验证器无法建立目标合同，需人工确认」，不迭代。
- 存在 blocking 歧义：不进入判决，直接 park，焦点写歧义问题。

### 6.4 合同持久化与修订

- 路径：`~/.dsh/goal-iteration-contracts/<goalId>.json`。
- 内存缓存 + 原子写；写失败不阻塞判决，但诊断记录 `contract-write-failed`。
- 合同在同一个 `anchorHash` 下**冻结**；后续轮次只读，不允许验证器在判决里直接追加或修改要求。
- 验证器如果发现合同漏了锚点要求，只能返回 `contractGap`（`quote` / `statement` / `evidenceNeeded`），并**不得同时给判决**：
  - Host 先核对 `quote` 逐字命中锚点；
  - 命中则丢弃本轮判决，按“补漏”提示重生成整份合同，`revision` 递增，旧合同进历史；
  - 每个锚点最多重生成 1 次；仍失败 park，交人确认；
  - 未命中则按无效 `contractGap` 处理，不重生成。
- 这样合同只能由独立的合同调用建立，不能被判决阶段的证据“顺手扩张”。
- 如果锚点 hash 变化（新建 goal 或人工确认换锚点），旧合同作废，重新生成。

## 七、判决阶段：按合同逐条验收

### 7.1 验证器输入

在现有输入前面增加合同段：

```text
锚点（用户最初的目标，逐字不可改写）：
<anchor>

目标说明（执行模型创建目标时的解释，仅供理解，不作为最终契约）：
<brief>

目标合同（第一次审计时建立，后续轮次复用）：
- goalReading: ...
- r1 [critical] quote=... statement=... evidenceNeeded=...
- r2 ...
- 待确认歧义：...

上轮遗留：...
历次改写：...
执行模型自述：...
本轮焦点：...
验收判据：...
TODO / 产物现状 / 证据 / 检查：...
```

### 7.2 判决 JSON 扩展

沿用现有字段，新增/收紧：

```json
{
  "passed": false,
  "outcome": "UNMET",
  "reason": "指到具体证据",
  "anchorHits": ["逐字锚点片段"],
  "criteria": [
    {
      "id": "r1",
      "statement": "合同要求的复述",
      "status": "met",
      "critical": true,
      "evidence": "证据位置或说明"
    }
  ],
  "contractGap": null,
  "ledger": [],
  "left": [],
  "nextFocus": {
    "criterionId": "r2",
    "instruction": "下一轮只做这一条"
  },
  "acceptance": [],
  "missing": [],
  "artifactRefs": []
}
```

约束：

- `criteria` 必须覆盖合同中的每一条 `critical` 要求，id 必须来自合同；非关键要求可以标 `unknown` 或省略。
- 不允许出现合同里没有的 criterion id；发现合同漏项只能走 `contractGap`，且本轮不判决、不迭代。
- `contractGap` 非空时，判决其他字段一律不应用；Host 先核对 `quote`，再决定是否重生成合同。
- `passed: true` 只在所有关键 criterion 为 `met`、`ledger` 为空、没有 blocking 歧义时成立。
- `passed: false` 且要迭代时，`nextFocus.criterionId` 必须指向一条 `unmet` 的关键要求；`instruction` 必须只描述这一条。
- 账本项必须绑定合同 criterion；绑定项在仍有欠账时必须是 `unmet` / `unknown`，不能是 `met`。如果所有关键要求都 `met` 但账本非空，视为合同状态与账本矛盾，判决无效，重判而不是直接迭代。
- 证据缺口走现有 closure；closure 失败 park，不硬判通过。
- `anchorHits` 仍逐字核对；一条都对不上，判决无效，重问或停机。

### 7.3 判决门禁

`gateVerdict` 在现有账本/产物门禁之前增加合同门禁：

| 条件 | 结果 |
| --- | --- |
| 合同缺失 / 不合法 | 不判决；重试或 park |
| `contractGap` 非空 | 本轮判决作废；quote 命中则重生成合同，否则按无效判决 |
| 有 blocking 歧义 | park，等人确认 |
| 关键 criterion 缺失 | 判决无效 |
| criterion id 不在合同里 | 判决无效 |
| `passed:true` 但有 unmet 关键项 | 强制不通过 |
| `passed:true` 但 ledger 非空 | 强制不通过；若没有 unmet 关键项，判决无效 |
| `passed:false` 且 `nextFocus.instruction` 非空，但 `criterionId` 缺失/指向非 unmet 项 | 判决无效，重问 |
| ledger 非空，但没有任何 unmet / unknown 关键项可绑定 | 判决无效，重判 |
| 所有关键项 met、ledger 空、证据成立 | 允许 passed |
| 所有关键项 met、仅证据缺口 | 走 closure，不直接开新轮 |

### 7.4 迭代决策矩阵

```text
合同不成立            → 重问 / park
blocking 歧义         → park，输出问题
有 unmet 关键要求     → iterate，焦点必须绑定该要求
账本未清但无 unmet   → 判决无效，重判；不凭空迭代
全部关键要求 met
  ├─ 账本为空，证据齐全 → passed
  └─ 仅证据缺口         → closure 一次；失败 park
```

这张表是“是否迭代”的唯一入口。验证器不能再给一个和合同无关的 `nextFocus`。

## 八、插件侧改动点

### 8.1 `logic.js`

- `MARK` 增加 `brief: '【目标说明】'`。
- `parseObjective` 增加 `brief` 字段；兼容旧五段目标（没有 `【目标说明】`）。
- `composeObjective` 增加 `brief` 参数，顺序：锚点 → 目标说明 → 上轮遗留 → 本轮焦点 → 上轮判决 → 验收。
- 新增 `findCreationAnchorMessages(events, goalId, turn)`：返回同一 turn 最近的人类消息；若是指代式续写，回溯最多 4 条人类消息，返回补齐后的 segment 列表。
- 新增 `isContinuation(text)`：识别“继续/开始/按这个/就这个/照做/好/行/OK/go”等短指代，以及只含“这个/那个/上面/刚才/前面”而无具体对象的文本。
- 新增 `anchorSnapshot` / `anchorHash` 工具函数；`anchorHash` 按 `segments` 顺序计算，保证同一段原话得到同一 hash。
- 新增 `validateContract(contract, anchor)`：检查结构、id、quote、critical、ambiguities。
- 新增 `validateContractGap(gap, anchor)`：检查 `quote` 逐字命中锚点；`contractGap` 不能和判决字段同时生效。
- 新增 `buildContractRepairInput(anchor, brief, gap)`：补漏时只带锚点、目标说明和缺口描述，不带本轮证据。
- 扩展 `buildVerifierInput`：增加合同段、目标说明段；合同阶段使用单独的 `buildContractInput`（只有锚点和目标说明）。
- 扩展 `gateVerdict`：合同覆盖、criterion id、`passed` 与 `nextFocus` 的绑定关系。

### 8.2 `index.js`

- `goal/change create`：
  - 捕获 `AnchorSnapshot`（含 `segments`、`source`、`contextIncomplete`）；
  - 写 sidecar；
  - 如需要，调用 `ctx.goals.edit` 规范化 objective；
  - 用 `normalizing` 标记忽略自己触发的 `goal/change edit`，避免递归；
  - 若 create 事件内 edit 不被宿主接受，排到下一 tick 重试一次；仍失败只诊断，不阻塞创建。
- 审计前：
  - `resolveAnchor(events, goalId, snapshot)`：snapshot 优先，create objective 回退；
  - 首次审计：调用合同生成；合同失败/歧义按门禁处理；
  - 后续审计：加载合同，校验 `anchorHash`。
- `applyVerdict`：
  - 先处理 `contractGap`：本轮不应用，按 6.4 重生成合同；
  - 使用合同 criterion 状态；
  - `nextFocus` 绑定检查；
  - park 时把歧义问题写进焦点。
- 诊断新增步骤：
  - `anchor-snapshot`
  - `anchor-fallback`
  - `anchor-objective-normalized`
  - `contract-start`
  - `contract-invalid`
  - `contract-parked`
  - `contract-loaded`
  - `contract-gap`
  - `contract-regenerated`
  - `next-focus-rejected`

### 8.3 `client.js`

本次不要求重画目标行。最小改动：

- 目标行只显示 `【锚点】` 段（按现有行宽截断），不把 `【目标说明】` 拼进对话行；展开面板或诊断里再看说明。
- 投影版本：`goal` / `goal-iteration` 字段结构不变，只改 `objective` 文本的展示；如客户端有按插件版本失效的缓存，随 `package.json` 的 2.29.0 一起更新，不新增投影字段。
- 若合同存在 blocking 歧义，行仍显示「目标已暂停」或对应 park 状态；
- 展开面板可选增加一行「目标合同：N 条关键要求，M 条待确认」；
- 不把合同全文塞进对话行，避免把审计内部结构变成用户噪音。

### 8.4 文档

- `docs/DESIGN.md`：新增锚点来源、合同、门禁三节。
- `docs/DETAIL.md`：补 `AnchorSnapshot`、`GoalContract`、sidecar、诊断字段。
- `docs/FLOW.md`：补创建到首次审计的时序。
- `docs/PLUGIN.md`：说明“锚点优先用户原话；目标有歧义会停下来问人”。
- `README.md`：测试数与新能力；宣传图可后续再重绘。

## 九、兼容与迁移

| 场景 | 行为 |
| --- | --- |
| 旧目标，无 snapshot | 首次审计从 create objective 建 snapshot，`source: goal-objective` |
| `/goal` 入口 | 有命令文本则用命令文本；否则回退 objective |
| `create_goal` 找不到人类消息 | 回退 objective，不编辑目标 |
| objective 编辑 CAS 失败 | 记录诊断；首次审计仍用 snapshot；下一轮前重试一次 |
| 旧目标已有 `【锚点】` | `parseObjective` 兼容；snapshot 的 anchorHash 与当前锚点比对 |
| sidecar 丢失 | 从 create objective 回退并重建；合同重新生成 |
| 用户手动改 objective | 不改 snapshot；锚点仍以 snapshot 为准；诊断提示 `anchor-manual-edit` |
| 目标重新创建 | 新 goalId，新 snapshot、新合同 |

版本策略：

- 插件版本 **2.29.0**。
- 不改 DSH `engines.dsh` 下限；仍兼容 `0.2.2-rc.5`。
- 不发布，直到明确说“发最新版”。

## 十、测试与验收

### 10.1 单元测试

- 锚点捕获：
  - `goal/change create` 前有同一 turn 的人类消息 → 取最近一条；
  - 跳过 goal/verifier/子代理消息；
  - 多条人类消息 → 取最近；
  - 当前消息是“继续/按这个”且上一条是目标 → 取“上一条目标 + 当前续写”，`source: user-message-thread`；
  - 连续多次“继续” → 回溯到最近一条可独立表达目标的消息，不把“继续”当锚点；
  - 没有人类消息 → 回退 objective；
  - `/goal` 入口 → 回退或命令文本。
- objective 规范化：
  - 锚点不同 → 写入 `【锚点】` + `【目标说明】`；
  - 已规范化 → 不重复编辑；
  - 编辑失败 → 不阻塞，诊断记录。
- 合同校验：
  - quote 不在锚点 → 拒绝；
  - 无 critical → 拒绝；
  - duplicate id → 拒绝；
  - blocking 歧义 → park；
  - 合同 hash 不匹配 → 重新生成。
- `contractGap`：
  - quote 命中锚点 → 本轮判决作废，合同重生成一次；
  - quote 不命中 → 按无效判决处理，不重生成；
  - 第二次 gap → park，不无限循环；
  - gap 与 `passed` / `nextFocus` 同时出现 → 判决字段不应用。
- 判决门禁：
  - 全部关键项 met + ledger 空 → passed；
  - 有 unmet 关键项 + 合法 nextFocus → iterate；
  - nextFocus 指向 met/不存在项 → 拒绝；
  - ledger 非空但没有 unmet 关键项可绑定 → 拒绝；
  - 全部 met + 证据缺口 → closure；
  - 合同缺失 → 不判决。
- 回归：实现后 190 条测试全部保持通过（2.28.9 基线 173 条 + 2.29.0 新增 17 条）。

### 10.2 真实 DSH 验证

本轮实跑（真实 DSH `0.2.2-rc.5`，headless，均不设 `DSH_INSTALL_DIR`，临时 profile 安装 2.29.0 tarball）：

1. **create_goal 摘要场景**：通过。`create_goal.objective` 只有模型摘要「执行 omega 文件的创建与校验任务」；`【锚点】` 是 create 前用户原话，`【目标说明】` 保留摘要；合同 4 条 critical，验证器逐条命中，`phase=complete`。
2. **多轮指代场景**：通过。第一轮只让模型记住目标并回复 `ready`，不建目标；同一会话第二轮只说「继续」，模型才创建目标。锚点快照 `source:user-message-thread`、2 段，正文为「上一条完整目标 + 继续」，不是单独的「继续」；合同 4 条、3 条 critical，`phase=complete`。
3. **两轮迭代场景**：通过。第一轮只写 `omega`；验证器发现合同漏项后 `contractGap` 重生成（revision 1 → 2），判决 `iterate`，`nextFocusCriterion` 指向未满足的「第二轮追加 done」；第二轮自动开始，写入并读回 `omega / done`，`passed:true`、`phase=complete`、`roundsStarted=1`。
4. **歧义场景**：通过。合同生成 3 条 blocking 歧义，验证器未被调用即 `pause`，目标写回「目标合同待确认」，不自动迭代。
5. **环境与 web 回归**：非目标会话为 `no-goal`、正常回复 `ok`，不出现目标行；所有真实 run 均不设 `DSH_INSTALL_DIR`，Host 包从 CLI 入口解析成功。2.29.0 装入 web 测试 profile 后，`dsh --profile dsh-goal-2287-web3 --no-open --port 4173` 启动成功；带 token 的根页面 200（41.5 KB），bootstrap 含 `"id":"dsh-goal-iteration"` 和 client.js 入口，client bundle 200（49.4 KB）；`--dump-config` 含 `goal-iteration / dsh-goal-iteration`，停止后端口关闭。

补充：多轮场景第一次复跑时，合同回复在 350 字符处被 `max-tokens` 截断（空首 token 之外的半截 JSON），目标被误停车；已补「截断也同路由 8192 重试一次」，并让重试使用新的完整超时窗口（第一次复跑因重试继承已耗时间而在 60 秒处超时），复跑通过。两轮场景还真实覆盖了 `contract-gap → contract-regenerated → iterate → 第二轮 complete` 全链路；最终包复跑时合同 7 条一次生成、无 gap，round 0 failed / round 1 passed，`contract-loaded revision=1` 确认加载保留 revision。

### 10.3 验收标准

- `create_goal` 目标 objective 的 `【锚点】` 等于创建时人类消息原文（仅首尾空白归一化；多轮“继续”场景为“目标 + 续写”拼接）。
- 第二轮的“继续”不会单独成为锚点；锚点至少包含上一条可独立表达目标的人类消息。
- `【目标说明】` 存在且保留原始 objective（仅当不同）。
- 验证器第一次审计先产出合同；合同不合规时没有 `passed`/`nextFocus` 被应用。
- 任何一个 iterate 判决都有 `nextFocus.criterionId`，且指向合同中的 unmet 关键要求。
- blocking 歧义一定 park，不会自动开下一轮。
- DSH 安装目录、`goal` 投影 schema、`create_goal` 工具定义均无改动。
- `npm test` 全绿，真实 headless 四条通过。

## 十一、风险与处理

| 风险 | 处理 |
| --- | --- |
| 用户原话包含上下文指代，单独看不够 | 捕获时回溯上一条可独立表达目标的人类消息，锚点保存“目标 + 续写”；仍不完整则合同标 blocking 歧义 |
| 用户原话包含“请创建目标”等过程指令 | 整段保留，合同只提取交付性要求；不为了干净再改写一次 |
| 合同模型仍然理解错 | `quote` 逐字核对、critical 覆盖、证据映射、人工 park；不追求无法证明的“主观理解” |
| 第一次审计多一次 LLM 调用 | 正常一次；合同持久化复用；只有 `contractGap` 补漏时最多再一次 |
| 目标创建时 edit 竞争/CAS 失败 | 幂等 + 诊断 + 首次审计使用 snapshot；下一轮前重试 |
| sidecar 丢失 | 从 create objective 回退；合同重建；诊断记录 |
| 旧五段目标不兼容 | `parseObjective` 兼容；`【目标说明】` 为可选段 |
| 合同过严导致频繁 park | 合同只要求关键项；非关键项可 unknown；blocking 歧义才停 |
| 合同被验证器用来扩权 | 合同冻结；判决期只能报 `contractGap`，本轮不判决；补漏重生成最多一次 |

## 十二、决策记录

- **D1**：锚点优先用户原话，`create_goal.objective` 退为 `【目标说明】`。
- **D2**：用户原话按 goalId 快照到插件 sidecar，不改 DSH。
- **D3**：验证器第一次审计先独立生成合同，再判决；合同持久化复用。
- **D4**：迭代必须绑定合同中的 unmet 关键要求；无绑定不迭代。
- **D5**：blocking 歧义直接 park，不猜。
- **D6**：全部改动只在插件侧；DSH 零改动。
- **D7**：版本 2.29.0；未明确说“发最新版”不发布。

## 十三、实施顺序

1. 加 `AnchorSnapshot` 捕获、sidecar、`【目标说明】` 和 objective 规范化。
2. 改 `findAnchor`/审计入口，优先 snapshot；跑旧目标回归。
3. 加合同 schema、合同生成调用、合同门禁。
4. 扩展判决 JSON 和 `gateVerdict`，绑定 `nextFocus.criterionId`。
5. 补前端 park 文案/展开摘要（最小）。
6. 单测、真实 headless 四条、web/无环境变量回归。
7. 文档、CHANGELOG、版本号 2.29.0。

## 十四、开放问题

- 用户原话是否要剥离“请创建目标”这类外壳？当前建议：不剥离，保持逐字；合同阶段只提取交付性要求。
- 合同第一次生成放在第一次审计，是否足够？如果希望目标一开始就有合同，可在 `/goal` 创建后异步生成；但会增加创建期调用和竞态，暂不做。代价是 blocking 歧义可能要到第一轮结束才被发现；如果实测证明浪费明显，再把合同生成提前到“第一轮开始前”，而不是创建瞬间。
- 合同 sidecar 的清理策略？建议按 goalId 保留，后续加按时间/数量清理，不影响正确性。
- 是否在前端展示合同全文？建议只在展开面板显示摘要，避免把审计内部结构变成对话噪音。
