# Installs both apps over a stand-in for the older Electron kiosk, starts them
# and removes them again. Changes this computer: run it only on a CI runner.

$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'This test installs and removes software. It runs only in CI.' }
$Output = Join-Path $PSScriptRoot 'output'
$OldName = 'Planning Center Kiosk'
$OldFolder = "D:\Custom $OldName"
$OldKey = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{A4F90B3D-06E3-4F21-B383-B6DB22ED16C4}_is1'
$OldFiles = @(
  "$OldFolder\$OldName.exe", "$OldFolder\unins001.exe", "$OldFolder\unins001.dat",
  "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\$OldName\$OldName.lnk",
  "$env:PUBLIC\Desktop\$OldName.lnk", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\$OldName.lnk")
$Kiosk = "$env:ProgramFiles\Service Timer\Service Timer.exe"
$Remote = "$env:LOCALAPPDATA\Programs\Service Timer Remote\Service Timer Remote.exe"

function Assert([bool]$Condition, [string]$What) {
  if (-not $Condition) { throw "Failed: $What" }
  Write-Host "ok: $What"
}
function Invoke-Setup([string]$File) {
  $process = Start-Process $File '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /TASKS="startup,desktopicon"' -PassThru -Wait
  Assert ($process.ExitCode -eq 0) "$(Split-Path $File -Leaf) finished"
}
function Test-Rule([string]$Name) { [bool](Get-NetFirewallRule -DisplayName $Name -ErrorAction SilentlyContinue) }
function Assert-KioskRule {
  $rules = @(Get-NetFirewallRule -DisplayName 'Service Timer')
  Assert ($rules.Count -eq 1) 'one kiosk firewall rule'
  $rule = $rules[0]
  Assert ($rule.Direction -eq 'Inbound' -and $rule.Action -eq 'Allow') 'inbound connections allowed'
  Assert ([int]$rule.Profile -eq 3) 'domain and private profiles only'
  $program = ($rule | Get-NetFirewallApplicationFilter).Program
  Assert ([Environment]::ExpandEnvironmentVariables($program) -eq $Kiosk) 'rule applies to the kiosk only'
}

foreach ($file in $OldFiles) { New-Item $file -ItemType File -Force | Out-Null }
New-Item "$OldFolder\unins000.exe" -ItemType File | Out-Null
New-Item $OldKey -Force | Out-Null
Set-ItemProperty $OldKey InstallLocation "$OldFolder\"
Set-ItemProperty $OldKey UninstallString """$OldFolder\unins001.exe"""
netsh advfirewall firewall add rule name=KioskPanel443 dir=in action=allow protocol=TCP localport=443 | Out-Null

Invoke-Setup "$Output\KioskSetup.exe"
Assert (Test-Path $Kiosk) 'the kiosk is installed'
foreach ($file in $OldFiles) { Assert (-not (Test-Path $file)) "removed $(Split-Path $file -Leaf)" }
Assert (Test-Path "$OldFolder\unins000.exe") 'kept an unrelated uninstaller in the old folder'
Assert (-not (Test-Rule 'KioskPanel443')) 'removed the old firewall rule'
Assert-KioskRule
Assert (Test-Path "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Startup\Service Timer.lnk") 'the kiosk starts with Windows'
Assert (-not (Get-Process 'Service Timer' -ErrorAction SilentlyContinue)) 'setup did not start the kiosk'

Start-Process $Kiosk
$deadline = (Get-Date).AddSeconds(40)
do {
  Start-Sleep 1
  $process = Get-Process 'Service Timer' -ErrorAction SilentlyContinue
  $port = if ($process) { Get-NetTCPConnection -State Listen -OwningProcess $process.Id -ErrorAction SilentlyContinue }
} until ($port -or (Get-Date) -gt $deadline)
Assert ([bool]$port) "the kiosk listens on port $($port.LocalPort | Select-Object -First 1)"

# An upgrade must replace the running app.
$extra = Join-Path (Split-Path $Kiosk) 'unrelated.txt'
Set-Content $extra 'keep'
Invoke-Setup "$Output\KioskSetup.exe"
Assert (-not (Get-Process 'Service Timer' -ErrorAction SilentlyContinue)) 'the upgrade closed the running kiosk'
Assert (Test-Path $Kiosk) 'the kiosk is installed again'
Assert ((Get-Content $extra) -eq 'keep') 'kept the unrelated file in the kiosk folder'
Assert-KioskRule

Invoke-Setup "$Output\ServiceTimerRemoteSetup.exe"
Assert (Test-Path $Remote) 'the remote is installed for this user'
$extra = Join-Path (Split-Path $Remote) 'unrelated.txt'
Set-Content $extra 'keep'
Invoke-Setup "$Output\ServiceTimerRemoteSetup.exe"
Assert ((Get-Content $extra) -eq 'keep') 'kept the unrelated file in the remote folder'
Assert (-not (Get-Process 'Service Timer Remote' -ErrorAction SilentlyContinue)) 'setup did not start the remote'
$process = Start-Process $Remote -PassThru
Start-Sleep 8
Assert (-not $process.HasExited) 'the remote stays open'
Stop-Process $process
$process.WaitForExit()

foreach ($app in $Kiosk, $Remote) {
  $folder = Split-Path $app
  Start-Process "$folder\unins000.exe" '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -Wait
  $deadline = (Get-Date).AddSeconds(20)
  while ((Test-Path $app) -and (Get-Date) -lt $deadline) { Start-Sleep 1 }
  Assert (-not (Test-Path $app)) "uninstalled $(Split-Path $app -Leaf)"
}
Assert (-not (Test-Rule 'Service Timer')) 'removed the firewall rule'
Assert (Test-Path "$env:APPDATA\$OldName\service-timer.log") 'the data stays'
