# Tries CouchDeck's setup program on a real Windows (the "Installer test" workflow runs it on GitHub's Windows
# machines): install into a folder with a space in its name, start CouchDeck, update over it the way the built-in
# updater does, then uninstall the way Settings > Uninstall CouchDeck does, checking what each step leaves behind.
# Usage: scripts\test-installer.ps1 -Setup dist\CouchDeck-x.y.z-setup.exe
# (Start-Process -Wait would also wait for CouchDeck, which the update script starts and which keeps running, so
# each step waits for its own process only.)
param([Parameter(Mandatory = $true)][string]$Setup)
$ErrorActionPreference = 'Stop'
$failed = 0
function Check($ok, $what) {
  if ($ok) { Write-Host "ok   $what" } else { Write-Host "FAIL $what"; $script:failed++ }
}
function LinkTarget($lnk) { (New-Object -ComObject WScript.Shell).CreateShortcut($lnk).TargetPath }

$Setup = (Resolve-Path $Setup).Path
$dir = 'C:\Test Games\CouchDeck'
$exe = Join-Path $dir 'CouchDeck.exe'
$uninstaller = Join-Path $dir 'Uninstall CouchDeck.exe'
$desktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'CouchDeck.lnk'
$startLink = Join-Path ([Environment]::GetFolderPath('Programs')) 'CouchDeck.lnk'
$data = Join-Path $env:APPDATA 'couchdeck'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$version = (Get-Item $Setup).Name -replace '^CouchDeck-(.+)-setup\.exe$', '$1'
function AppsEntry { Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' | Get-ItemProperty | Where-Object { $_.DisplayName -like 'CouchDeck*' } }

Write-Host "== Install $version into $dir"
$p = Start-Process -FilePath $Setup -ArgumentList '/S', "/D=$dir" -PassThru
$p.WaitForExit()
Check ($p.ExitCode -eq 0) "setup exit code 0 (got $($p.ExitCode))"
Check (Test-Path $exe) 'CouchDeck.exe is in the chosen folder'
Check (Test-Path $uninstaller) 'the uninstaller is next to it'
Check ((Test-Path $desktopLink) -and ((LinkTarget $desktopLink) -eq $exe)) 'desktop shortcut opens the installed CouchDeck'
Check ((Test-Path $startLink) -and ((LinkTarget $startLink) -eq $exe)) 'Start menu shortcut opens the installed CouchDeck'
$entry = AppsEntry
Check ($entry -and $entry.DisplayVersion -eq $version) "Windows Apps list shows CouchDeck $version"
Check ($entry -and $entry.UninstallString -like "*$dir*") 'Apps list uninstalls from the chosen folder'

Write-Host '== First start: CouchDeck should take over the installer''s desktop shortcut instead of making a second'
$app = Start-Process -FilePath $exe -PassThru
Start-Sleep -Seconds 40
$settingsFile = Join-Path $data 'settings.json'
$made = $null
if (Test-Path $settingsFile) { $made = (Get-Content $settingsFile -Raw | ConvertFrom-Json).desktopShortcutMade }
Check ($null -ne $made -and $made.file -eq $desktopLink) "CouchDeck recorded the installer's shortcut as its own (got: $($made | ConvertTo-Json -Compress))"
$links = @(Get-ChildItem ([Environment]::GetFolderPath('Desktop')), "$env:PUBLIC\Desktop" -Filter 'CouchDeck*.lnk' -ErrorAction SilentlyContinue)
Check ($links.Count -eq 1) "exactly one CouchDeck shortcut on the desktops (found $($links.Count))"
Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue
Get-Process CouchDeck -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 3

Write-Host '== Update over it with the script the built-in updater writes'
Set-Content (Join-Path $data 'keep-me.txt') 'settings stay'
$dead = Start-Process -FilePath cmd.exe -ArgumentList '/c', 'exit' -PassThru -WindowStyle Hidden
$dead.WaitForExit()
$log = Join-Path $env:TEMP 'couchdeck-update-test.log'
$script = Join-Path $env:TEMP 'couchdeck-update-test.cmd'
$env:CD_SETUP = $Setup; $env:CD_DIR = $dir; $env:CD_EXE = $exe; $env:CD_LOG = $log; $env:CD_PID = $dead.Id; $env:CD_OUT = $script
node -e "require('./test/_electron-stub'); const u = require('./src/main/updater'); require('fs').writeFileSync(process.env.CD_OUT, u.swapScript({ kind: 'setup', pid: Number(process.env.CD_PID), setup: process.env.CD_SETUP, installDir: process.env.CD_DIR, exe: process.env.CD_EXE, log: process.env.CD_LOG }))"
Get-Content $script | Write-Host
$p = Start-Process -FilePath cmd.exe -ArgumentList '/c', "`"$script`"" -PassThru -WindowStyle Hidden
if (-not $p.WaitForExit(300000)) { Check $false 'update script finished within 5 minutes' }
Check ((Get-Content $log -Raw) -match 'setup exit 0') "silent update finished ($((Get-Content $log -Raw).Trim()))"
Start-Sleep -Seconds 5
Check ($null -ne (Get-Process CouchDeck -ErrorAction SilentlyContinue)) 'CouchDeck started again after the update'
Get-Process CouchDeck -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 3
Check (Test-Path $exe) 'still installed in the same folder'
Check (Test-Path (Join-Path $data 'keep-me.txt')) 'settings folder kept through the update'
Check ((Test-Path $desktopLink) -and ((LinkTarget $desktopLink) -eq $exe)) 'desktop shortcut kept through the update'
Check ($null -ne (AppsEntry)) 'still in the Apps list'

Write-Host '== Uninstall the way Settings > Uninstall CouchDeck does'
# What CouchDeck adds while it runs: a startup entry and the Game Bar link registration. Plus one that isn't ours.
New-ItemProperty -Path $runKey -Name 'electron.app.CouchDeck' -Value "`"$exe`"" -PropertyType String -Force | Out-Null
New-ItemProperty -Path $runKey -Name 'SomethingElse' -Value '"C:\Other\other.exe"' -PropertyType String -Force | Out-Null
New-Item -Path 'HKCU:\Software\Classes\ms-gamebar\shell\open\command' -Force | Out-Null
Set-Item -Path 'HKCU:\Software\Classes\ms-gamebar\shell\open\command' -Value "`"$exe`" `"--gamebar-link`" `"%1`""
$p = Start-Process -FilePath $uninstaller -ArgumentList '/S', '--delete-app-data' -PassThru
$p.WaitForExit()
# The uninstaller copies itself to Temp and carries on from there: wait for it to finish.
for ($i = 0; $i -lt 90 -and (Test-Path $exe); $i++) { Start-Sleep -Seconds 1 }
Start-Sleep -Seconds 3
Check (-not (Test-Path $exe)) 'program files removed'
Check (-not (Test-Path $dir)) 'install folder removed'
Check (-not (Test-Path $desktopLink)) 'desktop shortcut removed'
Check (-not (Test-Path $startLink)) 'Start menu shortcut removed'
Check ($null -eq (AppsEntry)) 'gone from the Apps list'
Check (-not (Test-Path $data)) 'settings and data folder removed'
Check ($null -eq (Get-ItemProperty $runKey -Name 'electron.app.CouchDeck' -ErrorAction SilentlyContinue)) 'startup entry removed'
Check ($null -ne (Get-ItemProperty $runKey -Name 'SomethingElse' -ErrorAction SilentlyContinue)) 'other startup entries left alone'
Check (-not (Test-Path 'HKCU:\Software\Classes\ms-gamebar')) 'Game Bar link registration removed'
Remove-ItemProperty -Path $runKey -Name 'SomethingElse' -ErrorAction SilentlyContinue

if ($failed) { Write-Host "$failed check(s) failed"; exit 1 }
Write-Host 'All installer checks passed'
