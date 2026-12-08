<#
.SYNOPSIS
  Launch 30-monster 1v1 Skill Stone + Gem pre-screener as a fully detached OS process on C70.
  Survives SSH disconnect; saves incremental progress after every monster (--resume safe).
#>
param(
  [int]$Workers = 40,
  [int]$R1 = 48,
  [int]$R2 = 90,
  [int]$R2Top = 3,
  [int]$Greedy = 90,
  [int]$Stones = 90,
  [string]$Out = "rl/loadout-presets-30p.json",
  [string]$LogFile = "rl/screen_30p_c70.log",
  [string]$PidFile = "rl/screen_30p_c70.pid"
)

$repoDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$logAbs = if ([System.IO.Path]::IsPathRooted($LogFile)) { $LogFile } else { Join-Path $repoDir $LogFile }
$errAbs = $logAbs + ".err"
$pidAbs = if ([System.IO.Path]::IsPathRooted($PidFile)) { $PidFile } else { Join-Path $repoDir $PidFile }

$nodeExe = (Get-Command node).Source
$argList = @(
  "rl/screen_gems_1v1.mjs",
  "--monsters", "all",
  "--workers", "$Workers",
  "--r1", "$R1",
  "--r2", "$R2",
  "--r2-top", "$R2Top",
  "--greedy", "$Greedy",
  "--stones", "$Stones",
  "--resume",
  "--out", $Out
)

$proc = Start-Process -FilePath $nodeExe `
  -ArgumentList $argList `
  -WorkingDirectory $repoDir `
  -WindowStyle Hidden `
  -RedirectStandardOutput $logAbs `
  -RedirectStandardError $errAbs `
  -PassThru

Set-Content -Path $pidAbs -Value $proc.Id -Encoding ASCII
Write-Host "Started detached 30-pet Skill Stone + Gem screener!"
Write-Host "  PID     : $($proc.Id) (saved to $pidAbs)"
Write-Host "  Workers : $Workers"
Write-Host "  Out     : $Out"
Write-Host "  Log     : $logAbs"
Write-Host "  Err     : $errAbs"
