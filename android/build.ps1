param([Parameter(Mandatory)][string]$KioskCertificate)
$ErrorActionPreference = 'Stop'
$KioskCertificate = (Resolve-Path $KioskCertificate).Path
Set-Location $PSScriptRoot
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
$tools = "$sdk\build-tools\34.0.0"
$jar = "$sdk\platforms\android-34\android.jar"
function Invoke-BuildTool($tool) {
  & $tool @args
  if ($LASTEXITCODE) { throw "$tool failed" }
}
New-Item -ItemType Directory -Force build/classes | Out-Null
Invoke-BuildTool javac -source 8 -target 8 -classpath $jar -encoding UTF-8 -d build/classes MainActivity.java KioskClient.java Discovery.java
$classPaths = (Get-ChildItem build/classes/com -Recurse -Filter *.class).FullName
Invoke-BuildTool "$tools\d8.bat" --lib $jar --min-api 26 --output build @classPaths
$resources = 'build/native-res'
New-Item -ItemType Directory -Force "$resources/raw","$resources/xml" | Out-Null
$cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($KioskCertificate)
[IO.File]::WriteAllBytes("$PSScriptRoot/build/native-res/raw/kiosk.der", $cert.RawData)
Copy-Item res/xml/network.xml "$resources/xml/network.xml" -Force
Invoke-BuildTool "$tools\aapt.exe" package -f -M AndroidManifest.xml -S $resources -I $jar -F build/raw.apk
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

