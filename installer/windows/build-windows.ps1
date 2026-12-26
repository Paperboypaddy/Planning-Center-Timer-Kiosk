# Publishes both Windows apps and builds their installers:
#   installer\windows\output\KioskSetup.exe
#   installer\windows\output\ServiceTimerRemoteSetup.exe
#
# Needs Node.js 20 or later, the .NET 10 SDK and Inno Setup 6. Set ISCC to the
# full path of iscc.exe when it is not on PATH.
#
#   powershell -ExecutionPolicy Bypass -File installer\windows\build-windows.ps1 [-Arch arm64]

param([ValidateSet('x64', 'arm64')][string]$Arch = 'x64')

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Artifacts = Join-Path $Root "windows\artifacts\$Arch"

function Invoke-Checked([string]$What, [scriptblock]$Command) {
  Write-Host "==> $What"
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$What failed" }
}

$iscc = $env:ISCC
if (-not $iscc) { $iscc = (Get-Command iscc.exe -ErrorAction SilentlyContinue).Source }
if (-not $iscc) { $iscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe" }
if (-not (Test-Path $iscc)) { throw 'Inno Setup 6 was not found. Install it or set ISCC.' }

if (-not (Test-Path (Join-Path $Root 'node_modules'))) {
  Invoke-Checked 'Installing the JavaScript dependencies' { npm ci --prefix $Root --no-audit --no-fund }
}
if (Test-Path $Artifacts) { Remove-Item $Artifacts -Recurse -Force }
Invoke-Checked 'Publishing the kiosk' { dotnet publish "$Root\windows\ServiceTimer.Kiosk" -c Release -r "win-$Arch" -o "$Artifacts\kiosk" }
Invoke-Checked 'Publishing the remote' { dotnet publish "$Root\windows\ServiceTimer.Remote" -c Release -r "win-$Arch" -o "$Artifacts\remote" }

# Sample Planning Center data and its switches must not exist in a release.
foreach ($file in Get-ChildItem $Artifacts -Recurse -Filter 'ServiceTimer.*.dll') {
  $bytes = [IO.File]::ReadAllBytes($file.FullName)
  $text = [Text.Encoding]::Unicode.GetString($bytes) + [Text.Encoding]::Unicode.GetString($bytes, 1, $bytes.Length - 1)
  # Embedded JavaScript is UTF-8, unlike the .NET strings.
  $text += [Text.Encoding]::UTF8.GetString($bytes)
  foreach ($word in 'SERVICE_TIMER_QA', 'fixture-code', 'Sam Example') {
    if ($text.Contains($word)) { throw "$($file.Name) contains test code" }
  }
}

foreach ($name in 'kiosk', 'remote') {
  Invoke-Checked "Building the $name installer" { & $iscc /Qp "/DArch=$Arch" (Join-Path $PSScriptRoot "$name.iss") }
}
Get-ChildItem (Join-Path $PSScriptRoot 'output') | Format-Table Name, Length
