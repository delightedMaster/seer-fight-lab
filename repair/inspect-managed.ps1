param([string]$Assembly='gamelogic.dll',[string]$Filter='core.config',[string]$Output='data/client-code/config-il.json')
Add-Type -Path "$PSScriptRoot/ManagedInspector.cs"
[ManagedInspector]::Export((Join-Path "$PSScriptRoot/../data/client-code" $Assembly), $Filter, (Join-Path "$PSScriptRoot/.." $Output))
