# Register (or replace) the scheduled task that runs worktree-sweep.mjs every day.
#
#   pwsh -NoProfile -File scripts/worktree-sweep-task.ps1 [-At 18:00] [-Name 'herdr worktree sweep'] [-DryRun]
#
# It runs as you, only while you are logged on (it needs Herdr, gh and your git credentials),
# with no window; a run missed because the computer was off starts when it is back.
# Remove it with: Unregister-ScheduledTask -TaskName 'herdr worktree sweep' -Confirm:$false
param(
  [string]$At = '18:00',
  [string]$Name = 'herdr worktree sweep',
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe).Source
$script = Join-Path $PSScriptRoot 'worktree-sweep.mjs'
$arguments = "--headless `"$node`" `"$script`"" + $(if ($DryRun) { ' --dry-run' } else { '' })
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument $arguments
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName $Name -Action $action -Trigger $trigger -Settings $settings -Description 'Closes the Herdr worktrees whose pull request merged (herdr-config/scripts/worktree-sweep.mjs).' -Force | Out-Null
Get-ScheduledTask -TaskName $Name | Get-ScheduledTaskInfo | Select-Object TaskName, NextRunTime
