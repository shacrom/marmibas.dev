# Installs the Cocina Forever sync client on Windows and starts it at logon (Task Scheduler).
#   powershell -ExecutionPolicy Bypass -File install-windows.ps1 -Wtf "C:\...\World of Warcraft\_forever_\WTF"
# The sync token is asked once and kept in %USERPROFILE%\.cocina-forever\config.json.
# Uninstall: powershell -ExecutionPolicy Bypass -File install-windows.ps1 -Uninstall
param(
  [string]$Wtf = "C:\Program Files (x86)\World of Warcraft\_forever_\WTF",
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$TaskName = 'CocinaForeverSync'
$Dir = Join-Path $env:USERPROFILE '.cocina-forever'
$App = Join-Path $Dir 'app'
if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host 'Desinstalado (la configuración sigue en' $Dir ')'
  exit 0
}
$Node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $Node) { throw 'Instala Node.js 18 o superior: https://nodejs.org' }
New-Item -ItemType Directory -Force -Path $App | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'lib.mjs'), (Join-Path $PSScriptRoot 'cocina-sync.mjs') $App -Force
& $Node (Join-Path $App 'cocina-sync.mjs') setup --wtf $Wtf
if ($LASTEXITCODE -ne 0) { throw 'No se pudo configurar' }
# Only the current user may read the config (it holds the token).
icacls $Dir /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null
$Log = Join-Path $Dir 'sync.log'
$Script = Join-Path $App 'cocina-sync.mjs'
# conhost --headless runs node without a console window.
$Action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless cmd /c `"`"$Node`" `"$Script`" watch >> `"$Log`" 2>&1`""
$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Host "Listo: se sincroniza solo. Registro: $Log"
