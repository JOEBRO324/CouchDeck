# Runs the app through lists of presses on a Windows machine and prints its pictures in the log (as text: this
# project's cloud sessions can read logs, not artifacts).
param([string]$Exe, [string]$Art, [string]$Out, [string]$Only = '')
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $Out | Out-Null
function Show-Picture($f, $name) {
  $i = [System.Drawing.Image]::FromFile($f); $w = $(if ($name -match '^tour') { 1920 } else { 1280 }); $h = [int]($i.Height * $w / $i.Width)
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
$pyw = python -c "import sys, os; print(os.path.join(os.path.dirname(sys.executable), 'pythonw.exe'))"
$runs = Get-Content (Join-Path $PSScriptRoot 'look.txt') | Where-Object { $_ -and $_ -notmatch '^#' }
foreach ($r in $runs) {
  $name, $set, $script = $r -split '\s*\|\s*', 3
  if ($Only -and $name -notmatch $Only) { continue }
  $data = Join-Path $Out "data-$name"; New-Item -ItemType Directory -Force $data | Out-Null
  $s = Get-Content (Join-Path $PSScriptRoot 'settings.json') -Raw | ConvertFrom-Json -AsHashtable
  $s['introAnimation'] = $false; $s['idleMinutes'] = 0
  foreach ($kv in ($set -split '\s+' | Where-Object { $_ })) { $k, $v = $kv -split '=', 2; $s[$k] = ($v | ConvertFrom-Json) }
  $s | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $data 'settings.json')
  @{ games = @(@{ name = 'Test Game'; path = $pyw; args = @((Join-Path $PSScriptRoot 'game.py')) }) } | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $data 'games.json')
  $env:COUCHDECK_DATA = $data; $env:COUCHDECK_SCRIPT = "$script log quit"; $env:COUCHDECK_SHOTS = Join-Path $Out $name; $env:COUCHDECK_FAKE_GAMES = Join-Path $Art 'games.json'
  New-Item -ItemType Directory -Force $env:COUCHDECK_SHOTS | Out-Null
  # beside a regular Couch Deck: its folder has to stay exactly as it was
  $old = Join-Path $env:APPDATA 'couchdeck'; $new = Join-Path $env:APPDATA 'couchdeck-rust'
  $sums = { Get-ChildItem $old -Recurse -File | ForEach-Object { "$($_.Name) $((Get-FileHash $_.FullName).Hash) $($_.LastWriteTimeUtc.Ticks)" } }
  if ($name -eq 'beside') {
    Remove-Item Env:COUCHDECK_DATA; New-Item -ItemType Directory -Force $old | Out-Null
    $s['startWithWindows'] = $true; $s | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $old 'settings.json')
    Copy-Item (Join-Path $data 'games.json') $old; '{}' | Set-Content (Join-Path $old 'art-cache.json'); $was = & $sums
    # uninstalled from a folder with someone else's file in it
    $there = Join-Path $Out 'unpacked'; New-Item -ItemType Directory -Force $there | Out-Null; Copy-Item $Exe (Join-Path $there 'CouchDeck-Rust.exe'); 'x' | Set-Content (Join-Path $there 'mine.txt'); 'x' | Set-Content (Join-Path $there 'README.txt')
  }
  if ($name -eq 'covers') {
    $env:COUCHDECK_FAKE_GAMES = Join-Path $data 'fake.json'
    '[{"id":"epic:a","name":"Hades","source":"Epic","launch":"x"},{"id":"gog:b","name":"Stardew Valley","source":"GOG","launch":"x"},{"id":"xbox:c","name":"Halo Infinite","source":"Xbox","launch":"x"},{"id":"ea:d","name":"Zzqx Nothing","source":"EA","launch":"x"}]' | Set-Content $env:COUCHDECK_FAKE_GAMES
  }
  "##### $name"
  $p = Start-Process $(if ($name -eq 'beside') { Join-Path $there 'CouchDeck-Rust.exe' } else { $Exe }) -PassThru
  if (-not $p.WaitForExit(120000)) { "still running after 120 s: ended"; & taskkill /F /T /PID $p.Id | Out-Null } else { "ended with $($p.ExitCode)" }
  foreach ($f in 'script.txt') { $x = Join-Path $env:COUCHDECK_SHOTS $f; if (Test-Path $x) { Get-Content $x } }
  Get-Process pythonw -ErrorAction SilentlyContinue | Stop-Process -Force
  if ($name -eq 'beside') {
    "the regular one's folder is unchanged: $(-not (Compare-Object $was (& $sums)))"
    $j = Get-Content (Join-Path $new 'settings.json') -Raw | ConvertFrom-Json
    "its own folder: $((Get-ChildItem $new).Name -join ', '); style $($j.theme), starts with Windows: $($j.startWithWindows)"
    $run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'; if (-not (Test-Path $run)) { New-Item $run -Force | Out-Null }
    $say = { "$($args[0]): starts with Windows '$((Get-Item $run).Property -match 'couch' -join ', ')', desktop '$((Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -Filter *ouch*).Name -join ', ')', its folder there $(Test-Path $new), the regular one unchanged $(-not (Compare-Object $was (& $sums)))" }
    & $say 'on'
    Set-ItemProperty $run 'CouchDeck' 'the regular one'
    $env:COUCHDECK_SCRIPT = 'settle wait:500 uninstall wait:3000'
    $p = Start-Process (Join-Path $there 'CouchDeck-Rust.exe') -PassThru; "uninstalled: $($p.WaitForExit(60000))"; Start-Sleep 9
    & $say 'after'; "left in its folder: $((Get-ChildItem $there).Name -join ', ')"
  }
  if ($name -eq 'covers') { Get-Content (Join-Path $data 'art-cache.json') -Raw }
  $x = Join-Path $data 'crash.txt'; if (Test-Path $x) { "CRASH"; Get-Content $x }
  Get-ChildItem $env:COUCHDECK_SHOTS -Filter *.jpg | Sort-Object LastWriteTime | ForEach-Object { Show-Picture $_.FullName "$name-$($_.BaseName)" }
}
Stop-Process -Id $web.Id
Get-Process pythonw -ErrorAction SilentlyContinue | Stop-Process -Force
