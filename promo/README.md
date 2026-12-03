# 宣传图 · dsh-goal-iteration

四张一套，石墨黑底、极细描线、Noto Sans SC + Cascadia Mono，插件官方色板。
画布 1600×900，按 2x 渲染，成图 **3200×1800 PNG**，可直接放进 README 或发布页。当前图仍是 2.28.7 的 167 tests 版，2.29.0 的六段式 / 合同机制尚未重绘；README 图链已改为 GitHub 固定版本图床，仓库根 `screenshots.json` 同时声明这四张图供插件市场读取。

| 文件 | 主题 | 讲了什么 |
| --- | --- | --- |
| `01-hero.png` | 目标自迭代 | 主视觉：环形锚点回环、对话流里的一行扫光、三枚机制 chip、167 tests |
| `02-mechanism.png` | 一轮要过六道关 | 锚点 / 五段式 / 执行轮 / 独立验证器 / Host 通过门 / 判决落地 + 五检条 + 五段式样例 + 停机四律 |
| `03-frontend.png` | 那一行自己会说真话 | 对话流 mock（第 3→4 轮、自迭代→已迭代、判决展开）+ 五种说法状态表 + 三帧扫光时间轴 |
| `04-why.png` | 它修的不是「完成」 | 没有审计的漂移五连 vs 有审计的锚点树，286 / 18 / 13 / 11 诊断数据 |

## 重新渲染

```powershell
pwsh -NoProfile -File .\render.ps1            # 只出四张 PNG
pwsh -NoProfile -File .\render.ps1 -Preview   # 额外在 src\ 下出 1600×900 JPG 预览
```

渲染用系统已安装的 Microsoft Edge 无头模式，不依赖联网与 AI 生成，文字零改写。依赖：

- 系统已安装的 Microsoft Edge（`msedge.exe`）
- 系统字体 `Noto Sans SC`、`Cascadia Mono`

## 源文件

- `src/poster.css` — 共享设计系统（色板、栅格、四角刻度、plate 页眉页脚）
- `src/01-hero.html` `02-mechanism.html` `03-frontend.html` `04-why.html` — 四张图的版式

改文案或版式只改 `src/`，再跑一次 `render.ps1` 即可复现。

## 色板

`#4F8CFF` 蓝 · `#7B5CFF` 紫 · `#6FD7FF` 点亮/扫光 · `#63D9A6` 完成 · `#E3A648` 暂停 · `#F2765B` 受阻
