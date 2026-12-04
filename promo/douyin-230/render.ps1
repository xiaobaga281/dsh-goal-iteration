# 重新渲染 2.30.0 抖音竖版四张图（1200×1500，4:5）。
# 依赖：Python 3 + Pillow；Edge / Chrome / Chromium 任一。
# 用法：pwsh -NoProfile -File .\render.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$python = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $python) { $python = (Get-Command py -ErrorAction SilentlyContinue).Source }
if (-not $python) { throw 'Python not found' }

$pages = @('01-cover', '02-mechanism', '03-ui', '04-contrast')
foreach ($name in $pages) {
  & $python (Join-Path $root 'render_poster.py') `
    (Join-Path $root ($name + '.html')) `
    (Join-Path $root ($name + '.png')) `
    --width 1200 --height 1500
  if ($LASTEXITCODE -ne 0) { throw "render failed: $name" }
}
