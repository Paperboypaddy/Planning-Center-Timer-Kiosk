; Installs the Service Timer kiosk for all users of this computer.
; Built by build-windows.ps1, which publishes the app first.

#define MyAppName "Service Timer"
#define MyAppVersion "2026.12.2500"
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
RestartApplications=no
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
; The old folder may contain other programs. Remove only the kiosk's files.
Type: files; Name: "{code:OldUninstaller|.exe}"; Check: HasOldUninstaller
Type: files; Name: "{code:OldUninstaller|.dat}"; Check: HasOldUninstaller
Type: files; Name: "{code:OldUninstaller|.msg}"; Check: HasOldUninstaller
Type: files; Name: "{code:OldFolder}\{#OldName}.exe"; Check: HasOldApp
Type: dirifempty; Name: "{code:OldFolder}"; Check: HasOldApp
Type: files; Name: "{autoprograms}\{#OldName}\{#OldName}.lnk"
Type: files; Name: "{autoprograms}\{#OldName}\Uninstall.lnk"
Type: dirifempty; Name: "{autoprograms}\{#OldName}"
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
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#MyAppName}"" dir=in program=""{app}\{#MyAppExe}"""; Flags: runhidden
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""{#MyAppName}"" dir=in action=allow profile=private,domain protocol=TCP program=""{app}\{#MyAppExe}"""; Flags: runhidden; StatusMsg: "Allowing phones and displays through the firewall..."

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM ""{#MyAppExe}"""; Flags: runhidden; RunOnceId: "StopKiosk"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""{#MyAppName}"" dir=in program=""{app}\{#MyAppExe}"""; Flags: runhidden; RunOnceId: "Firewall"

[Code]
const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{A4F90B3D-06E3-4F21-B383-B6DB22ED16C4}_is1';
var
  OldPath, UninstallerPath: String;
  FoundOldApp: Boolean;

function OldFolder(Param: String): String;
begin
  Result := OldPath;
end;

function HasOldApp: Boolean;
begin
  Result := FoundOldApp;
end;

function OldUninstaller(Ext: String): String;
begin
  Result := ChangeFileExt(UninstallerPath, Ext);
end;

function HasOldUninstaller: Boolean;
begin
  Result := UninstallerPath <> '';
end;

// Look up the old files once, before deleting any of them.
procedure FindOldApp;
var
  Cmd, Name: String;
begin
  if not RegQueryStringValue(HKLM64, UninstallKey, 'InstallLocation', OldPath)
    or not FileExists(AddBackslash(OldPath) + '{#OldName}.exe') then
    OldPath := ExpandConstant('{autopf}\{#OldName}');
  OldPath := RemoveBackslashUnlessRoot(OldPath);
  FoundOldApp := FileExists(OldPath + '\{#OldName}.exe');
  UninstallerPath := '';
  if FoundOldApp and RegQueryStringValue(HKLM64, UninstallKey, 'UninstallString', Cmd) then begin
    Cmd := RemoveQuotes(Cmd);
    Name := ExtractFileName(Cmd);
    if (CompareText(ExtractFileDir(Cmd), OldPath) = 0) and
       (Length(Name) = 12) and (CompareText(Copy(Name, 1, 5), 'unins') = 0) and
       (StrToIntDef(Copy(Name, 6, 3), -1) >= 0) and (CompareText(ExtractFileExt(Name), '.exe') = 0) then
      UninstallerPath := Cmd;
  end;
end;

// Both kiosks keep running in the notification area, where setup cannot ask
// them to close. They save every change at once, so nothing is lost.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  FindOldApp;
  if FoundOldApp then
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /T /IM "{#OldName}.exe"', '', SW_HIDE, ewWaitUntilTerminated, Code);
  if FileExists(ExpandConstant('{app}\{#MyAppExe}')) then
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM "{#MyAppExe}"', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;
