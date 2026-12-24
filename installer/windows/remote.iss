; Installs Service Timer Remote for the current user. It needs no administrator.
; Built by build-windows.ps1, which publishes the app first.

#define MyAppName "Service Timer Remote"
#define MyAppVersion "2026.8.5-beta.2"
#define MyAppExe "Service Timer Remote.exe"
#ifndef Arch
  #define Arch "x64"
#endif

[Setup]
AppId={{8BA58D76-8831-448F-A2AB-27BD21A16840}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher=Service Timer
DefaultDirName={autopf}\{#MyAppName}
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
MinVersion=10.0.19041
OutputDir=output
SetupIconFile=..\..\windows\assets\remote\icon.ico
UninstallDisplayIcon={app}\{#MyAppExe}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no
#if Arch == "arm64"
OutputBaseFilename=ServiceTimerRemoteSetup-arm64
ArchitecturesAllowed=arm64
ArchitecturesInstallIn64BitMode=arm64
#else
OutputBaseFilename=ServiceTimerRemoteSetup
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
#endif

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"

[InstallDelete]
; Files of an earlier version must not mix with this one.
Type: filesandordirs; Name: "{app}\*"; Check: IsUpgrade

[Files]
Source: "..\..\windows\artifacts\{#Arch}\remote\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExe}"; Tasks: desktopicon

[Code]
function IsUpgrade: Boolean;
begin
  Result := FileExists(ExpandConstant('{app}\{#MyAppExe}'));
end;
