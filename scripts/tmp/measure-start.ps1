# One run: starts CouchDeck in a job object and reports what it started and used in its first $Seconds seconds.
param([string]$Exe, [string]$Label, [int]$Seconds = 60, [string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Job {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [StructLayout(LayoutKind.Sequential)] struct Acc { public long user, kernel, puser, pkernel; public uint faults, total, active, term; }
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr j, int c, out Acc a, int l, IntPtr r);
  [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
  static IntPtr job;
  public static bool Join() { job = CreateJobObject(IntPtr.Zero, null); return AssignProcessToJobObject(job, GetCurrentProcess()); }
  public static double[] Now() { Acc a; QueryInformationJobObject(job, 1, out a, Marshal.SizeOf(typeof(Acc)), IntPtr.Zero); long i,k,u; GetSystemTimes(out i, out k, out u);
    return new double[] { (a.user + a.kernel) / 1e7, a.total, a.active, (k + u - i) / 1e7 }; }
}
'@
$data = Join-Path $env:APPDATA 'couchdeck'
Remove-Item $data -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory $data | Out-Null
Set-Content (Join-Path $data 'settings.json') '{"setupDone":true,"introAnimation":false,"performanceMode":true}'
Register-CimIndicationEvent -ClassName Win32_ProcessStartTrace -SourceIdentifier starts
Start-Sleep 5
if (-not [Job]::Join()) { throw 'no job' }
$a = [Job]::Now()
$i = New-Object System.Diagnostics.ProcessStartInfo $Exe; $i.UseShellExecute = $false
$app = [System.Diagnostics.Process]::Start($i)
$marks = @{}
foreach ($t in 10, 30, $Seconds) { while (((Get-Date) - $app.StartTime).TotalSeconds -lt $t) { Start-Sleep -Milliseconds 50 }; $b = [Job]::Now(); $marks["cpu$t"] = [math]::Round($b[0] - $a[0], 2); $marks["busy$t"] = [math]::Round($b[3] - $a[3], 2) }
$tree = @{ [int]$app.Id = 1 }; $names = @()
foreach ($e in @(Get-Event -SourceIdentifier starts | ForEach-Object { $_.SourceEventArgs.NewEvent })) { if ($tree.ContainsKey([int]$e.ParentProcessID)) { $tree[[int]$e.ProcessID] = 1; $names += $e.ProcessName } }
$procs = Get-Process -Id @($tree.Keys) -ErrorAction SilentlyContinue
$main = Get-Process -Id $app.Id
$r = [ordered]@{ label = $Label; started = [int]($b[1] - $a[1]); mainCpu = [math]::Round($main.TotalProcessorTime.TotalSeconds, 2); privateMB = [math]::Round(($procs | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB); names = (($names | Group-Object | Sort-Object Name | ForEach-Object { "$($_.Name) x$($_.Count)" }) -join ', ') }
foreach ($k in $marks.Keys) { $r[$k] = $marks[$k] }
foreach ($p in $procs | Where-Object { $_.ProcessName -match 'powershell|helper' }) { $r["$($p.ProcessName)Cpu"] = [math]::Round($p.TotalProcessorTime.TotalSeconds, 2); $r["$($p.ProcessName)MB"] = [math]::Round($p.PrivateMemorySize64 / 1MB) }
($r | ConvertTo-Json -Compress) | Tee-Object -FilePath $Out -Append
Get-Process CouchDeck, couchdeck-helper -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
