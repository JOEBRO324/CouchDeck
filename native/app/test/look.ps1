# Runs the app through lists of presses on a Windows machine and prints its pictures in the log (as text: this
# project's cloud sessions can read logs, not artifacts).
param([string]$Exe, [string]$Art, [string]$Out, [string]$Only = '')
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $Out | Out-Null
function Show-Picture($f, $name) {
  $i = [System.Drawing.Image]::FromFile($f); $w = 1280; $h = [int]($i.Height * 1280 / $i.Width)
  $b = New-Object System.Drawing.Bitmap $w, $h; $g = [System.Drawing.Graphics]::FromImage($b); $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($i, 0, 0, $w, $h)
  $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
  $p = New-Object System.Drawing.Imaging.EncoderParameters 1; $p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 78L
  $m = New-Object System.IO.MemoryStream; $b.Save($m, $enc, $p); $t = [Convert]::ToBase64String($m.ToArray())
  "=====PICTURE $name"; for ($k = 0; $k -lt $t.Length; $k += 4000) { $t.Substring($k, [Math]::Min(4000, $t.Length - $k)) }; "=====END"
  $g.Dispose(); $b.Dispose(); $i.Dispose()
}
$web = Start-Process python -ArgumentList (Join-Path $PSScriptRoot 'serve.py'), 8801 -PassThru -WindowStyle Hidden
$runs = Get-Content (Join-Path $PSScriptRoot 'look.txt') | Where-Object { $_ -and $_ -notmatch '^#' }
foreach ($r in $runs) {
  $name, $set, $script = $r -split '\s*\|\s*', 3
  if ($Only -and $name -notmatch $Only) { continue }
  $data = Join-Path $Out "data-$name"; New-Item -ItemType Directory -Force $data | Out-Null
  $s = Get-Content (Join-Path $PSScriptRoot 'settings.json') -Raw | ConvertFrom-Json -AsHashtable
  $s['introAnimation'] = $false; $s['idleMinutes'] = 0
  foreach ($kv in ($set -split '\s+' | Where-Object { $_ })) { $k, $v = $kv -split '=', 2; $s[$k] = ($v | ConvertFrom-Json) }
  $s | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $data 'settings.json')
  $env:COUCHDECK_DATA = $data; $env:COUCHDECK_SCRIPT = "$script log quit"; $env:COUCHDECK_SHOTS = Join-Path $Out $name; $env:COUCHDECK_FAKE_GAMES = Join-Path $Art 'games.json'
  New-Item -ItemType Directory -Force $env:COUCHDECK_SHOTS | Out-Null
  "##### $name"
  $p = Start-Process $Exe -PassThru
  if (-not $p.WaitForExit(90000)) { "still running after 90 s: ended"; & taskkill /F /T /PID $p.Id | Out-Null } else { "ended with $($p.ExitCode)" }
  foreach ($f in 'script.txt') { $x = Join-Path $env:COUCHDECK_SHOTS $f; if (Test-Path $x) { Get-Content $x } }
  $x = Join-Path $data 'crash.txt'; if (Test-Path $x) { "CRASH"; Get-Content $x }
  Get-ChildItem $env:COUCHDECK_SHOTS -Filter *.jpg | Sort-Object LastWriteTime | ForEach-Object { Show-Picture $_.FullName "$name-$($_.BaseName)" }
}
Stop-Process -Id $web.Id
