# Makes this repo herdr's config folder: ~/.config/herdr-app becomes a junction to this folder.
# Run it once, from a terminal OUTSIDE herdr, with herdr closed:  pwsh -File D:\personal\herdr-config\link.ps1
#
#   1. Stops if herdr runs, because herdr holds its config folder open.
#   2. Copies everything in the live folder into this repo. The live files win, so nothing herdr saved is lost.
#   3. Renames the live folder to herdr-app.backup-<time> (kept, never deleted) and puts the junction in its place.
# Running it again after it worked changes nothing.

$ErrorActionPreference = 'Stop'
$repo = $PSScriptRoot
$live = Join-Path $env:USERPROFILE '.config\herdr-app'

if (Get-Process -Name 'herdr-app', 'herdr-core' -ErrorAction SilentlyContinue) {
    Write-Error 'Herdr is running. Close herdr, then run this script again from another terminal.'
    exit 1
}

$item = Get-Item -LiteralPath $live -Force -ErrorAction SilentlyContinue
if ($item -and $item.LinkType -eq 'Junction') {
    Write-Host "Already linked: $live -> $($item.Target)"
    exit 0
}

if ($item) {
    # /E all folders, /IS /IT overwrite files that look the same, so the live copy always wins.
    robocopy $live $repo /E /IS /IT /R:1 /W:1 /NFL /NDL /NJH /NJS /XF 'herdr-app.sock' | Out-Null
    if ($LASTEXITCODE -ge 8) {
        Write-Error "robocopy failed with exit code $LASTEXITCODE. Nothing was moved."
        exit 1
    }
    $backup = "$live.backup-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Rename-Item -LiteralPath $live -NewName (Split-Path $backup -Leaf)
    Write-Host "Kept the old folder as $backup"
}

New-Item -ItemType Junction -Path $live -Target $repo | Out-Null
Write-Host "Linked: $live -> $repo"
Write-Host 'Start herdr again. Check its settings and mods, then delete the backup folder when you are sure.'
