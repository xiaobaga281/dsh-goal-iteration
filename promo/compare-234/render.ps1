# 重新渲染 2.33.0 → 2.34.0 版本对比图（1600×1600 方图 + 3200×3200 高清版）。
# 依赖：Python 3 + Pillow；Edge / Chrome / Chromium 任一。
# 用法：pwsh -NoProfile -File .\render.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$poster = Join-Path $root '..\douyin-234\render_poster.py'
$candidates = @('python', 'py', 'python3') | ForEach-Object { (Get-Command $_ -ErrorAction SilentlyContinue).Source } |
  Where-Object { $_ } | Select-Object -Unique
$python = $candidates | Where-Object {
  & $_ -c 'import PIL' > $null 2>&1
  $LASTEXITCODE -eq 0
} | Select-Object -First 1
if (-not $python) { throw 'Python with Pillow not found (pip install pillow)' }

& $python $poster (Join-Path $root 'compare.html') (Join-Path $root 'compare.png') `
  --width 1600 --height 1600
if ($LASTEXITCODE -ne 0) { throw 'render failed: compare.png' }
& $python $poster (Join-Path $root 'compare.html') (Join-Path $root 'compare@2x.png') `
  --width 1600 --height 1600 --out-width 3200 --out-height 3200
if ($LASTEXITCODE -ne 0) { throw 'render failed: compare@2x.png' }