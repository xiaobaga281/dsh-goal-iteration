# 宣传图 · dsh-goal-iteration

2.34 更新主题的一套四张，已随 2.34.6 同步图中版本号与测试数（`v2.34.6` / `349 TESTS`），石墨黑底、极细描线、冷蓝单色强调，Noto Serif SC + Noto Sans SC + Cascadia Mono。
画布 **1200×1500（4:5）**，按 2x 渲染后下采样，适合抖音图文和 README / 发布页。

## 竖版四张（`douyin-234/`）

| 文件 | 主题 | 讲了什么 |
| --- | --- | --- |
| `01-cover.png` | 封面 | 迭代不失忆 / 收尾不跑偏；R1 → R2 的“上一轮记忆”胶囊 |
| `02-mechanism.png` | 机制 | 上一轮，这一轮算数；读上一轮 / 重新核对 / 发现损坏 / 关键阻止 / 普通提醒 / 清单为空 |
| `03-ui.png` | 暂停状态 | 暂停，不是失败；对话行 + 五种状态，清单保留、恢复后同一轮可审 |
| `04-contrast.png` | 前后对比 | 不是多跑一轮，是少错一轮；以前 vs 2.34.6，4 项变化 + 3 个真实数字 |

## 2.33.0 → 2.34.0 版本对比图（`compare-234/`）

1600×1600 方图，复用同一套石墨编辑风格：一图看清 2.33.0 → 2.34.0 的六层进步（先问 / 问准 / 问完 / 证据 / 门禁 / 结构）与四个前后数字。这是 2.34.0 发布时的历史对比图，文案与 README 图床链接保留 `v2.34.0`，不随 2.34.6 改写。

| 文件 | 说明 |
| --- | --- |
| `compare-234/compare.png` | 1600×1600 主图 |
| `compare-234/compare@2x.png` | 3200×3200 高清版 |
| `compare-234/compare.html` | 版式源文件（引用 `../douyin-234/base.css`） |
| `compare-234/render.ps1` | 重新渲染脚本 |

## 重新渲染

```powershell
pwsh -NoProfile -File .\douyin-234\render.ps1
pwsh -NoProfile -File .\compare-234\render.ps1
```

依赖：

- Python 3 + Pillow
- 系统已安装 Microsoft Edge / Chrome / Chromium 任一
- 系统字体 `Noto Serif SC`、`Noto Sans SC`、`Cascadia Mono`

渲染脚本会自动查找浏览器；找不到时可用 `CHROMIUM_BIN` 指定。

## 源文件（`douyin-234/`）

- `base.css` — 石墨编辑海报 v2 的共享设计系统
- `overrides.css` — 1200×1500 竖版尺寸与字号覆盖
- `01-cover.html` `02-mechanism.html` `03-ui.html` `04-contrast.html` — 四张图的版式
- `render_poster.py` / `render.ps1` — 固定画布渲染

## 色板

`#A6C9E8` 冷蓝强调 · `#91D4B5` 已验证 · `#C7A56F` 暂停 · `#C88D86` 受阻