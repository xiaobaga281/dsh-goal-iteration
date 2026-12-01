# 渲染 promo/src/*.html 为 3200x1800 PNG（2x DPR），输出到 promo/ 根目录。
# 用法：pwsh -File render.ps1          只出 PNG
#       pwsh -File render.ps1 -Preview 另外生成 1600x900 的 JPG 预览到 src/
param([switch]$Preview)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$src  = Join-Path $root 'src'
$edgeCandidates = @(
  "$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe"
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
)
$edge = $edgeCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $edge) { throw 'Microsoft Edge not found (msedge.exe)' }

$pages = [ordered]@{
  '01-hero'      = '01-hero.html'
  '02-mechanism' = '02-mechanism.html'
  '03-frontend'  = '03-frontend.html'
  '04-why'       = '04-why.html'
}

$profileDir = Join-Path $env:TEMP 'gi-promo-edge-profile'

foreach ($name in $pages.Keys) {
  $html = Join-Path $src $pages[$name]
  $out  = Join-Path $root "$name.png"
  $url  = 'file:///' + ($html -replace '\\', '/' -replace ' ', '%20')
  & $edge --headless=new --disable-gpu --hide-scrollbars --no-first-run `
    --user-data-dir="$profileDir" --force-device-scale-factor=2 --window-size=1600,900 `
    --virtual-time-budget=4000 --screenshot="$out" $url 2>$null | Out-Null
  if (-not (Test-Path -LiteralPath $out)) { throw "render failed: $name" }
  Write-Host ("{0} -> {1}" -f $name, $out)
}

if ($Preview) {
  Add-Type -AssemblyName System.Drawing
  $jpeg = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
    Where-Object { $_.MimeType -eq 'image/jpeg' }
  foreach ($name in $pages.Keys) {
    $png = Join-Path $root "$name.png"
    $img = [System.Drawing.Image]::FromFile($png)
    $bmp = New-Object System.Drawing.Bitmap(1600, 900)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($img, 0, 0, 1600, 900)
    $ps = New-Object System.Drawing.Imaging.EncoderParameters(1)
    $ps.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(
      [System.Drawing.Imaging.Encoder]::Quality, 92)
    $bmp.Save((Join-Path $src "_p-$name.jpg"), $jpeg, $ps)
    $g.Dispose(); $bmp.Dispose(); $img.Dispose()
  }
}
