# Tries CouchDeck's setup program on a real Windows (the "Installer test" workflow runs it on GitHub's Windows
# machines): install into a folder with a space in its name, start CouchDeck, update over it the way the built-in
# updater does, then uninstall the way Settings > Uninstall CouchDeck does, checking what each step leaves behind.
# Along the way: the installed app really runs its native Windows helper and starts no PowerShell, and that helper, even
# one that hangs, never keeps an update or an uninstall from replacing its file.
# Usage: scripts\test-installer.ps1 -Setup dist\CouchDeck-x.y.z-setup.exe [-Unpacked dist\win-unpacked]
# -Unpacked: also try an unzipped copy (its update, and starting without the native helper).
# (Start-Process -Wait would also wait for CouchDeck, which the update script starts and which keeps running, so
# each step waits for its own process only.)
param([Parameter(Mandatory = $true)][string]$Setup, [string]$Unpacked)
$ErrorActionPreference = 'Stop'
$failed = 0
function Check($ok, $what) {
  if ($ok) { Write-Host "ok   $what" } else { Write-Host "FAIL $what"; $script:failed++ }
}
function Helpers { @(Get-CimInstance Win32_Process -Filter "Name = 'couchdeck-helper.exe'") }
function WaitFor([scriptblock]$test, [int]$seconds) {
  for ($i = 0; $i -lt $seconds * 4; $i++) { if (& $test) { return $true }; Start-Sleep -Milliseconds 250 }
  return [bool](& $test)
}
# A helper from this folder that never ends by itself: its input stays open.
function HungHelper($folder) {
  $i = New-Object System.Diagnostics.ProcessStartInfo (Join-Path $folder 'resources\couchdeck-helper.exe')
  $i.RedirectStandardInput = $true; $i.RedirectStandardOutput = $true; $i.UseShellExecute = $false
  [System.Diagnostics.Process]::Start($i)
}
# The updater's own script for this kind of install, written to a file (updater.js, swapScript).
function SwapScript($settings, $out) {
  $env:CD_SWAP = $settings | ConvertTo-Json -Compress; $env:CD_OUT = $out
  node -e "require('./test/_electron-stub'); const u = require('./src/main/updater'); require('fs').writeFileSync(process.env.CD_OUT, u.swapScript(JSON.parse(process.env.CD_SWAP)))"
  Get-Content $out | Write-Host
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
# With Game Bar's folder there, CouchDeck also asks Windows whether Game Bar is installed, as it does on most PCs.
$gamebar = Join-Path $env:LOCALAPPDATA 'Packages\Microsoft.XboxGamingOverlay_8wekyb3d8bbwe'
$gamebarMade = -not (Test-Path $gamebar)
if ($gamebarMade) { New-Item -ItemType Directory -Path $gamebar -Force | Out-Null }
Register-CimIndicationEvent -ClassName Win32_ProcessStartTrace -SourceIdentifier starts
$app = Start-Process -FilePath $exe -PassThru
Start-Sleep -Seconds 75 # Home (or first-time setup) is up after 20 at most, and the Bluetooth check comes 45 later
$mine = @{ [int]$app.Id = 'CouchDeck.exe' }
$programs = @()
foreach ($e in @(Get-Event -SourceIdentifier starts | ForEach-Object { $_.SourceEventArgs.NewEvent })) {
  if ($mine.ContainsKey([int]$e.ParentProcessID)) { $mine[[int]$e.ProcessID] = $e.ProcessName; $programs += $e.ProcessName }
}
Unregister-Event -SourceIdentifier starts; Get-Event -SourceIdentifier starts -ErrorAction SilentlyContinue | Remove-Event
if ($gamebarMade) { Remove-Item $gamebar -Recurse -Force }
Write-Host "Started by CouchDeck: $(($programs | Group-Object | ForEach-Object { "$($_.Name) x$($_.Count)" }) -join ', ')"
$helper = @(Helpers | Where-Object { $_.ParentProcessId -eq $app.Id })
Check ($helper.Count -eq 1 -and $helper[0].ExecutablePath -eq (Join-Path $dir 'resources\couchdeck-helper.exe')) "the installed CouchDeck runs its native helper ($($helper.ExecutablePath))"
Check ((Get-Content (Join-Path $data 'helper-log.txt') -Raw) -match '"native":true') 'the native helper said it is ready'
Check ($programs -like 'couchdeck-help*') 'process starts were seen'
Check (-not ($programs | Where-Object { $_ -in 'powershell.exe', 'reg.exe', 'tasklist.exe' })) 'no PowerShell, reg or tasklist started'
$settingsFile = Join-Path $data 'settings.json'
$made = $null
if (Test-Path $settingsFile) { $made = (Get-Content $settingsFile -Raw | ConvertFrom-Json).desktopShortcutMade }
Check ($null -ne $made -and $made.file -eq $desktopLink) "CouchDeck recorded the installer's shortcut as its own (got: $($made | ConvertTo-Json -Compress))"
$links = @(Get-ChildItem ([Environment]::GetFolderPath('Desktop')), "$env:PUBLIC\Desktop" -Filter 'CouchDeck*.lnk' -ErrorAction SilentlyContinue)
Check ($links.Count -eq 1) "exactly one CouchDeck shortcut on the desktops (found $($links.Count))"
$app.Refresh()
$app.CloseMainWindow() | Out-Null
Check (WaitFor { $app.HasExited } 15) 'CouchDeck closes when its window is closed'
Check (WaitFor { (Helpers).Count -eq 0 } 5) 'the helper is gone after CouchDeck closed'
Get-Process CouchDeck -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 3

Write-Host '== Update over it with the script the built-in updater writes, started while CouchDeck and its helper run'
Set-Content (Join-Path $data 'keep-me.txt') 'settings stay'
$helperFile = Join-Path $dir 'resources\couchdeck-helper.exe'
$size = (Get-Item $helperFile).Length
Add-Content $helperFile 'older' # tells it from the one the update puts there
$app = Start-Process -FilePath $exe -PassThru
Check (WaitFor { @(Helpers | Where-Object { $_.ParentProcessId -eq $app.Id }).Count -ge 1 } 45) 'the helper runs again'
Start-Sleep -Seconds 5
$hung = HungHelper $dir
$log = Join-Path $env:TEMP 'couchdeck-update-test.log'
$script = Join-Path $env:TEMP 'couchdeck-update-test.cmd'
SwapScript @{ kind = 'setup'; pid = $app.Id; setup = $Setup; installDir = $dir; exe = $exe; log = $log } $script
$p = Start-Process -FilePath cmd.exe -ArgumentList '/c', "`"$script`"" -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 1
Stop-Process -Id $app.Id -Force
if (-not $p.WaitForExit(300000)) { Check $false 'update script finished within 5 minutes' }
Check $hung.HasExited 'a helper that hung was ended by the update'
Check ((Get-Content $log -Raw) -match 'setup exit 0') "silent update finished ($((Get-Content $log -Raw).Trim()))"
Start-Sleep -Seconds 5
Check ($null -ne (Get-Process CouchDeck -ErrorAction SilentlyContinue)) 'CouchDeck started again after the update'
Check ((Get-Item $helperFile).Length -eq $size) 'the helper''s file was replaced'
Check (WaitFor { (Helpers).Count -ge 1 } 45) 'the updated CouchDeck runs its helper'
Get-Process CouchDeck -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Check (WaitFor { (Helpers).Count -eq 0 } 5) 'the helper ends too when CouchDeck is ended by force'
Start-Sleep -Seconds 3
Check (Test-Path $exe) 'still installed in the same folder'
Check (Test-Path (Join-Path $data 'keep-me.txt')) 'settings folder kept through the update'
Check ((Test-Path $desktopLink) -and ((LinkTarget $desktopLink) -eq $exe)) 'desktop shortcut kept through the update'
Check ($null -ne (AppsEntry)) 'still in the Apps list'

if ($Unpacked) {
  $Unpacked = (Resolve-Path $Unpacked).Path
  $zipDir = 'C:\Test Zip\CouchDeck'
  $zipExe = Join-Path $zipDir 'CouchDeck.exe'
  $zipHelper = Join-Path $zipDir 'resources\couchdeck-helper.exe'
  Write-Host "== An unzipped copy in ${zipDir}: update while its helper runs"
  Copy-Item $Unpacked $zipDir -Recurse
  $app = Start-Process -FilePath $zipExe -PassThru
  Check (WaitFor { @(Helpers | Where-Object { $_.ExecutablePath -eq $zipHelper }).Count -ge 1 } 45) 'the unzipped copy runs its own helper'
  $hung = HungHelper $zipDir
  Start-Sleep -Seconds 5
  # An older file under the helper's name, so it shows whether the new one took its place.
  $new = Join-Path $env:TEMP 'couchdeck-new'
  Copy-Item $Unpacked $new -Recurse
  Add-Content (Join-Path $new 'resources\couchdeck-helper.exe') 'newer'
  $zipLog = Join-Path $env:TEMP 'couchdeck-update-zip.log'
  SwapScript @{ kind = 'zip'; pid = $app.Id; src = $new; installDir = $zipDir; exe = $zipExe; tmp = $new; log = $zipLog } $script
  $p = Start-Process -FilePath cmd.exe -ArgumentList '/c', "`"$script`"" -PassThru -WindowStyle Hidden
  Start-Sleep -Seconds 1
  $app.Refresh(); $app.CloseMainWindow() | Out-Null
  if (-not $p.WaitForExit(180000)) { Check $false 'zip update finished within 3 minutes' }
  Check ((Get-Item $zipHelper).Length -eq (Get-Item (Join-Path $Unpacked 'resources\couchdeck-helper.exe')).Length + 7) 'the helper''s file was replaced'
  Check (-not ((Get-Content $zipLog -Raw) -match 'ERROR')) "no copy errors ($((Get-Content $zipLog -Raw)))"
  Check (WaitFor { @(Helpers | Where-Object { $_.ExecutablePath -eq $zipHelper }).Count -ge 1 } 45) 'the updated copy runs its helper'
  Get-Process CouchDeck -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Check (WaitFor { (Helpers).Count -eq 0 } 5) 'and it ends with it'

  Write-Host '== Without a native helper that works, the PowerShell one takes over'
  foreach ($how in 'missing', 'broken') {
    Remove-Item $zipHelper -Force
    if ($how -eq 'broken') { Set-Content $zipHelper 'not a program' }
    $app = Start-Process -FilePath $zipExe -PassThru
    $seen = WaitFor { (Test-Path (Join-Path $data 'helper-log.txt')) -and (Get-Content (Join-Path $data 'helper-log.txt') -Raw) -match '"type":"ready"' -and @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" | Where-Object { $_.ParentProcessId -eq $app.Id -and $_.CommandLine -like '*couchdeck-helper.ps1*' }).Count -eq 1 } 90
    Check $seen "native helper ${how}: the PowerShell helper runs"
    if (-not $seen) { Get-Content (Join-Path $data 'helper-log.txt') | Write-Host }
    Get-Process CouchDeck -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3
    if ($how -eq 'missing') { Set-Content $zipHelper 'x' }
  }
  Remove-Item 'C:\Test Zip' -Recurse -Force
}

Write-Host '== Uninstall the way Settings > Uninstall CouchDeck does, with CouchDeck and its helper still running'
$app = Start-Process -FilePath $exe -PassThru
Check (WaitFor { (Helpers).Count -ge 1 } 45) 'the helper runs'
Start-Sleep -Seconds 5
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
