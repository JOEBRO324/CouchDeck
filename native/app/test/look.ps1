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
# the test machine's own windows step aside: a key press meant for the front window would stop its console, and all of it
Add-Type 'using System; using System.Runtime.InteropServices; public static class W { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); }'
Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "window: $($_.ProcessName) '$($_.MainWindowTitle)'"; [void][W]::ShowWindow($_.MainWindowHandle, 0) }
$web = Start-Process python -ArgumentList (Join-Path $PSScriptRoot 'serve.py'), 8801 -PassThru -WindowStyle Hidden
# a second site with a name of its own, and a small program that stands in for a game
Add-Content "$env:SystemRoot\System32\drivers\etc\hosts" "`n127.0.0.1 news.couchdeck.example"
$game = Join-Path $Out 'Games\Test Game'; New-Item -ItemType Directory -Force $game | Out-Null
Copy-Item "$env:SystemRoot\System32\charmap.exe" (Join-Path $game 'testgame.exe')
$runs = Get-Content (Join-Path $PSScriptRoot 'look.txt') | Where-Object { $_ -and $_ -notmatch '^#' }
foreach ($r in $runs) {
  $name, $set, $script = $r -split '\s*\|\s*', 3
  if ($Only -and $name -notmatch $Only) { continue }
  $data = Join-Path $Out "data-$name"; New-Item -ItemType Directory -Force $data | Out-Null
  $s = Get-Content (Join-Path $PSScriptRoot 'settings.json') -Raw | ConvertFrom-Json -AsHashtable
  $s['introAnimation'] = $false; $s['idleMinutes'] = 0
  foreach ($kv in ($set -split '\s+' | Where-Object { $_ })) { $k, $v = $kv -split '=', 2; $s[$k] = ($v | ConvertFrom-Json) }
  $s | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $data 'settings.json')
  @{ games = @(@{ name = 'Test Game'; path = (Join-Path $game 'testgame.exe') }) } | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $data 'games.json')
  $env:COUCHDECK_DATA = $data; $env:COUCHDECK_SCRIPT = "$script log quit"; $env:COUCHDECK_SHOTS = Join-Path $Out $name; $env:COUCHDECK_FAKE_GAMES = Join-Path $Art 'games.json'
  New-Item -ItemType Directory -Force $env:COUCHDECK_SHOTS | Out-Null
  "##### $name"
  $p = Start-Process $Exe -PassThru
  if (-not $p.WaitForExit(120000)) { "still running after 120 s: ended"; & taskkill /F /T /PID $p.Id | Out-Null } else { "ended with $($p.ExitCode)" }
  foreach ($f in 'script.txt') { $x = Join-Path $env:COUCHDECK_SHOTS $f; if (Test-Path $x) { Get-Content $x } }
  Get-Process testgame -ErrorAction SilentlyContinue | Stop-Process -Force
  $x = Join-Path $data 'crash.txt'; if (Test-Path $x) { "CRASH"; Get-Content $x }
  Get-ChildItem $env:COUCHDECK_SHOTS -Filter *.jpg | Sort-Object LastWriteTime | ForEach-Object { Show-Picture $_.FullName "$name-$($_.BaseName)" }
}
Stop-Process -Id $web.Id
Get-Process testgame -ErrorAction SilentlyContinue | Stop-Process -Force
