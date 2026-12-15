# 重新渲染 2.33.0 抖音竖版四张图（1200×1500，4:5）。
# 依赖：Python 3 + Pillow；Edge / Chrome / Chromium 任一。
# 用法：pwsh -NoProfile -File .\render.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
# Pick the first interpreter that actually has Pillow; `python` on PATH is often
# a Microsoft Store stub without site-packages.
$candidates = @('python', 'py', 'python3') | ForEach-Object { (Get-Command $_ -ErrorAction SilentlyContinue).Source } |
  Where-Object { $_ } | Select-Object -Unique
$python = $candidates | Where-Object {
  & $_ -c 'import PIL' > $null 2>&1
  $LASTEXITCODE -eq 0
} | Select-Object -First 1
if (-not $python) { throw 'Python with Pillow not found (pip install pillow)' }

$pages = @('01-cover', '02-mechanism', '03-ui', '04-contrast')
foreach ($name in $pages) {
  & $python (Join-Path $root 'render_poster.py') `
    (Join-Path $root ($name + '.html')) `
    (Join-Path $root ($name + '.png')) `
    --width 1200 --height 1500
  if ($LASTEXITCODE -ne 0) { throw "render failed: $name" }
}
