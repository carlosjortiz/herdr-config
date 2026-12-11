# Samples what the Herdr window costs while it runs: its own CPU, the programs its mods start
# (git, node, hc, powershell, cmd, sh) grouped by command, and how long a new process takes to start
# meanwhile (a trivial node and git, timed a few times). Passive: it touches no window or file.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/perf-sample.ps1 [-Seconds 30] [-Top 15]
param([int]$Seconds = 30, [int]$Top = 15)

$app = Get-Process herdr-app -ErrorAction Stop | Sort-Object WorkingSet64 -Descending | Select-Object -First 1
$cpu0 = $app.CPU
$kinds = "Name='git.exe' OR Name='node.exe' OR Name='hc.exe' OR Name='powershell.exe' OR Name='cmd.exe' OR Name='sh.exe' OR Name='bash.exe'"
$mine = @{ "$($app.Id)" = $true }
$seen = @{}
$counts = @{}
$probes = @()
$end = (Get-Date).AddSeconds($Seconds)
$nextProbe = Get-Date
while ((Get-Date) -lt $end) {
  $procs = Get-CimInstance Win32_Process -Filter $kinds -Property ProcessId, ParentProcessId, Name, CommandLine
  # Parents first, so a git started by a node the window started counts too.
  foreach ($pass in 1..2) {
    foreach ($p in $procs) {
      $id = "$($p.ProcessId)"
      if ($seen.ContainsKey($id) -or -not $mine.ContainsKey("$($p.ParentProcessId)")) { continue }
      $seen[$id] = $true
      $mine[$id] = $true
      $cmd = ("$($p.CommandLine)" -replace '^("[^"]*"|\S+)\s*', '') -replace '\s+', ' '
      $sig = ($p.Name -replace '\.exe$', '') + ' ' + ($cmd -replace '--cwd \S+.*', '--cwd ...')
      if ($sig.Length -gt 100) { $sig = $sig.Substring(0, 100) }
      $counts[$sig] = 1 + [int]$counts[$sig]
    }
  }
  if ((Get-Date) -ge $nextProbe) {
    $nextProbe = (Get-Date).AddSeconds(5)
    $node = Measure-Command { & node -e 0 }
    $git = Measure-Command { & git --version | Out-Null }
    $probes += [pscustomobject]@{ node = [int]$node.TotalMilliseconds; git = [int]$git.TotalMilliseconds }
  }
  Start-Sleep -Milliseconds 100
}
$app.Refresh()
$spawned = ($counts.Values | Measure-Object -Sum).Sum
"window: {0:N1} CPU s in {1} s ({2:N0}% of a core); programs started: {3} (polling misses the shortest ones)" -f ($app.CPU - $cpu0), $Seconds, (100 * ($app.CPU - $cpu0) / $Seconds), $spawned
"process start, ms (node -e 0 / git --version): " + (($probes | ForEach-Object { "$($_.node)/$($_.git)" }) -join "  ")
$counts.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First $Top | ForEach-Object { "{0,5}  {1}" -f $_.Value, $_.Key }
