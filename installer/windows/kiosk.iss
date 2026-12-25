; Installs the Service Timer kiosk for all users of this computer.
; Built by build-windows.ps1, which publishes the app first.

#define MyAppName "Service Timer"
#define MyAppVersion "2026.8.5-beta.2"
#define MyAppExe "Service Timer.exe"
; The Electron kiosk that this app replaces. Its data in %APPDATA% is kept.
#define OldName "Planning Center Kiosk"
#ifndef Arch
  #define Arch "x64"
#endif

[Setup]
; The same id as the older kiosk, so that this installs as its upgrade.
AppId={{A4F90B3D-06E3-4F21-B383-B6DB22ED16C4}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppName}
DefaultDirName={autopf}\{#MyAppName}
UsePreviousAppDir=no
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=admin
MinVersion=10.0.19041
OutputDir=output
SetupIconFile=..\..\windows\assets\kiosk\icon.ico
UninstallDisplayIcon={app}\{#MyAppExe}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
#if Arch == "arm64"
OutputBaseFilename=KioskSetup-arm64
ArchitecturesAllowed=arm64
ArchitecturesInstallIn64BitMode=arm64
#else
OutputBaseFilename=KioskSetup
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
#endif

[Tasks]
Name: "startup"; Description: "Start the kiosk when someone signs in to Windows"
Name: "desktopicon"; Description: "Create a &desktop shortcut"

[InstallDelete]
; Files of an earlier version must not mix with this one.
Type: filesandordirs; Name: "{app}\*"; Check: IsUpgrade
Type: files; Name: "{code:OldFolder}\unins*.*"; Check: HasOldApp
Type: files; Name: "{code:OldFolder}\{#OldName}.exe"
Type: dirifempty; Name: "{code:OldFolder}"
Type: filesandordirs; Name: "{autoprograms}\{#OldName}"
Type: files; Name: "{autodesktop}\{#OldName}.lnk"
Type: files; Name: "{userstartup}\{#OldName}.lnk"
Type: files; Name: "{commonstartup}\{#MyAppName}.lnk"
Type: files; Name: "{autodesktop}\{#MyAppName}.lnk"

[Files]
Source: "..\..\windows\artifacts\{#Arch}\kiosk\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExe}"; Tasks: desktopicon
Name: "{commonstartup}\{#MyAppName}"; Filename: "{app}\{#MyAppExe}"; Tasks: startup

[Run]
; Phones, TVs and remotes connect to this app. The app itself is not started
; here: setup runs as administrator, and the kiosk must not.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=KioskPanel443"; Flags: runhidden
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#MyAppName}"""; Flags: runhidden
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""{#MyAppName}"" dir=in action=allow protocol=TCP program=""{app}\{#MyAppExe}"""; Flags: runhidden; StatusMsg: "Allowing phones and displays through the firewall..."

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM ""{#MyAppExe}"""; Flags: runhidden; RunOnceId: "StopKiosk"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#MyAppName}"""; Flags: runhidden; RunOnceId: "Firewall"

[Code]
function IsUpgrade: Boolean;
begin
  Result := FileExists(ExpandConstant('{app}\{#MyAppExe}'));
end;

var
  OldPath: String;

function OldFolder(Param: String): String;
begin
  Result := OldPath;
end;

function HasOldApp: Boolean;
begin
  Result := FileExists(OldPath + '\{#OldName}.exe');
end;

// Where the Electron kiosk is, if someone chose another folder. Asked once,
// because deleting its files changes the answer.
procedure FindOldApp;
begin
  if not RegQueryStringValue(HKLM64, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{A4F90B3D-06E3-4F21-B383-B6DB22ED16C4}_is1', 'InstallLocation', OldPath)
    or not FileExists(AddBackslash(OldPath) + '{#OldName}.exe') then
    OldPath := ExpandConstant('{autopf}\{#OldName}');
  OldPath := RemoveBackslashUnlessRoot(OldPath);
end;

// Both kiosks keep running in the notification area, where setup cannot ask
// them to close. They save every change at once, so nothing is lost.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  FindOldApp;
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /T /IM "{#OldName}.exe"', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM "{#MyAppExe}"', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;
