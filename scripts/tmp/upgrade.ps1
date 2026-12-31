# The released 0.4.30 setup, installed and used once, then updated to this build with the script 0.4.30 itself writes.
$ErrorActionPreference = 'Stop'; $bad = 0
function Check($ok, $what) { if ($ok) { "ok   $what" } else { "FAIL $what"; $script:bad++ } }
$old = (Resolve-Path 'CouchDeck-0.4.30-setup.exe').Path; New-Item -ItemType Directory new -Force | Out-Null
Copy-Item (Get-ChildItem dist\*-setup.exe)[0] new\setup.exe; $new = (Resolve-Path new\setup.exe).Path
$dir = 'C:\My Apps\CouchDeck'; $exe = "$dir\CouchDeck.exe"; $data = "$env:APPDATA\couchdeck"
(Start-Process $old -ArgumentList '/S', "/D=$dir" -PassThru).WaitForExit()
Check (Test-Path $exe) '0.4.30 installed'
$a = Start-Process $exe -PassThru; Start-Sleep 25
$s = Get-Content "$data\settings.json" -Raw | ConvertFrom-Json; $s | Add-Member theme crimson -Force; $s | Add-Member setupDone $true -Force
Check (@(Get-Process powershell -ErrorAction SilentlyContinue).Count -gt 0) '0.4.30 runs its PowerShell helper'
Get-Process CouchDeck | Stop-Process -Force; Start-Sleep 2
[IO.File]::WriteAllText("$data\settings.json", ($s | ConvertTo-Json -Depth 20)); '{"games":[{"name":"My game","path":"C:\\Windows\\System32\\notepad.exe","args":[]}]}' | Set-Content "$data\games.json"
$env:CD_SETUP = $new; $env:CD_DIR = $dir; $env:CD_EXE = $exe; $env:CD_LOG = "$env:TEMP\up.log"; $env:CD_PID = 999999; $env:CD_OUT = "$env:TEMP\up.cmd"
Push-Location old; node -e "require('./test/_electron-stub'); const u = require('./src/main/updater'); require('fs').writeFileSync(process.env.CD_OUT, u.swapScript({ kind: 'setup', pid: Number(process.env.CD_PID), setup: process.env.CD_SETUP, installDir: process.env.CD_DIR, exe: process.env.CD_EXE, log: process.env.CD_LOG }))"; Pop-Location
$p = Start-Process cmd.exe -ArgumentList '/c', "`"$env:TEMP\up.cmd`"" -PassThru -WindowStyle Hidden; $p.WaitForExit(240000) | Out-Null
Get-Content "$env:TEMP\up.log"; Start-Sleep 25
Check (@(Get-Process CouchDeck -ErrorAction SilentlyContinue).Count -gt 0) 'started again after the update'
Check ((Get-Process couchdeck-helper -ErrorAction SilentlyContinue | Select-Object -First 1).Path -eq "$dir\resources\couchdeck-helper.exe") 'the native helper runs'
Check (@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*couchdeck*' }).Count -eq 0) 'no PowerShell helper any more'
Check ((Get-Content "$data\settings.json" -Raw | ConvertFrom-Json).theme -eq 'crimson') 'settings kept'
Check ((Get-Content "$data\games.json" -Raw) -like '*My game*') 'custom games kept'
Check ((Get-Item $exe).Length -eq (Get-Item dist\win-unpacked\CouchDeck.exe).Length) 'program replaced'
Get-Process CouchDeck | Stop-Process -Force; Start-Sleep 3
Check (@(Get-Process couchdeck-helper -ErrorAction SilentlyContinue).Count -eq 0) 'the helper ended with it'
exit $bad
