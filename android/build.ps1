param([switch]$LegacyDebug)
$ErrorActionPreference = 'Stop'
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
$tools = "$sdk\build-tools\34.0.0"
$jar = "$sdk\platforms\android-34\android.jar"
function Invoke-BuildTool($tool) {
  & $tool @args
  if ($LASTEXITCODE) { throw "$tool failed" }
}
if (-not $LegacyDebug) {
  Push-Location (Join-Path $PSScriptRoot '..')
  try {
    Invoke-BuildTool npm.cmd ci --include=dev
    Set-Location mobile
    Invoke-BuildTool flutter.bat pub get --enforce-lockfile
    Invoke-BuildTool flutter.bat build appbundle --release
  } finally { Pop-Location }
  return
}
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force build/classes | Out-Null
Invoke-BuildTool javac -source 8 -target 8 -classpath $jar -encoding UTF-8 -d build/classes MainActivity.java KioskClient.java Discovery.java
$classPaths = (Get-ChildItem build/classes/com -Recurse -Filter *.class).FullName
Invoke-BuildTool "$tools\d8.bat" --lib $jar --min-api 26 --output build @classPaths
Invoke-BuildTool "$tools\aapt.exe" package -f -M AndroidManifest.xml -S res -I $jar -F build/raw.apk
Push-Location build
try {
  Invoke-BuildTool "$tools\aapt.exe" add raw.apk classes.dex
  Invoke-BuildTool "$tools\zipalign.exe" -f 4 raw.apk aligned.apk
  if (!(Test-Path debug.jks)) {
    Invoke-BuildTool keytool -genkeypair -keystore debug.jks -storepass android -keypass android -alias debug -keyalg RSA -validity 3650 -dname CN=Debug
  }
  Invoke-BuildTool "$tools\apksigner.bat" sign --ks debug.jks --ks-pass pass:android --out ServiceTimer.apk aligned.apk
  Invoke-BuildTool "$tools\apksigner.bat" verify ServiceTimer.apk
} finally { Pop-Location }

